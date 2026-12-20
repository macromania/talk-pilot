#!/usr/bin/env node
// Live check against your GPT-Live deployment, without a microphone: speaks a request with
// macOS `say`, checks that GPT-Live transcribes it and hands it over, then sends a reply as
// commentary and checks that GPT-Live speaks it. Uses the same session settings as /talk.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getAzureToken } from "../extensions/talk-pilot/lib/azure-token.mjs";
import { liveSessionsUrl, loadConfig } from "../extensions/talk-pilot/lib/config.mjs";
import { sessionConfig } from "../extensions/talk-pilot/lib/controller.mjs";
import { LiveClient } from "../extensions/talk-pilot/lib/live-client.mjs";
import { TranscriptTracker } from "../extensions/talk-pilot/lib/turns.mjs";

const REQUEST = process.argv[2] ?? "Please list the files in this folder.";
const REPLY = "There are three files here: the readme, the package file, and the license.";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function speechPcm(text) {
    const dir = mkdtempSync(join(tmpdir(), "talk-pilot-smoke-"));
    try {
        const aiff = join(dir, "request.aiff");
        const pcm = join(dir, "request.pcm");
        execFileSync("say", ["-o", aiff, text]);
        execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-i", aiff, "-ac", "1", "-ar", "24000", "-f", "s16le", pcm]);
        return readFileSync(pcm);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

async function streamRealtime(live, pcm, chunkMs = 100) {
    const chunk = 24000 * 2 * (chunkMs / 1000);
    for (let offset = 0; offset < pcm.length; offset += chunk) {
        live.appendAudio(pcm.subarray(offset, offset + chunk));
        await sleep(chunkMs);
    }
}

const { config, problems, path } = loadConfig();
if (problems.length) {
    console.error(`Config ${path}: ${problems.join(" ")}`);
    process.exit(2);
}

const result = { request: REQUEST, userTranscript: "", delegation: null, assistantTranscript: "", audioSeconds: 0, errors: [] };
const { token } = await getAzureToken({ azCommand: config.azCommand });
const live = new LiveClient({ url: liveSessionsUrl(config.endpoint), token });
const tracker = new TranscriptTracker();
let afterReply = false;
let replyAudioBytes = 0;
live.on("event", (event) => {
    if (event.type === "session.input_transcript.delta") {
        result.userTranscript += event.delta;
        tracker.addUser(event);
    }
    else if (event.type === "session.output_transcript.delta") result.assistantTranscript += event.delta;
    else if (event.type === "session.output_audio.delta") {
        const bytes = Buffer.from(event.delta, "base64").length;
        result.audioSeconds += bytes / 48000;
        if (afterReply) replyAudioBytes += bytes;
    } else if (event.type === "session.delegation.created") result.delegation ??= event;
    else if (event.type === "error") result.errors.push(event.error);
});

const started = await live.connect(sessionConfig(config));
result.sessionId = started.session?.id;
const silence = Buffer.alloc(24000 * 2 * 0.1);
await streamRealtime(live, Buffer.concat(Array(20).fill(silence)));
await streamRealtime(live, speechPcm(REQUEST));
for (let i = 0; i < 80 && !result.delegation; i++) await streamRealtime(live, silence);

if (result.delegation) {
    while (tracker.quietFor() < 600) await streamRealtime(live, silence);
    result.extractedRequest = tracker.takeRequest(result.delegation.offset_ms);
    afterReply = true;
    live.commentary(REPLY, result.delegation.delegation.id);
    for (let i = 0; i < 100 && replyAudioBytes < 48000 * 2; i++) await streamRealtime(live, silence);
    for (let i = 0; i < 30; i++) await streamRealtime(live, silence);
}
result.replyAudioSeconds = +(replyAudioBytes / 48000).toFixed(1);
result.audioSeconds = +result.audioSeconds.toFixed(1);
result.usage = await live.close();

console.log(JSON.stringify(result, null, 2));
const words = (text) => String(text ?? "").toLowerCase().replace(/[^a-z ]/g, "").trim();
const ok =
    words(result.extractedRequest) === words(REQUEST) && result.replyAudioSeconds > 1 && result.errors.length === 0;
console.log(ok ? "SMOKE PASSED" : "SMOKE FAILED");
process.exit(ok ? 0 : 1);
