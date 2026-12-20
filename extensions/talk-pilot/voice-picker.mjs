// Voice picker for talk-pilot. Runs in its own terminal pane: moving the selection plays that
// voice's sample right away, Enter keeps the voice, Esc cancels. The choice is written as JSON
// to the --result file for the extension to apply.
import { writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { NativeAudio } from "./lib/audio.mjs";
import { getAzureToken } from "./lib/azure-token.mjs";
import { loadConfig } from "./lib/config.mjs";
import { ensureNativeHelper } from "./lib/native-build.mjs";
import { readCachedSample, renderSample, sampleCachePath } from "./lib/samples.mjs";
import { VOICES, voiceLabel } from "./lib/voices.mjs";

const PLAY_DELAY_MS = 250;
const here = dirname(fileURLToPath(import.meta.url));
const pluginRoot = resolve(here, "..", "..");
const resultPath = process.argv[process.argv.indexOf("--result") + 1];

const out = process.stdout;
const { config, problems } = loadConfig();
const current = config.voice;
let index = Math.max(0, VOICES.findIndex((voice) => voice.id === current));
let status = "Getting ready…";
let playing = null;
let playTimer = null;
let audio = null;
let token = null;
let finished = false;
const jobs = new Map();

function write(result) {
    if (resultPath) writeFileSync(resultPath, JSON.stringify(result));
}

function render() {
    if (finished) return;
    const rows = out.rows || 24;
    const cols = out.columns || 80;
    const listHeight = Math.max(3, rows - 5);
    const top = Math.min(Math.max(0, index - Math.floor(listHeight / 2)), Math.max(0, VOICES.length - listHeight));
    const fit = (text) => (text.length > cols - 1 ? `${text.slice(0, cols - 2)}…` : text);
    const lines = ["\x1b[1mPick a voice for talk-pilot\x1b[0m", ""];
    for (let i = top; i < Math.min(VOICES.length, top + listHeight); i++) {
        const voice = VOICES[i];
        const mark = voice.id === current ? "✓" : " ";
        const text = fit(`${i === index ? "❯" : " "} ${mark} ${voiceLabel(voice)}`);
        lines.push(i === index ? `\x1b[1;36m${text}\x1b[0m` : text);
    }
    while (lines.length < rows - 2) lines.push("");
    lines.push(fit(status ? `\x1b[2m${status}\x1b[0m` : ""));
    lines.push(fit("\x1b[2m↑/↓ listen · enter choose · esc cancel\x1b[0m"));
    out.write(`\x1b[H\x1b[2J${lines.join("\r\n")}`);
}

function setStatus(text) {
    status = text;
    render();
}

/** Renders a sample once; a second request for the same voice joins the first. */
function job(voice) {
    if (jobs.has(voice)) return jobs.get(voice);
    const entry = { chunks: [], controller: new AbortController(), done: false, promise: null };
    entry.promise = renderSample({
        voice,
        config,
        token,
        path: sampleCachePath(voice, config),
        signal: entry.controller.signal,
        onAudio: (pcm) => {
            entry.chunks.push(pcm);
            if (playing === voice) audio?.play(pcm);
        },
    })
        .catch((error) => {
            if (playing === voice) setStatus(`Couldn't get a sample of ${voice}: ${error.message}`);
        })
        .finally(() => {
            entry.done = true;
            jobs.delete(voice);
            if (playing === voice && status.startsWith("Getting")) setStatus(`Playing ${voice}.`);
            prefetch();
        });
    jobs.set(voice, entry);
    return entry;
}

function play(voice) {
    playing = voice;
    audio?.flush();
    const cached = readCachedSample(sampleCachePath(voice, config));
    if (cached) {
        audio?.play(cached);
        setStatus(`Playing ${voice}.`);
        prefetch();
        return;
    }
    setStatus(`Getting a sample of ${voice}…`);
    const running = jobs.get(voice);
    if (running) for (const pcm of running.chunks) audio?.play(pcm);
    else job(voice);
}

// Prepares the neighbours of the selection one at a time, so moving on usually plays at once.
function prefetch() {
    if (finished || !token || [...jobs.values()].some((entry) => !entry.done)) return;
    for (const offset of [1, -1, 2]) {
        const voice = VOICES[index + offset]?.id;
        if (voice && !readCachedSample(sampleCachePath(voice, config))) {
            job(voice);
            return;
        }
    }
}

function move(step) {
    const next = Math.min(VOICES.length - 1, Math.max(0, index + step));
    if (next === index) return;
    index = next;
    playing = null;
    audio?.flush();
    status = "";
    render();
    clearTimeout(playTimer);
    playTimer = setTimeout(() => play(VOICES[index].id), PLAY_DELAY_MS);
}

async function finish(result) {
    if (finished) return;
    finished = true;
    clearTimeout(playTimer);
    write(result);
    for (const entry of jobs.values()) entry.controller.abort();
    audio?.stop();
    out.write("\x1b[?25h\x1b[?1049l");
    await Promise.race([Promise.allSettled([...jobs.values()].map((entry) => entry.promise)), new Promise((r) => setTimeout(r, 2500))]);
    process.exit(0);
}

process.stdin.setRawMode?.(true);
process.stdin.resume();
process.stdin.on("data", (data) => {
    const key = data.toString();
    if (key === "\x1b[A" || key === "k") move(-1);
    else if (key === "\x1b[B" || key === "j") move(1);
    else if (key === "\x1b[5~") move(-10);
    else if (key === "\x1b[6~") move(10);
    else if (key === "\r" || key === "\n") finish({ voice: VOICES[index].id });
    else if (key === "\x1b" || key === "q" || key === "\x03") finish({ cancelled: true });
});
out.on("resize", render);
out.write("\x1b[?1049h\x1b[?25l");
render();

if (problems.length) {
    setStatus(`Fix ${problems.join(" ")} Press esc.`);
} else {
    try {
        const binary = await ensureNativeHelper({
            source: join(pluginRoot, "native", "TalkPilotAudio.swift"),
            onBuild: () => setStatus("Building the audio helper (first run only)…"),
        });
        audio = new NativeAudio({ binary, microphone: false });
        await audio.start();
        ({ token } = await getAzureToken({ azCommand: config.azCommand }));
        play(VOICES[index].id);
    } catch (error) {
        setStatus(`${error.message} Press esc.`);
    }
}
