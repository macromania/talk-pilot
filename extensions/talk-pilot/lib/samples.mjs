import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { SPEECH_DB, levelDb } from "./audio.mjs";
import { liveSessionsUrl } from "./config.mjs";
import { sessionConfig } from "./controller.mjs";
import { LiveClient } from "./live-client.mjs";
import { voiceSample } from "./voices.mjs";

const SILENCE = Buffer.alloc(4800);
const MIN_SAMPLE_BYTES = 24_000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Where a voice's sample is cached. The key changes with the resource, deployment and sample text. */
export function sampleCachePath(voice, config, cacheRoot = join(homedir(), "Library", "Caches", "talk-pilot")) {
    const key = createHash("sha256")
        .update(`${config.endpoint}|${config.deployment}|${voiceSample(voice)}`)
        .digest("hex")
        .slice(0, 12);
    return join(cacheRoot, "samples", `${voice}-${key}.pcm`);
}

export function readCachedSample(path) {
    return existsSync(path) ? readFileSync(path) : null;
}

/**
 * Has GPT-Live say a voice's sample. Each audio chunk goes to onAudio as it arrives, so it can
 * play while it renders. A complete sample is cached at `path`; an aborted one is not.
 */
export async function renderSample({
    voice,
    config,
    token,
    path,
    onAudio = () => {},
    signal,
    LiveClientImpl = LiveClient,
    maxMs = 15_000,
    quietMs = 1200,
}) {
    const live = new LiveClientImpl({ url: liveSessionsUrl(config.endpoint), token });
    const chunks = [];
    let lastSpeechAt = 0;
    live.on("event", (event) => {
        if (event.type !== "session.output_audio.delta") return;
        const pcm = Buffer.from(event.delta, "base64");
        chunks.push(pcm);
        // GPT-Live keeps sending near-silent audio after it finishes, so only speech counts.
        if (levelDb(pcm) >= SPEECH_DB) lastSpeechAt = Date.now();
        onAudio(pcm);
    });
    await live.connect(sessionConfig({ ...config, voice, greeting: voiceSample(voice) }));
    const started = Date.now();
    try {
        // GPT-Live's timeline only moves while input audio arrives, so keep sending silence.
        while (!signal?.aborted && Date.now() - started < maxMs) {
            live.appendAudio(SILENCE);
            if (lastSpeechAt && Date.now() - lastSpeechAt > quietMs) break;
            await sleep(100);
        }
    } finally {
        await live.close(2000).catch(() => {});
    }
    const pcm = Buffer.concat(chunks);
    if (!signal?.aborted && path && pcm.length >= MIN_SAMPLE_BYTES) {
        mkdirSync(dirname(path), { recursive: true });
        const temp = `${path}.${process.pid}.tmp`;
        writeFileSync(temp, pcm);
        renameSync(temp, path);
    }
    return pcm;
}
