import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { FfmpegAudio, NativeAudio, SPEECH_DB, levelDb } from "./audio.mjs";
import { getAzureToken } from "./azure-token.mjs";
import { debugLogPath, liveSessionsUrl, loadConfig, saveConfig } from "./config.mjs";
import { STOP_SPEAKING_INSTRUCTION, buildInstructions, greetingInput, readAloudInstruction } from "./instructions.mjs";
import { isContinueIntent, isShushIntent, isStopIntent, toComposerLine } from "./intent.mjs";
import { LiveClient } from "./live-client.mjs";
import { ensureNativeHelper } from "./native-build.mjs";
import { ReadoutChunker, speakableText, splitSentences, unspokenSentences } from "./readout.mjs";
import { TERMINAL_NAMES, detectTerminal, findOnPath, openVoicePicker, typeIntoPane } from "./terminal.mjs";
import { TranscriptTracker } from "./turns.mjs";
import { VOICES, findVoice, voiceLabel, voiceSample } from "./voices.mjs";

const MIC_BATCH_BYTES = 2400;
const PUMP_INTERVAL_MS = 150;
const BARGE_IN_MUTE_MS = 350;
const SUMMARY_MAX_CHARS = 1600;
const USER_GAP_MS = 800;
const MAX_READ_ATTEMPTS = 3;
const RECENT_DELIVERY_MS = 60_000;
// Quiet audio after speech that is still played, so pauses between sentences stay.
const TRAILING_QUIET_MS = 1000;
// After a stop, GPT-Live's audio is dropped until it has been quiet this long. Its pauses between
// sentences are shorter, so the rest of a reply isn't read over the end of the stopped one.
const SILENCED_QUIET_MS = 1500;

const DEFAULT_TIMING = Object.freeze({
    // Playback quiet this long means GPT-Live finished a piece.
    spokenIdleMs: 500,
    // No speech this long after sending a piece means GPT-Live skipped it.
    retryAfterMs: 4000,
    // A voice sample stops after this long even if playback never goes quiet.
    previewMaxMs: 15_000,
});

/** GPT-Live session settings. Azure validates the session strictly, so optional fields are sent only when set. */
export function sessionConfig(config, agentName) {
    const session = {
        model: config.deployment,
        instructions: buildInstructions(config, agentName),
        audio: { output: { voice: config.voice } },
        delegation: { type: "client" },
    };
    const input = greetingInput(config);
    if (input.length) session.input = input;
    if (config.speechEagerness !== "medium") session.speech_eagerness = config.speechEagerness;
    return session;
}

function chunkWhole(markdown, maxChars) {
    const chunker = new ReadoutChunker({ maxChars });
    return [...chunker.push(markdown), ...chunker.flush()];
}

/**
 * Runs one voice conversation: microphone to GPT-Live, GPT-Live hand-offs to the
 * agent session, the agent's streamed reply back to GPT-Live to be read aloud.
 */
export class TalkController {
    constructor({ session, pluginRoot, env = process.env, deps = {}, timing = {} }) {
        this.session = session;
        this.timing = { ...DEFAULT_TIMING, ...timing };
        this.pluginRoot = pluginRoot;
        this.env = env;
        this.deps = {
            getAzureToken,
            ensureNativeHelper,
            typeIntoPane,
            openVoicePicker,
            findNode: () => findOnPath("node", env),
            LiveClient,
            NativeAudio,
            FfmpegAudio,
            ...deps,
        };
        // Survives session restarts: true while the voice picker plays samples aloud.
        this.micMuted = false;
        // Set from the menu bar; survives the restart that a voice change does.
        this.userMuted = false;
        this.state = "idle";
        // Each session gets a run number; teardown bumps it so callbacks from an old session do nothing.
        this.run = 0;
        this.stopping = null;
        this.#reset();
    }

    get active() {
        return this.state !== "idle";
    }

