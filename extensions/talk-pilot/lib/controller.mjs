import { join } from "node:path";
import { FfmpegAudio, NativeAudio } from "./audio.mjs";
import { getAzureToken } from "./azure-token.mjs";
import { liveSessionsUrl, loadConfig } from "./config.mjs";
import { buildInstructions, greetingInput } from "./instructions.mjs";
import { isContinueIntent, isStopIntent, toComposerLine } from "./intent.mjs";
import { LiveClient } from "./live-client.mjs";
import { ensureNativeHelper } from "./native-build.mjs";
import { ReadoutChunker, speakableText } from "./readout.mjs";
import { currentRexBlock, typeIntoPane } from "./rex.mjs";
import { TranscriptTracker } from "./turns.mjs";

const MIC_BATCH_BYTES = 2400;
const PUMP_INTERVAL_MS = 150;
const SPOKEN_IDLE_MS = 500;
const NO_SPEECH_TIMEOUT_MS = 10_000;
const BARGE_IN_MUTE_MS = 350;
const SUMMARY_MAX_CHARS = 1600;

/** GPT-Live session settings. Azure validates the session strictly, so optional fields are sent only when set. */
export function sessionConfig(config) {
    const session = {
        model: config.deployment,
        instructions: buildInstructions(config),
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
 * Copilot pane, Copilot's streamed reply back to GPT-Live to be read aloud.
 */
export class TalkController {
    constructor({ session, pluginRoot, env = process.env, deps = {} }) {
        this.session = session;
        this.pluginRoot = pluginRoot;
        this.env = env;
        this.deps = { getAzureToken, ensureNativeHelper, typeIntoPane, LiveClient, NativeAudio, FfmpegAudio, ...deps };
        this.state = "idle";
        this.#reset();
    }

    get active() {
        return this.state === "starting" || this.state === "running";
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
        this.playbackActive = false;
        this.userSpeaking = false;
        this.userStoppedAt = 0;
        this.lastAudioAt = 0;
        this.mutedUntil = 0;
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

    #debug(message) {
        if (this.config?.debug) console.error(`[talk-pilot] ${message}`);
    }

    async start() {
        if (this.active) {
            await this.#log("already listening. Use /shush to stop.");
            return;
        }
        this.state = "starting";
        try {
            const { path, config, problems } = loadConfig(this.env);
            if (problems.length) throw new Error(`fix ${path}: ${problems.join(" ")}`);
            this.config = config;
            this.chunker = new ReadoutChunker({ maxChars: config.readout.maxChunkChars });
            await this.#log("starting voice (GPT-Live on Azure)…");

            const [{ token }, audio] = await Promise.all([
                this.deps.getAzureToken({ azCommand: config.azCommand }),
                this.#createAudio(),
            ]);
            if (this.state !== "starting") return;
            this.audio = audio;

            const live = new this.deps.LiveClient({ url: liveSessionsUrl(config.endpoint), token });
            this.live = live;
            live.on("event", (event) => this.#onLiveEvent(event));
            live.on("close", () => this.#onLiveClosed());
            await live.connect(sessionConfig(config));
            if (this.state !== "starting") {
                await live.close(1000);
                return;
            }

            await this.#startAudio();
            if (this.state !== "starting") {
                audio.stop();
                return;
            }
            this.#subscribeToCopilot();
            this.pumpTimer = setInterval(() => this.#pump(), PUMP_INTERVAL_MS);
            this.state = "running";
            const how = this.#inputMethod() === "rex" ? "typed into this pane" : "sent to Copilot";
            const echo = this.audio.echoCancelled ? "" : " No echo cancellation: use headphones.";
            await this.#log(`listening. Talk to Copilot; your requests are ${how}. Say "stop" to cancel a turn, /shush to end.${echo}`);
        } catch (error) {
            await this.#log(error.message, "error");
            await this.#teardown();
        }
    }

    async stop(reason = "stopped") {
        if (this.state === "idle") {
            await this.#log("not listening. Use /talk to start.");
            return;
        }
        const usage = await this.#teardown();
        const minutes = usage?.duration_ms ? ` after ${(usage.duration_ms / 60000).toFixed(1)} min` : "";
        await this.#log(`${reason}${minutes}.`);
    }

    async #teardown() {
        this.state = "stopping";
        clearInterval(this.pumpTimer);
        for (const unsubscribe of this.unsubscribers) {
            try {
                unsubscribe();
            } catch {
                // Already unsubscribed.
            }
        }
        this.audio?.stop();
        let usage = null;
        if (this.live) usage = await this.live.close().catch(() => null);
        this.#reset();
        this.state = "idle";
        return usage;
    }

    #inputMethod() {
        const method = this.config.input.method;
        if (method !== "auto") return method;
        return currentRexBlock(this.env) ? "rex" : "sdk";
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
                return new this.deps.NativeAudio({ binary, echoCancellation: audio.echoCancellation, bargeInDb: audio.bargeInDb, log });
            } catch (error) {
                if (audio.backend === "native") throw error;
                await this.#log(`native audio unavailable (${error.message}); using ffmpeg.`, "warning");
            }
        }
        return new this.deps.FfmpegAudio({ inputDevice: audio.inputDevice, bargeInDb: audio.bargeInDb, log });
    }

    async #startAudio() {
        const audio = this.audio;
        audio.on("mic", (chunk) => this.#onMic(chunk));
        audio.on("speech_start", () => {
            this.userSpeaking = true;
        });
        audio.on("speech_stop", () => {
            this.userSpeaking = false;
            this.userStoppedAt = Date.now();
        });
        audio.on("barge_in", () => this.#interruptReadout("barge-in"));
        audio.on("playback_start", () => {
            this.playbackActive = true;
        });
        audio.on("playback_idle", () => {
            this.playbackActive = false;
        });
        audio.on("exit", ({ code }) => this.#onAudioExit(code));
        await audio.start();
    }

    async #onAudioExit(code) {
        if (this.state !== "running") return;
        if (code === 5 && this.audioRestarts < 3) {
            this.audioRestarts += 1;
            await this.#log("audio device changed; restarting audio.");
            try {
                this.audio.removeAllListeners();
                this.audio = await this.#createAudio();
                await this.#startAudio();
                return;
            } catch (error) {
                await this.#log(`audio restart failed: ${error.message}`, "error");
            }
        } else {
            await this.#log(`audio stopped unexpectedly (${code}).`, "error");
        }
        await this.stop("voice stopped");
    }

    #onMic(chunk) {
        this.micBuffer = this.micBuffer.length ? Buffer.concat([this.micBuffer, chunk]) : chunk;
        if (this.micBuffer.length < MIC_BATCH_BYTES) return;
        const even = this.micBuffer.length - (this.micBuffer.length % 2);
        this.live?.appendAudio(this.micBuffer.subarray(0, even));
        this.micBuffer = this.micBuffer.subarray(even);
    }

    #onLiveEvent(event) {
        switch (event.type) {
            case "session.output_audio.delta": {
                const now = Date.now();
                this.lastAudioAt = now;
                if (this.inFlight) this.inFlight.gotAudio = true;
                if (now >= this.mutedUntil) this.audio?.play(Buffer.from(event.delta, "base64"));
                break;
            }
            case "session.input_transcript.delta":
                this.tracker.addUser(event);
                if (this.audio?.echoCancelled && this.inFlight?.gotAudio && this.playbackActive) {
                    this.#interruptReadout("transcript");
                }
                break;
            case "session.delegation.created":
                this.#onDelegation(event).catch((error) => this.#log(`hand-off failed: ${error.message}`, "error"));
                break;
            case "error":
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

    async #onDelegation(event) {
        const id = event.delegation?.id ?? null;
        await this.#waitForTranscript();
        const text = this.tracker.takeRequest(event.offset_ms);
        this.#debug(`delegation ${id} at ${event.offset_ms}: "${text}"`);
        if (!text) {
            this.live?.commentary("The request wasn't heard clearly. Ask the user to say it again.", id);
            return;
        }
        if (isStopIntent(text)) {
            this.#dropReadout();
            await this.session.abort().catch(() => {});
            this.live?.commentary("Stopped. The agent's current turn was cancelled.", id);
            return;
        }
        if (isContinueIntent(text)) {
            if (this.remainder.length) {
                this.queue.push(...this.remainder);
                this.remainder = [];
                this.paused = false;
                this.currentDelegation = id;
            } else {
                this.live?.commentary("There's nothing left to read.", id);
            }
            return;
        }
        this.#dropReadout({ flush: false });
        this.currentDelegation = id;
        const line = toComposerLine(text);
        this.lastDelivered = line;
        await this.#deliver(line);
        this.live?.thinking(`Sent to the coding agent: "${line}". Its reply arrives as commentary.`, id);
    }

    async #deliver(line) {
        if (this.#inputMethod() === "rex") {
            try {
                await this.deps.typeIntoPane(line, { block: currentRexBlock(this.env), rexCommand: this.config.rexCommand });
                return;
            } catch (error) {
                await this.#log(`typing through Rex failed (${error.message}); sending directly.`, "warning");
            }
        }
        await this.session.send({ prompt: line });
    }

    #subscribeToCopilot() {
        const on = (type, handler) => this.unsubscribers.push(this.session.on(type, handler));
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
        if (!this.live?.started || this.queue.length === 0) return;
        const now = Date.now();
        if (this.inFlight) {
            const { sentAt, gotAudio } = this.inFlight;
            const quiet = !this.playbackActive && now - this.lastAudioAt > SPOKEN_IDLE_MS;
            if (gotAudio ? quiet : now - sentAt > NO_SPEECH_TIMEOUT_MS) this.inFlight = null;
            else return;
        }
        if (this.userSpeaking || now - this.userStoppedAt < 800) return;
        const max = this.config.readout.maxChunkChars;
        let content = this.queue.shift();
        while (this.queue.length && content.length + 1 + this.queue[0].length <= max) content += ` ${this.queue.shift()}`;
        this.live.commentary(content, this.currentDelegation);
        this.inFlight = { sentAt: now, gotAudio: false, content };
    }

    #interruptReadout(reason) {
        if (!this.inFlight && this.queue.length === 0) return;
        this.#debug(`read-out interrupted (${reason})`);
        this.mutedUntil = Date.now() + BARGE_IN_MUTE_MS;
        this.audio?.flush();
        this.remainder = [...this.remainder, ...(this.inFlight ? [this.inFlight.content] : []), ...this.queue];
        this.queue = [];
        this.inFlight = null;
        this.paused = true;
    }

    #dropReadout({ flush = true } = {}) {
        this.queue = [];
        this.remainder = [];
        this.paused = false;
        this.inFlight = null;
        this.chunker?.reset();
        this.summaryText = "";
        if (flush && this.playbackActive) this.audio?.flush();
    }
}
