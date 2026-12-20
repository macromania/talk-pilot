import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";

const BYTES_PER_SECOND = 24_000 * 2;

/**
 * GPT-Live output at or above this level is speech. GPT-Live sends audio for the whole session;
 * while it isn't speaking that audio is -80 dBFS or quieter, and its speech is -55 dBFS or louder.
 */
export const SPEECH_DB = -60;

/** RMS level of PCM16 audio in dBFS. */
export function levelDb(pcm) {
    let sum = 0;
    const samples = Math.floor(pcm.length / 2);
    for (let i = 0; i < samples; i++) {
        const value = pcm.readInt16LE(i * 2) / 32768;
        sum += value * value;
    }
    return 10 * Math.log10(Math.max(sum / Math.max(samples, 1), 1e-10));
}

function frame(type, payload = Buffer.alloc(0)) {
    const header = Buffer.alloc(5);
    header.write(type, 0, "ascii");
    header.writeUInt32LE(payload.length, 1);
    return Buffer.concat([header, payload]);
}

/** Energy-based speech detection for audio that has no native helper. */
export class EnergyDetector {
    constructor({ thresholdDb = -38, startFrames = 4, stopFrames = 25 } = {}) {
        Object.assign(this, { thresholdDb, startFrames, stopFrames, above: 0, below: 0, speaking: false });
    }

    /** Feeds one PCM16 frame and returns "start", "stop", or null. */
    step(pcm) {
        const db = levelDb(pcm);
        if (db > this.thresholdDb) {
            this.above += 1;
            this.below = 0;
        } else {
            this.below += 1;
            this.above = Math.max(0, this.above - 1);
        }
        if (!this.speaking && this.above >= this.startFrames) {
            this.speaking = true;
            return "start";
        }
        if (this.speaking && this.below >= this.stopFrames) {
            this.speaking = false;
            this.above = 0;
            return "stop";
        }
        return null;
    }
}

/**
 * Audio through the Swift helper: echo-cancelled microphone and speaker playback.
 * Emits mic, speech_start, speech_stop, barge_in, playback_start, playback_idle, exit.
 */
export class NativeAudio extends EventEmitter {
    constructor({ binary, echoCancellation = true, bargeInDb = -38, microphone = true, statusItem = false, log = () => {} }) {
        super();
        this.binary = binary;
        this.args = [
            ...(microphone ? [...(echoCancellation ? [] : ["--no-aec"]), "--barge-in-db", String(bargeInDb)] : ["--no-mic"]),
            ...(statusItem ? ["--status-item"] : []),
        ];
        this.log = log;
        this.child = null;
        this.echoCancelled = microphone && echoCancellation;
    }

    start(timeoutMs = 15_000) {
        return new Promise((resolve, reject) => {
            const child = spawn(this.binary, this.args, { stdio: ["pipe", "pipe", "pipe"] });
            this.child = child;
            let ready = false;
            let lineBuffer = "";
            const timer = setTimeout(() => {
                if (!ready) reject(new Error("The audio helper didn't start in time."));
            }, timeoutMs);
            child.stdout.on("data", (chunk) => this.emit("mic", chunk));
            child.stderr.on("data", (chunk) => {
                lineBuffer += chunk.toString();
                let newline = lineBuffer.indexOf("\n");
                while (newline !== -1) {
                    const line = lineBuffer.slice(0, newline).trim();
                    lineBuffer = lineBuffer.slice(newline + 1);
                    newline = lineBuffer.indexOf("\n");
                    if (!line) continue;
                    let event;
                    try {
                        event = JSON.parse(line);
                    } catch {
                        this.log(`audio helper: ${line}`);
                        continue;
                    }
                    if (event.event === "ready" && !ready) {
                        ready = true;
                        clearTimeout(timer);
                        resolve(event);
                    } else if (event.event === "error" && !ready) {
                        clearTimeout(timer);
                        reject(new Error(event.message));
                        continue;
                    }
                    // "error" is special for EventEmitter and would crash without a listener.
                    this.emit(event.event === "error" ? "failure" : event.event, event);
                }
            });
            child.stdin.on("error", () => {});
            child.on("error", (error) => {
                clearTimeout(timer);
                if (!ready) reject(error);
            });
            child.on("exit", (code, signal) => {
                clearTimeout(timer);
                this.child = null;
                if (!ready) reject(new Error(`The audio helper exited early (${code ?? signal}).`));
                this.emit("exit", { code, signal });
            });
        });
    }

    play(pcm) {
        if (this.child?.stdin.writable && pcm.length) this.child.stdin.write(frame("A", pcm));
    }

    flush() {
        if (this.child?.stdin.writable) this.child.stdin.write(frame("F"));
    }

    /** Updates the menu bar item: muted, speaking, reading, canResume, voice. */
    setState(state) {
        if (this.child?.stdin.writable) this.child.stdin.write(frame("S", Buffer.from(JSON.stringify(state))));
    }