    #reset() {
        this.live = null;
        this.audio = null;
        this.config = null;
        this.tracker = new TranscriptTracker();
        this.chunker = null;
        this.queue = [];
        this.remainder = [];
        this.paused = false;
        this.inFlight = null;
        this.currentDelegation = null;
        this.lastDelivered = null;
        this.lastDeliveredAt = 0;
        this.mode = "talk";
        this.playbackActive = false;
        this.userSpeaking = false;
        this.userStoppedAt = 0;
        this.lastSpeechAt = 0;
        this.quietMs = Infinity;
        this.mutedUntil = 0;
        this.silenced = false;
        this.silencedAt = 0;
        this.silencedQuietMs = 0;
        this.menuState = null;
        this.micBuffer = Buffer.alloc(0);
        this.streamedMessages = new Set();
        this.summaryText = "";
        this.lastToolNoteAt = 0;
        this.unsubscribers = [];
        this.pumpTimer = null;
        this.audioRestarts = 0;
    }

    #log(message, level) {
        return this.session.log(`talk-pilot: ${message}`, level ? { level } : undefined).catch(() => {});
    }

    /** With `debug` on, appends a line to the debug log (default ~/Library/Logs/talk-pilot/debug.log). */
    #debug(message) {
        if (!this.config?.debug) return;
        try {
            const path = debugLogPath(this.config);
            mkdirSync(dirname(path), { recursive: true });
            appendFileSync(path, `${new Date().toISOString()} ${message}\n`);
        } catch {
            // Debug logging must never break the conversation.
        }
    }

    /**
     * Starts a voice conversation. With `preview`, it only says the greeting and stops, which
     * is how a newly picked voice is played.
     */
    async start({ greeting, preview = false, quiet = false, keepMuted = false } = {}) {
        if (this.stopping) await this.stopping;
        if (this.state !== "idle" && this.mode === "preview" && !preview) await this.#teardown();
        if (this.state !== "idle") {
            await this.#log("already listening. Use /shush to stop.");
            return;
        }
        const run = ++this.run;
        const current = () => this.run === run;
        this.state = "starting";
        this.mode = preview ? "preview" : "talk";
        if (!preview && !keepMuted) this.userMuted = false;
        try {
            const { path, config, problems } = loadConfig(this.env);
            if (problems.length) throw new Error(`fix ${path}: ${problems.join(" ")}`);
            if (greeting !== undefined) config.greeting = greeting;
            this.config = config;
            this.chunker = new ReadoutChunker({ maxChars: config.readout.maxChunkChars });
            if (!quiet) await this.#log("starting voice (GPT-Live on Azure)…");

            const [{ token }, audio] = await Promise.all([
                this.deps.getAzureToken({ azCommand: config.azCommand }),
                this.#createAudio(),
            ]);
            if (!current()) return;
            this.audio = audio;

            const live = new this.deps.LiveClient({ url: liveSessionsUrl(config.endpoint), token });
            this.live = live;
            live.on("event", (event) => current() && this.#onLiveEvent(event, run));
            live.on("close", () => current() && this.#onLiveClosed());
            await live.connect(sessionConfig(config, this.session.agentName));
            if (!current()) return;

            await this.#startAudio(audio, run);
            if (!current()) return;
            if (preview) {
                this.state = "running";
                await this.#waitForSample(run);
                if (current()) await this.#teardown();
                return;
            }
            this.#subscribeToAgent(run);
            this.pumpTimer = setInterval(() => this.#pump(), PUMP_INTERVAL_MS);
            this.state = "running";
            const how = this.#inputTerminal() ? "typed into this pane" : `sent to ${this.session.agentName ?? "Copilot"}`;
            const echo = audio.echoCancelled ? "" : " No echo cancellation: use headphones.";
            const muted = this.userMuted ? " The microphone is muted; unmute it from the menu bar." : "";
            await this.#log(
                `listening with ${config.voice}. Your requests are ${how}. Say "stop" to quiet the voice, "continue" to resume, "shush" to end.${echo}${muted}`,
            );
        } catch (error) {
            // A stop during startup already cleaned up; its errors are expected.
            if (!current()) return;
            await this.#log(error.message, "error");
            await this.#teardown();
        }
    }

    /** Waits until GPT-Live has said the voice sample, then returns. */
    async #waitForSample(run) {
        const started = Date.now();
        while (this.run === run && Date.now() - started < this.timing.previewMaxMs) {
            const spoken = this.lastSpeechAt > 0;
            const quiet = !this.playbackActive && Date.now() - this.lastSpeechAt > this.timing.spokenIdleMs + 400;
            if (spoken && quiet) return;
            await new Promise((resolve) => setTimeout(resolve, 100));
        }
    }

    /**
     * Picks a voice by name, or from a picker when no name is given, and saves it. In Rex, cmux
     * and herdr the picker opens in a pane below Copilot and plays each voice as you move to it;
     * elsewhere Copilot's own picker is used and the chosen voice plays a sample.
     */
    async chooseVoice(name = "") {
        // Slash commands don't await this, so a bad config file must be reported, not thrown.
        try {
            await this.#chooseVoice(name);
        } catch (error) {
            await this.#log(error.message, "error");
        }
    }

    async #chooseVoice(name) {
        let voice = name.trim() ? findVoice(name) : null;
        if (name.trim() && !voice) {
            await this.#log(`unknown voice "${name.trim()}". Voices: ${VOICES.map((v) => v.id).join(", ")}.`, "error");
            return;
        }
        if (voice) return this.#applyVoice(voice, { sample: true });
        const terminal = this.#terminal();
        const node = terminal ? this.deps.findNode() : null;
        if (node) return this.#pickInPane(node, terminal);
        let picked = null;
        try {
            picked = await this.session.ui.select("Pick a voice for talk-pilot. You'll hear a sample.", VOICES.map(voiceLabel));
        } catch {
            await this.#log(`run /talk voice <name>. Voices: ${VOICES.map((v) => v.id).join(", ")}.`);
            return;
        }
        if (picked) await this.#applyVoice(findVoice(picked), { sample: true });
    }

    async #pickInPane(node, terminal) {
        if (this.picking) return;
        this.picking = true;
        // The samples play through the speakers, so GPT-Live gets silence instead of the microphone.
        this.micMuted = true;
        try {
            const result = await this.deps.openVoicePicker({
                terminal,
                script: join(this.pluginRoot, "extensions", "talk-pilot", "voice-picker.mjs"),
                node,
                commands: this.#terminalCommands(),
                env: this.env,
            });
            const voice = findVoice(result?.voice);
            if (voice) await this.#applyVoice(voice, { sample: false });
            else await this.#log("voice unchanged.");
        } catch (error) {
            await this.#log(`voice picker failed: ${error.message}`, "error");
        } finally {
            this.micMuted = false;
            this.picking = false;
        }
    }

    /** Saves the voice. With `sample`, the voice says a short sample; a conversation restarts with it. */
    async #applyVoice(voice, { sample }) {
        const { path } = loadConfig(this.env);
        try {
            saveConfig(path, { voice: voice.id });
        } catch (error) {
            await this.#log(error.message, "error");
            return;
        }
        await this.#log(`voice set to ${voiceLabel(voice)}.`);
        if (this.stopping) await this.stopping;
        const talking = this.state !== "idle" && this.mode === "talk";
        if (!sample && !talking) return;
        if (this.state !== "idle") await this.#teardown();
        const restart = { quiet: true, keepMuted: true };
        await this.start(sample ? { ...restart, greeting: voiceSample(voice.id), preview: !talking } : restart);
    }

    async stop(reason = "stopped") {
        if (this.state === "idle") {
            await this.#log("not listening. Use /talk to start.");
            return;
        }
        if (this.state === "stopping") {
            await this.stopping;
            return;
        }
        const usage = await this.#teardown();
        const seconds = usage?.seconds ?? (usage?.duration_ms ? usage.duration_ms / 1000 : 0);
        const minutes = seconds ? ` after ${(seconds / 60).toFixed(1)} min` : "";
        await this.#log(`${reason}${minutes}.`);
    }

    /** Stops everything the current session started. Safe to call more than once. */
    #teardown() {
        if (this.stopping) return this.stopping;
        this.run += 1;
        this.state = "stopping";
        const { live, audio, unsubscribers, pumpTimer } = this;
        this.stopping = (async () => {
            clearInterval(pumpTimer);
            for (const unsubscribe of unsubscribers) {
                try {
                    unsubscribe();
                } catch {
                    // Already unsubscribed.
                }
            }
            if (audio) {
                audio.removeAllListeners();
                audio.stop();
            }
            let usage = null;
            if (live) {
                usage = await live.close().catch(() => null);
                live.removeAllListeners();
            }
            this.#reset();
            this.state = "idle";
            return usage;
        })().finally(() => {
            this.stopping = null;
        });
        return this.stopping;
    }

    /** The terminal pane the agent runs in, when talk-pilot can type into it; null means the SDK. */
    #terminal() {
        const config = this.config ?? loadConfig(this.env).config;
        return detectTerminal(this.env, config.input.method);
    }

    /**
     * The pane requests are typed into, or null to send them through the session. A host that
     * sends directly (Pi) still opens the voice picker in the pane; only `input.method` set to a
     * terminal makes it type requests there.
     */
    #inputTerminal() {
        const config = this.config ?? loadConfig(this.env).config;
        if (config.input.method === "auto" && this.session.inputMethod === "sdk") return null;
        return this.#terminal();
    }

    #terminalCommands() {
        const config = this.config ?? loadConfig(this.env).config;
        return { rex: config.rexCommand, cmux: config.cmuxCommand, herdr: config.herdrCommand };
    }

    #inputMethod() {
        return this.#inputTerminal()?.kind ?? "sdk";
    }

    async #createAudio() {
        const { audio } = this.config;
        const log = (message) => this.#debug(message);
        const useNative = audio.backend === "native" || (audio.backend === "auto" && process.platform === "darwin");
        if (useNative) {
            try {
                const binary = await this.deps.ensureNativeHelper({
                    source: join(this.pluginRoot, "native", "TalkPilotAudio.swift"),
                    onBuild: () => this.#log("building the audio helper (first run only)…"),
                });
                return new this.deps.NativeAudio({
                    binary,
                    echoCancellation: audio.echoCancellation,
                    bargeInDb: audio.bargeInDb,
                    statusItem: this.mode === "talk" && this.config.menuBar !== false,
                    log,
                });
            } catch (error) {
                if (audio.backend === "native") throw error;
                await this.#log(`native audio unavailable (${error.message}); using ffmpeg.`, "warning");
            }
        }
        return new this.deps.FfmpegAudio({ inputDevice: audio.inputDevice, bargeInDb: audio.bargeInDb, log });
    }

    async #startAudio(audio, run) {
        const on = (type, handler) => audio.on(type, (event) => this.run === run && handler(event));
        on("mic", (chunk) => this.#onMic(chunk));
        on("speech_start", () => {
            if (this.userMuted) return;
            this.userSpeaking = true;
            this.#debug("helper: speech start");
        });
        on("speech_stop", () => {
            if (this.userMuted) return;
            this.#debug("helper: speech stop");
            this.userSpeaking = false;
            this.userStoppedAt = Date.now();
        });
        on("barge_in", () => !this.userMuted && this.#interruptReadout("barge-in"));
        on("playback_start", () => {
            this.playbackActive = true;
            this.#syncMenu();
        });
        on("playback_idle", () => {
            this.playbackActive = false;
            this.#syncMenu();
        });
        on("menu", (event) => this.#onMenu(event.action));
        on("failure", (event) => this.#log(`audio: ${event.message}`, "warning"));
        on("exit", ({ code }) => this.#onAudioExit(code, run));
        await audio.start();
        this.menuState = null;
        this.#syncMenu();
    }

    /** Handles a click in the menu bar item. */
    #onMenu(action) {
        this.#debug(`menu: ${action}`);
        switch (action) {
            case "mute":
            case "unmute":
                this.userMuted = action === "mute";
                if (this.userMuted) this.userSpeaking = false;
                this.#log(this.userMuted ? "microphone muted." : "microphone on.");
                break;
            case "stop-speaking":
                this.#silence();
                break;
            case "continue":
                this.#resumeReadout(this.currentDelegation);
                break;
            case "voice":
                this.chooseVoice("").catch((error) => this.#log(`voice change failed: ${error.message}`, "error"));
                return;
            case "end":
                this.stop("voice stopped");
                return;
            default:
                return;
        }
        this.#syncMenu();
    }

    /** Stops what GPT-Live is saying now. The rest of the reply waits for "continue"; Copilot keeps working. */
    #silence() {
        const now = Date.now();
        const talking = this.inFlight || this.playbackActive || now - this.lastSpeechAt < this.timing.spokenIdleMs;
        if (talking) this.live?.instructions(STOP_SPEAKING_INSTRUCTION, null);
        this.silenced = true;
        this.silencedAt = now;
        this.silencedQuietMs = 0;
        if (this.inFlight || this.queue.length) this.#interruptReadout("stop");
        else this.audio?.flush();
        // Copilot's next words wait too, even when nothing was queued yet.
        this.paused = true;
    }

    #resumeReadout(delegationId) {
        const pending = this.remainder.length > 0;
        this.paused = false;
        if (!pending) return false;
        this.queue.push(...this.remainder);
        this.remainder = [];
        this.currentDelegation = delegationId;
        return true;
    }

    /** Sends the conversation state to the menu bar item when it changes. */
    #syncMenu() {
        if (this.mode !== "talk" || !this.audio?.setState) return;
        const state = {
            muted: this.userMuted,
            speaking: this.playbackActive && !this.silenced,
            reading: Boolean(this.inFlight || this.queue.length),
            canResume: this.remainder.length > 0,
            voice: this.config?.voice ?? "",
        };
        const json = JSON.stringify(state);
        if (json === this.menuState) return;
        this.menuState = json;
        this.audio.setState(state);
    }

    async #onAudioExit(code, run) {
        if (this.state !== "running") return;
        if (code === 5 && this.audioRestarts < 3) {
            this.audioRestarts += 1;
            await this.#log("audio device changed; restarting audio.");
            this.audio.removeAllListeners();
            // The old device can't report the end of playback or speech, so start from a clean state
            // and read the interrupted piece again.
            this.playbackActive = false;
            this.userSpeaking = false;
            if (this.inFlight) {
                this.queue.unshift(this.inFlight.content);
                this.inFlight = null;
            }
            try {
                const audio = await this.#createAudio();
                if (this.run !== run) return;
                this.audio = audio;
                await this.#startAudio(audio, run);
                return;
            } catch (error) {
                if (this.run !== run) return;
                await this.#log(`audio restart failed: ${error.message}`, "error");
            }
        } else {
            await this.#log(`audio stopped unexpectedly (${code}).`, "error");
        }
        if (this.run === run) await this.stop("voice stopped");
    }

    #onMic(chunk) {
        if (this.micMuted || this.userMuted) chunk = Buffer.alloc(chunk.length);
        this.micBuffer = this.micBuffer.length ? Buffer.concat([this.micBuffer, chunk]) : chunk;
        if (this.micBuffer.length < MIC_BATCH_BYTES) return;
        const even = this.micBuffer.length - (this.micBuffer.length % 2);
        this.live?.appendAudio(this.micBuffer.subarray(0, even));
        this.micBuffer = this.micBuffer.subarray(even);
    }

    #onLiveEvent(event, run) {
        switch (event.type) {
            case "session.output_audio.delta": {
                const now = Date.now();
                const pcm = Buffer.from(event.delta, "base64");
                const ms = pcm.length / 48;
                // GPT-Live sends audio all the time, near-silent while it isn't speaking. Only speech
                // counts as talking, and long quiet isn't played, so playback goes idle between replies.
                if (levelDb(pcm) >= SPEECH_DB) {
                    // GPT-Live may send nothing between replies, so a gap also ends a stop. Quiet from
                    // before the stop doesn't count: GPT-Live may not have started the stopped piece yet.
                    if (this.silenced && now - Math.max(this.lastSpeechAt, this.silencedAt) > SILENCED_QUIET_MS) this.silenced = false;
                    this.silencedQuietMs = 0;
                    this.lastSpeechAt = now;
                    this.quietMs = 0;
                    if (this.inFlight) {
                        this.inFlight.gotAudio = true;
                        this.inFlight.audioMs += ms;
                    }
                } else {
                    this.quietMs += ms;
                    this.silencedQuietMs += ms;
                    if (this.silenced && this.silencedQuietMs >= SILENCED_QUIET_MS) this.silenced = false;
                    if (this.quietMs > TRAILING_QUIET_MS) break;
                }
                if (now >= this.mutedUntil && !this.silenced) this.audio?.play(pcm);
                break;
            }
            case "session.input_transcript.delta": {
                this.#debug(`heard: ${JSON.stringify(event.delta)}`);
                const words = this.tracker.addUser(event);
                if (!words || this.mode !== "talk") break;
                if (isShushIntent(this.tracker.pendingText())) {
                    this.stop("voice stopped");
                    break;
                }
                // Without echo cancellation the microphone hears GPT-Live, so only trust it with it on.
                if (this.audio?.echoCancelled && this.inFlight) this.#interruptReadout("transcript");
                break;
            }
            case "session.delegation.created":
                if (this.mode !== "talk") break;
                this.#onDelegation(event, run).catch((error) => this.#log(`hand-off failed: ${error.message}`, "error"));
                break;
            case "session.output_transcript.delta":
                this.#debug(`said: ${JSON.stringify(event.delta)}`);
                if (this.inFlight) this.inFlight.said += event.delta;
                break;
            case "session.usage.updated":
                break;
            case "error":
                this.#debug(`GPT-Live error ${JSON.stringify(event.error)}`);
                this.#log(`GPT-Live error ${event.error?.code ?? ""}: ${event.error?.message ?? "no details"}`, "warning");
                break;
            default:
                this.#debug(`live event ${event.type}`);
        }
    }

    #onLiveClosed() {
        if (this.state === "running") {
            this.#log("GPT-Live ended the session. Use /talk to start again.", "warning");
            this.#teardown();
        }
    }

    async #waitForTranscript(maxMs = 1500, quietMs = 600) {
        const deadline = Date.now() + maxMs;
        while (Date.now() < deadline && this.tracker.quietFor() < quietMs) {
            await new Promise((resolve) => setTimeout(resolve, 100));
        }
    }

    async #onDelegation(event, run) {
        const id = event.delegation?.id ?? null;
        await this.#waitForTranscript();
        if (this.run !== run) return;
        const text = this.tracker.takeRequest(event.offset_ms);
        this.#debug(`delegation ${id} at ${event.offset_ms}: "${text}"`);
        if (!text) {
            // GPT-Live often opens extra hand-offs for a request it already handed over.
            const recent = Date.now() - this.lastDeliveredAt < RECENT_DELIVERY_MS;
            this.live?.thinking(
                recent
                    ? "No new words with this hand-off. The user's last request already reached the agent, which is working on it. Don't ask the user to repeat it."
                    : "No words reached the agent with this hand-off. Ask the user to repeat only if they clearly asked for something new.",
                id,
            );
            return;
        }
        if (isShushIntent(text)) {
            await this.stop("voice stopped");
            return;
        }
        if (isStopIntent(text)) {
            // Only the voice stops; Copilot's turn keeps running.
            this.#silence();
            this.live?.thinking(
                "The user said stop, so you stopped talking. The coding agent keeps working; the rest of its reply waits until the user says continue.",
                id,
            );
            return;
        }
        if (isContinueIntent(text)) {
            if (!this.#resumeReadout(id)) this.live?.commentary("There's nothing left to read.", id);
            return;
        }
        this.#dropReadout({ flush: false });
        this.currentDelegation = id;
        const line = toComposerLine(text);
        this.lastDelivered = line;
        this.lastDeliveredAt = Date.now();
        await this.#deliver(line);
        if (this.run !== run) return;
        this.live?.thinking(`Sent to the coding agent: "${line}". Its reply arrives as commentary.`, id);
    }

    async #deliver(line) {
        this.#debug(`deliver via ${this.#inputMethod()}: ${JSON.stringify(line)}`);
        const terminal = this.#inputTerminal();
        if (terminal) {
            try {
                await this.deps.typeIntoPane(line, { terminal, commands: this.#terminalCommands(), env: this.env });
                return;
            } catch (error) {
                await this.#log(`typing through ${TERMINAL_NAMES[terminal.kind]} failed (${error.message}); sending directly.`, "warning");
            }
        }
        await this.session.send({ prompt: line });
    }

    #subscribeToAgent(run) {
        const on = (type, handler) => this.unsubscribers.push(this.session.on(type, (event) => this.run === run && handler(event)));
        on("assistant.message_delta", (event) => {
            if (event.agentId) return;
            this.streamedMessages.add(event.data.messageId);
            if (this.config.readout.mode === "verbatim") this.#enqueue(this.chunker.push(event.data.deltaContent ?? ""));
            else this.summaryText += event.data.deltaContent ?? "";
        });
        on("assistant.message", (event) => {
            if (event.agentId) return;
            const content = event.data.content ?? "";
            const streamed = this.streamedMessages.delete(event.data.messageId);
            if (this.config.readout.mode === "verbatim") {
                const rest = this.chunker.flush();
                this.#enqueue(streamed ? rest : chunkWhole(content, this.config.readout.maxChunkChars));
            } else {
                const text = speakableText(streamed ? this.summaryText : content);
                this.summaryText = "";
                if (text) this.#enqueue([text.slice(0, SUMMARY_MAX_CHARS)]);
            }
        });
        on("tool.execution_start", (event) => {
            if (event.agentId || !this.live) return;
            const now = Date.now();
            if (now - this.lastToolNoteAt < 3000) return;
            this.lastToolNoteAt = now;
            this.live.thinking(`The coding agent is running the ${event.data.toolName} tool.`, this.currentDelegation);
        });
        on("user.message", (event) => {
            if (event.agentId) return;
            const typedByVoice = this.lastDelivered && String(event.data.content ?? "").trim() === this.lastDelivered;
            if (!typedByVoice) this.currentDelegation = null;
            this.lastDelivered = null;
            if (this.queue.length || this.inFlight) this.#dropReadout({ flush: false });
        });
        on("session.shutdown", () => this.#teardown());
    }

    #enqueue(chunks) {
        // After the user talks over the read-out, the rest of the reply waits for "continue".
        const target = this.paused ? this.remainder : this.queue;
        for (const chunk of chunks) if (chunk && chunk.trim()) target.push(chunk.trim());
    }

    #pump() {
        this.#syncMenu();
        if (!this.live?.started) return;
        const now = Date.now();
        if (this.inFlight && !this.#settle(now)) return;
        const gptQuiet = this.silenced
            ? now - Math.max(this.lastSpeechAt, this.silencedAt) > SILENCED_QUIET_MS
            : !this.playbackActive && now - this.lastSpeechAt > this.timing.spokenIdleMs;
        if (!this.queue.length || !gptQuiet || this.userSpeaking || now - this.userStoppedAt < USER_GAP_MS) return;
        const max = this.config.readout.maxChunkChars;
        let content = this.queue.shift();
        while (this.queue.length && content.length + 1 + this.queue[0].length <= max) content += ` ${this.queue.shift()}`;
        this.silenced = false;
        this.live.commentary(content, this.currentDelegation);
        this.#debug(`read-out: ${JSON.stringify(content)}`);
        this.inFlight = this.#flight(content, 1, now);
    }

    #flight(content, attempt, now) {
        return { content, sentences: splitSentences(content), attempt, sentAt: now, gotAudio: false, audioMs: 0, said: "" };
    }

    /**
     * Checks the piece GPT-Live is reading against what it actually said, and asks again for
     * anything it skipped. Returns true when nothing is in flight anymore.
     */
    #settle(now) {
        const flight = this.inFlight;
        const quiet = !this.playbackActive && now - this.lastSpeechAt > this.timing.spokenIdleMs;
        if (flight.gotAudio && !quiet) return false;
        if (!flight.gotAudio && now - flight.sentAt < this.timing.retryAfterMs) return false;
        const verbatim = this.config.readout.mode === "verbatim";
        let missing = [];
        if (!flight.gotAudio) missing = flight.sentences;
        else if (verbatim) missing = unspokenSentences(flight.sentences, flight.said, flight.audioMs);
        if (!missing.length) {
            this.inFlight = null;
            return true;
        }
        if (this.userSpeaking) return false;
        if (flight.attempt >= MAX_READ_ATTEMPTS) {
            this.#debug(`read-out gave up: ${JSON.stringify(missing.join(" "))}`);
            this.#log("GPT-Live skipped part of a reply; it's on screen.", "warning");
            this.inFlight = null;
            return true;
        }
        const text = missing.join(" ");
        if (verbatim) this.live.instructions(readAloudInstruction(text), null);
        else this.live.commentary(text, this.currentDelegation);
        this.#debug(`read-out retry ${flight.attempt + 1}: ${JSON.stringify(text)}`);
        this.inFlight = this.#flight(text, flight.attempt + 1, now);
        return false;
    }

    #interruptReadout(reason) {
        if (!this.inFlight && this.queue.length === 0) return;
        this.#debug(`read-out interrupted (${reason})`);
        this.mutedUntil = Date.now() + BARGE_IN_MUTE_MS;
        this.audio?.flush();
        const flight = this.inFlight;
        const unspoken = flight ? unspokenSentences(flight.sentences, flight.said, flight.audioMs) : [];
        this.remainder = [...this.remainder, ...(unspoken.length ? [unspoken.join(" ")] : []), ...this.queue];
        this.queue = [];
        this.inFlight = null;
        this.paused = true;
    }

    #dropReadout({ flush = true } = {}) {
        this.queue = [];
        this.remainder = [];
        this.paused = false;
        this.inFlight = null;
        this.silenced = false;
        this.chunker?.reset();
        this.summaryText = "";
        if (flush && this.playbackActive) this.audio?.flush();
    }
}