    stop() {
        const child = this.child;
        if (!child) return;
        try {
            child.stdin.end(frame("Q"));
        } catch {
            // The helper may already be gone.
        }
        setTimeout(() => child.exitCode === null && child.kill("SIGKILL"), 1500).unref();
    }
}

/**
 * Fallback audio through ffmpeg (microphone) and ffplay (speakers). It has no echo
 * cancellation, so use headphones with it.
 */
export class FfmpegAudio extends EventEmitter {
    constructor({ inputDevice = ":0", bargeInDb = -38, log = () => {}, ffmpegCommand = "ffmpeg", ffplayCommand = "ffplay" }) {
        super();
        this.inputDevice = inputDevice;
        this.ffmpegCommand = ffmpegCommand;
        this.ffplayCommand = ffplayCommand;
        this.detector = new EnergyDetector({ thresholdDb: bargeInDb });
        this.log = log;
        this.mic = null;
        this.player = null;
        this.playbackEndsAt = 0;
        this.idleTimer = null;
        this.echoCancelled = false;
        this.stopped = false;
    }

    async start(timeoutMs = 10_000) {
        this.mic = spawn(
            this.ffmpegCommand,
            ["-loglevel", "error", "-f", "avfoundation", "-i", this.inputDevice, "-ac", "1", "-ar", "24000", "-f", "s16le", "-"],
            { stdio: ["ignore", "pipe", "pipe"] },
        );
        this.mic.on("error", (error) => this.log(`ffmpeg: ${error.message}`));
        this.mic.stderr.on("data", (chunk) => this.log(`ffmpeg: ${chunk.toString().trim()}`));
        let pending = Buffer.alloc(0);
        this.mic.stdout.on("data", (chunk) => {
            this.emit("mic", chunk);
            pending = Buffer.concat([pending, chunk]);
            while (pending.length >= 960) {
                const change = this.detector.step(pending.subarray(0, 960));
                pending = pending.subarray(960);
                if (change === "start") {
                    this.emit("speech_start", {});
                    if (this.playing) {
                        this.flush();
                        this.emit("barge_in", {});
                    }
                } else if (change === "stop") {
                    this.emit("speech_stop", {});
                }
            }
        });
        const micStarted = new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error("ffmpeg didn't deliver microphone audio in time.")), timeoutMs);
            this.mic.once("error", (error) => {
                clearTimeout(timer);
                reject(new Error(`ffmpeg could not start: ${error.message}`));
            });
            this.mic.once("exit", (code, signal) => {
                clearTimeout(timer);
                reject(new Error(`ffmpeg exited before audio started (${code ?? signal}).`));
            });
            this.mic.stdout.once("data", () => {
                clearTimeout(timer);
                resolve();
            });
        });
        try {
            await Promise.all([micStarted, this.#spawnPlayer()]);
        } catch (error) {
            this.stop();
            throw error;
        }
        this.mic.on("exit", (code, signal) => {
            if (!this.stopped) this.emit("exit", { code, signal });
        });
        return { backend: "ffmpeg" };
    }

    get playing() {
        return Date.now() < this.playbackEndsAt;
    }

    #spawnPlayer() {
        const player = spawn(
            this.ffplayCommand,
            ["-loglevel", "error", "-nodisp", "-fflags", "nobuffer", "-f", "s16le", "-ar", "24000", "-ch_layout", "mono", "-i", "-"],
            { stdio: ["pipe", "ignore", "ignore"] },
        );
        this.player = player;
        player.stdin.on("error", () => {});
        return new Promise((resolve, reject) => {
            player.once("spawn", resolve);
            player.on("error", (error) => {
                if (this.player === player) this.player = null;
                this.log(`ffplay: ${error.message}`);
                reject(new Error(`ffplay could not start: ${error.message}`));
            });
        });
    }

    play(pcm) {
        if (!this.player?.stdin.writable || !pcm.length) return;
        const now = Date.now();
        if (!this.playing) this.emit("playback_start", {});
        this.playbackEndsAt = Math.max(now, this.playbackEndsAt) + (pcm.length / BYTES_PER_SECOND) * 1000;
        this.player.stdin.write(pcm);
        clearTimeout(this.idleTimer);
        this.idleTimer = setTimeout(() => this.emit("playback_idle", {}), this.playbackEndsAt - now + 50);
    }

    flush() {
        const wasPlaying = this.playing;
        this.playbackEndsAt = 0;
        clearTimeout(this.idleTimer);
        this.player?.kill("SIGKILL");
        this.#spawnPlayer().catch(() => {});
        if (wasPlaying) this.emit("playback_idle", { flushed: true });
    }

    stop() {
        this.stopped = true;
        clearTimeout(this.idleTimer);
        this.mic?.kill("SIGTERM");
        this.player?.kill("SIGKILL");
    }
}
