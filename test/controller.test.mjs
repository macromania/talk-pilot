import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { TalkController } from "../extensions/talk-pilot/lib/controller.mjs";
import { createPiSession } from "../pi/extension.js";
import { fakePi } from "./helpers/pi.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// GPT-Live audio: speech is about -18 dBFS here; while idle GPT-Live sends digital silence.
const speech = (bytes) => Buffer.alloc(bytes, 0x10).toString("base64");
const idle = (bytes) => Buffer.alloc(bytes).toString("base64");

async function until(predicate, timeoutMs = 3000) {
    const deadline = Date.now() + timeoutMs;
    while (!predicate()) {
        if (Date.now() > deadline) throw new Error("condition not met in time");
        await sleep(20);
    }
}

class FakeLive extends EventEmitter {
    static last;
    constructor(options) {
        super();
        this.options = options;
        this.sent = [];
        this.started = false;
        this.closed = false;
        FakeLive.last = this;
    }
    async connect(session) {
        this.session = session;
        this.started = true;
        return { type: "session.started" };
    }
    appendAudio(pcm) {
        this.sent.push({ type: "audio", bytes: pcm.length, silent: pcm.every((byte) => byte === 0) });
    }
    commentary(content, delegationId) {
        this.sent.push({ type: "commentary", content, delegationId });
    }
    thinking(content, delegationId) {
        this.sent.push({ type: "thinking", content, delegationId });
    }
    instructions(content, delegationId) {
        this.sent.push({ type: "instructions", content, delegationId });
    }
    async close() {
        this.closed = true;
        if (FakeLive.closeDelayMs) await sleep(FakeLive.closeDelayMs);
        return { seconds: 60 };
    }
    server(event) {
        this.emit("event", event);
    }
}

class FakeAudio extends EventEmitter {
    static last;
    constructor(options) {
        super();
        this.options = options;
        this.states = [];
        this.echoCancelled = true;
        this.played = 0;
        this.flushes = 0;
        this.stopped = false;
        FakeAudio.last = this;
    }
    async start() {
        return { event: "ready" };
    }
    play() {
        this.played += 1;
    }
    flush() {
        this.flushes += 1;
    }
    setState(state) {
        this.states.push(state);
    }
    stop() {
        this.stopped = true;
    }
}

function fakeSession() {
    const handlers = new Map();
    const session = {
        logs: [],
        sent: [],
        aborted: 0,
        picks: [],
        pick: null,
        ui: {
            async select(message, options) {
                session.picks.push(options);
                return session.pick ? options.find((option) => option.startsWith(session.pick)) : null;
            },
        },
        async log(message) {
            this.logs.push(message);
        },
        on(type, handler) {
            handlers.set(type, handler);
            return () => handlers.delete(type);
        },
        async send(options) {
            this.sent.push(options.prompt);
        },
        async abort() {
            this.aborted += 1;
        },
        fire(type, event) {
            handlers.get(type)?.(event);
        },
    };
    return session;
}

async function startedController({ rexBlock = "block:test", env = {}, timing = {}, start = true, deps = {}, session = fakeSession() } = {}) {
    const dir = mkdtempSync(join(tmpdir(), "talk-pilot-"));
    const configFile = join(dir, "config.json");
    writeFileSync(configFile, JSON.stringify({ endpoint: "https://res.openai.azure.com/", greeting: "" }));
    const typed = [];
    const controller = new TalkController({
        session,
        pluginRoot: dir,
        env: { TALK_PILOT_CONFIG: configFile, ...(rexBlock ? { REX_BLOCK: rexBlock, TERM_PROGRAM: "rex" } : {}), ...env },
        deps: {
            getAzureToken: async () => ({ token: "token" }),
            ensureNativeHelper: async () => "/bin/true",
            NativeAudio: FakeAudio,
            LiveClient: FakeLive,
            typeIntoPane: async (text, options) => typed.push({ text, terminal: options.terminal }),
            findNode: () => null,
            ...deps,
        },
        timing,
    });
    if (!start) return { controller, session, typed, configFile };
    await controller.start();
    assert.equal(controller.state, "running", session.logs?.join("\n"));
    return { controller, session, typed, configFile, live: FakeLive.last, audio: FakeAudio.last };
}

function handOff(live, words, offset) {
    live.server({ type: "session.input_transcript.delta", delta: words, start_ms: offset - 800, end_ms: offset - 100 });
    live.server({ type: "session.delegation.created", offset_ms: offset, delegation: { id: `deleg_${offset}`, target: "client" } });
}

test("a hand-off types the spoken request into the Rex pane", async () => {
    const { controller, live, typed } = await startedController();
    assert.equal(live.session.delegation.type, "client");
    assert.equal(live.session.model, "gpt-live-1.2");
    assert.equal(live.options.url, "wss://res.openai.azure.com/openai/v1/live/sessions");

    handOff(live, "run the unit tests", 2000);
    await until(() => typed.length === 1);
    assert.deepEqual(typed[0], { text: "run the unit tests", terminal: { kind: "rex", pane: "block:test" } });
    await until(() => live.sent.some((e) => e.type === "thinking" && e.delegationId === "deleg_2000"));
    await controller.stop();
});

test("in herdr inside Rex, the request is typed into Copilot's herdr pane", async () => {
    const { controller, live, typed } = await startedController({ env: { TERM_PROGRAM: "herdr", HERDR_ENV: "1", HERDR_PANE_ID: "w1:p2" } });
    handOff(live, "run the unit tests", 2000);
    await until(() => typed.length === 1);
    assert.deepEqual(typed[0].terminal, { kind: "herdr", pane: "w1:p2" });
    await controller.stop();
});

test("without Rex the request is sent through the session", async () => {
    const { controller, live, session, typed } = await startedController({ rexBlock: null });
    handOff(live, "explain this repo", 2000);
    await until(() => session.sent.length === 1);
    assert.equal(session.sent[0], "explain this repo");
    assert.equal(typed.length, 0);
    await controller.stop();
});

test("Pi voice requests use direct follow-ups even in Rex, and shush never cancels agent work", async () => {
    const pi = fakePi();
    const session = createPiSession(pi);
    await pi.fire("session_start");
    const { controller, live, typed } = await startedController({ session });
    try {
        assert.match(live.session.instructions, /voice of Pi,/);
        assert.ok(!live.session.instructions.includes("Copilot"));
        handOff(live, "explain this repo", 2000);
        await until(() => pi.sent.length === 1);
        assert.deepEqual(pi.sent[0], { content: "explain this repo", options: { deliverAs: "followUp" } });
        assert.equal(typed.length, 0);
        handOff(live, "shush", 9000);
        await until(() => controller.state === "idle");
        assert.equal(live.closed, true);
        assert.equal(pi.sent.length, 1);
    } finally {
        if (controller.active) await controller.stop();
    }
});

test("Pi sends directly in cmux and herdr but opens the voice picker in the pane; input.method naming the terminal types instead", async () => {
    const terminals = {
        cmux: { TERM_PROGRAM: "ghostty", CMUX_SURFACE_ID: "surface:1" },
        herdr: { TERM_PROGRAM: "herdr", HERDR_ENV: "1", HERDR_PANE_ID: "w1:p2" },
    };
    for (const [kind, env] of Object.entries(terminals)) {
        for (const method of ["auto", kind]) {
            const pi = fakePi();
            const session = createPiSession(pi);
            await pi.fire("session_start");
            let picker = null;
            const deps = { findNode: () => "/usr/bin/node", openVoicePicker: async (options) => ((picker = options), { cancelled: true }) };
            const { controller, typed, configFile } = await startedController({ rexBlock: null, env, session, deps, start: false });
            writeFileSync(configFile, JSON.stringify({ endpoint: "https://res.openai.azure.com/", greeting: "", input: { method } }));
            await controller.start();
            try {
                handOff(FakeLive.last, "explain this repo", 2000);
                if (method === "auto") {
                    await until(() => pi.sent.length === 1);
                    assert.equal(typed.length, 0, kind);
                } else {
                    await until(() => typed.length === 1);
                    assert.equal(typed[0].terminal.kind, kind);
                    assert.equal(pi.sent.length, 0);
                }
                await controller.chooseVoice();
                assert.equal(picker?.terminal.kind, kind, `${kind} ${method}`);
            } finally {
                await controller.stop();
            }
        }
    }
});

test("Pi streams through the controller's prose filter without duplicate final text", async () => {
    const pi = fakePi();
    const session = createPiSession(pi);
    await pi.fire("session_start");
    const { controller } = await startedController({ session });
    try {
        const content = "I fixed it.\n```js\nconst secret = 1;\n```\nTests pass now.";
        await pi.fire("message_start", { message: { role: "assistant", content: [] } });
        await pi.fire("message_update", {
            message: { role: "assistant", content: [{ type: "text", text: content }] },
            assistantMessageEvent: { type: "text_delta", delta: content },
        });
        await pi.fire("message_end", { message: { role: "assistant", content: [{ type: "text", text: content }] } });
        assert.deepEqual(controller.queue, ["I fixed it.", "Tests pass now."]);
        await pi.fire("message_start", { message: { role: "user", content: [{ type: "text", text: "A new request" }] } });
        assert.deepEqual(controller.queue, []);
    } finally {
        await controller.stop();
    }
});

for (const mode of ["verbatim", "summary", "off"]) {
    test(`Pi text-block boundaries keep fenced code out of Azure commentary (${mode})`, async () => {
        const pi = fakePi();
        const session = createPiSession(pi);
        await pi.fire("session_start");
        const { controller, live } = await startedController({ session });
        try {
            controller.config.readout = { ...controller.config.readout, mode };
            const first = "Here is the change I made.";
            const second = "```js\nconst token = readSecret();\n```\nThe tests pass now.";
            const message = { role: "assistant", content: [
                { type: "text", text: first },
                { type: "thinking", thinking: "Private reasoning" },
                { type: "text", text: second },
            ] };
            const update = (type, contentIndex, delta) => pi.fire("message_update", {
                message, assistantMessageEvent: { type, contentIndex, delta },
            });
            await pi.fire("message_start", { message: { role: "assistant", content: [] } });
            await update("text_delta", 0, first);
            await update("thinking_delta", 1, "Private reasoning");
            await update("text_delta", 2, "```js\n");
            await update("text_delta", 2, "const token = readSecret();\n```\nThe tests pass now.");
            await pi.fire("message_end", { message });
            await until(() => live.sent.some((event) => event.type === "commentary"));
            const spoken = live.sent.filter((event) => event.type === "commentary").map((event) => event.content).join(" ");
            assert.equal(spoken, "Here is the change I made. The tests pass now.");
            assert.ok(!JSON.stringify(live.sent).includes("readSecret"));
            assert.ok(!JSON.stringify(live.sent).includes("Private reasoning"));
        } finally {
            await controller.stop();
        }
    });
}

test("Pi's known rejection states are logged without telling GPT-Live the request was sent", async () => {
    for (const reason of ["compact", "tree", "model"]) {
        const pi = fakePi();
        const session = createPiSession(pi);
        await pi.fire("session_start");
        const { controller, live } = await startedController({ session });
        try {
            if (reason === "model") pi.ctx.model = undefined;
            else {
                pi.ctx.isIdle = () => false;
                await pi.fire(`session_before_${reason}`, { reason: "manual" });
            }
            handOff(live, "run the unit tests", 2000);
            await until(() => pi.notifications.some((note) => /hand-off failed/.test(note.message)));
            assert.deepEqual(pi.sent, []);
            assert.ok(!live.sent.some((event) => event.content?.startsWith("Sent to the coding agent")));
        } finally {
            await controller.stop();
        }
    }
});

test("streamed Copilot text is read through GPT-Live without code, tied to the hand-off", async () => {
    const { controller, live, session } = await startedController();
    handOff(live, "fix the bug", 2000);
    await until(() => live.sent.some((e) => e.type === "thinking"));

    session.fire("assistant.message_delta", { data: { messageId: "m1", deltaContent: "I fixed it.\n```js\nconst x = 1;\n```\nTests pass" } });
    session.fire("assistant.message_delta", { data: { messageId: "m1", deltaContent: " now." } });
    session.fire("assistant.message", { data: { messageId: "m1", content: "ignored when streamed" } });
    await until(() => live.sent.some((e) => e.type === "commentary"));
    const commentary = live.sent.filter((e) => e.type === "commentary");
    assert.equal(commentary[0].content, "I fixed it. Tests pass now.");
    assert.equal(commentary[0].delegationId, "deleg_2000");
    assert.ok(!commentary[0].content.includes("const"));
    await controller.stop();
});

test("talking over the read-out stops it, and 'continue' resumes from there", async () => {
    const { controller, live, session, audio } = await startedController();
    session.fire("assistant.message", { data: { messageId: "m2", content: "First part of the answer." } });
    await until(() => live.sent.filter((e) => e.type === "commentary").length === 1);
    live.server({ type: "session.output_audio.delta", delta: speech(4800) });
    audio.emit("playback_start");
    assert.equal(audio.played, 1);

    session.fire("assistant.message", { data: { messageId: "m3", content: "Second part." } });
    audio.emit("barge_in");
    assert.equal(audio.flushes, 1);
    assert.deepEqual(controller.remainder, ["First part of the answer.", "Second part."]);

    audio.emit("playback_idle");
    handOff(live, "go on", 9000);
    await until(() => live.sent.filter((e) => e.type === "commentary").length === 2);
    const resumed = live.sent.filter((e) => e.type === "commentary")[1];
    assert.equal(resumed.content, "First part of the answer. Second part.");
    assert.equal(resumed.delegationId, "deleg_9000");
    await controller.stop();
});

test("saying stop quiets the voice and leaves Copilot working", async () => {
    const { controller, live, session, typed, audio } = await startedController();
    session.fire("assistant.message", { data: { messageId: "m1", content: "First part of the answer." } });
    await until(() => sent(live, "commentary").length === 1);
    live.server({ type: "session.output_audio.delta", delta: speech(4800) });
    audio.emit("playback_start");
    handOff(live, "Stop.", 3000);
    await until(() => sent(live, "thinking").some((e) => e.delegationId === "deleg_3000"));
    assert.equal(session.aborted, 0);
    assert.equal(typed.length, 0);
    assert.ok(audio.flushes >= 1);
    assert.deepEqual(controller.remainder, ["First part of the answer."]);
    session.fire("assistant.message", { data: { messageId: "m2", content: "Copilot is still going." } });
    assert.deepEqual(controller.remainder, ["First part of the answer.", "Copilot is still going."]);
    await controller.stop();
    assert.equal(session.aborted, 0);
});

test("/shush closes GPT-Live, stops audio and unsubscribes", async () => {
    const { controller, live, audio, session } = await startedController();
    await controller.stop("voice stopped");
    assert.ok(live.closed);
    assert.ok(audio.stopped);
    assert.equal(controller.state, "idle");
    assert.match(session.logs.at(-1), /voice stopped after 1\.0 min/);
    session.fire("assistant.message", { data: { messageId: "late", content: "Late reply." } });
    assert.equal(live.sent.filter((e) => e.type === "commentary").length, 0);
});

test("/talk reports a missing endpoint instead of starting", async () => {
    const dir = mkdtempSync(join(tmpdir(), "talk-pilot-"));
    const configFile = join(dir, "config.json");
    writeFileSync(configFile, "{}");
    const session = fakeSession();
    const controller = new TalkController({ session, pluginRoot: dir, env: { TALK_PILOT_CONFIG: configFile } });
    await controller.start();
    assert.equal(controller.state, "idle");
    assert.match(session.logs.at(-1), /endpoint/);
});

test("/talk during a slow teardown waits for it and starts a clean session", async () => {
    const { controller, live: oldLive, audio: oldAudio } = await startedController();
    FakeLive.closeDelayMs = 200;
    try {
        const stopping = controller.stop("voice stopped");
        const starting = controller.start();
        await Promise.all([stopping, starting]);
    } finally {
        FakeLive.closeDelayMs = 0;
    }
    assert.equal(controller.state, "running");
    assert.ok(oldLive.closed && oldAudio.stopped);
    assert.notEqual(FakeLive.last, oldLive);
    assert.equal(FakeLive.last.closed, false);
    assert.equal(FakeAudio.last.stopped, false);
    await controller.stop();
});

test("callbacks from a stopped session don't touch the next one", async () => {
    const { controller, live: oldLive, audio: oldAudio, session, typed } = await startedController();
    oldLive.server({ type: "session.input_transcript.delta", delta: "delete the branch", start_ms: 1000, end_ms: 1800 });
    oldLive.server({ type: "session.delegation.created", offset_ms: 2000, delegation: { id: "old", target: "client" } });
    await controller.stop();
    await controller.start();
    oldAudio.emit("exit", { code: 1 });
    oldLive.emit("close", {});
    oldLive.server({ type: "session.delegation.created", offset_ms: 3000, delegation: { id: "old2", target: "client" } });
    await sleep(1700);
    assert.equal(controller.state, "running");
    assert.deepEqual(typed, []);
    assert.deepEqual(session.sent, []);
    await controller.stop();
});

test("an audio device change restarts audio and re-reads the interrupted piece", async () => {
    const { controller, live, session, audio: oldAudio } = await startedController();
    session.fire("assistant.message", { data: { messageId: "m1", content: "One." } });
    await until(() => live.sent.filter((e) => e.type === "commentary").length === 1);
    live.server({ type: "session.output_audio.delta", delta: speech(4800) });
    oldAudio.emit("playback_start");
    oldAudio.emit("exit", { code: 5 });
    await until(() => FakeAudio.last !== oldAudio);
    session.fire("assistant.message", { data: { messageId: "m2", content: "Two." } });
    await until(() => live.sent.filter((e) => e.type === "commentary").length === 2);
    assert.equal(live.sent.filter((e) => e.type === "commentary")[1].content, "One. Two.");
    assert.equal(controller.state, "running");
    await controller.stop();
});

test("text that streams in after the user talks over the read-out waits for continue", async () => {
    const { controller, live, session, audio } = await startedController();
    session.fire("assistant.message_delta", { data: { messageId: "m1", deltaContent: "First sentence. " } });
    await until(() => live.sent.filter((e) => e.type === "commentary").length === 1);
    live.server({ type: "session.output_audio.delta", delta: speech(4800) });
    audio.emit("playback_start");
    audio.emit("barge_in");
    audio.emit("playback_idle");
    session.fire("assistant.message_delta", { data: { messageId: "m1", deltaContent: "Second sentence. " } });
    session.fire("assistant.message", { data: { messageId: "m1", content: "" } });
    await sleep(400);
    assert.equal(live.sent.filter((e) => e.type === "commentary").length, 1);
    assert.deepEqual(controller.remainder, ["First sentence.", "Second sentence."]);
    handOff(live, "continue", 9000);
    await until(() => live.sent.filter((e) => e.type === "commentary").length === 2);
    assert.equal(live.sent.filter((e) => e.type === "commentary")[1].content, "First sentence. Second sentence.");
    await controller.stop();
});

test("debug writes hand-offs and read-out to the debug log", async () => {
    const dir = mkdtempSync(join(tmpdir(), "talk-pilot-"));
    const configFile = join(dir, "config.json");
    const debugLog = join(dir, "logs", "debug.log");
    writeFileSync(configFile, JSON.stringify({ endpoint: "https://res.openai.azure.com/", greeting: "", debug: true, debugLog }));
    const session = fakeSession();
    const controller = new TalkController({
        session,
        pluginRoot: dir,
        env: { TALK_PILOT_CONFIG: configFile, REX_BLOCK: "block:test", TERM_PROGRAM: "rex" },
        deps: {
            getAzureToken: async () => ({ token: "token" }),
            ensureNativeHelper: async () => "/bin/true",
            NativeAudio: FakeAudio,
            LiveClient: FakeLive,
            typeIntoPane: async () => {},
        },
    });
    await controller.start();
    handOff(FakeLive.last, "list the files", 2000);
    await until(() => FakeLive.last.sent.some((e) => e.type === "thinking"));
    session.fire("assistant.message", { data: { messageId: "m1", content: "Two files." } });
    await until(() => FakeLive.last.sent.some((e) => e.type === "commentary"));
    await controller.stop();
    const log = readFileSync(debugLog, "utf8");
    assert.match(log, /heard: "list the files"/);
    assert.match(log, /deliver via rex: "list the files"/);
    assert.match(log, /read-out: "Two files\."/);
});

const fast = { spokenIdleMs: 50, retryAfterMs: 300, previewMaxMs: 3000 };
const sent = (live, type) => live.sent.filter((e) => e.type === type);

function speak(live, audio, text) {
    live.server({ type: "session.output_audio.delta", delta: speech(9600) });
    audio.emit("playback_start");
    if (text) live.server({ type: "session.output_transcript.delta", delta: text });
    audio.emit("playback_idle");
}

test("a reply GPT-Live doesn't start reading is asked for again, word for word", async () => {
    const { controller, live, session } = await startedController({ timing: fast });
    session.fire("assistant.message", { data: { messageId: "m1", content: "All tests pass." } });
    await until(() => sent(live, "instructions").length === 1);
    assert.match(sent(live, "instructions")[0].content, /word for word.*"All tests pass\."/);
    await controller.stop();
});

test("only the sentences GPT-Live left out are asked for again", async () => {
    const { controller, live, session, audio } = await startedController({ timing: fast });
    session.fire("assistant.message", {
        data: { messageId: "m1", content: "I'll add the manifest. Your question is answered at the end. First, the format." },
    });
    await until(() => sent(live, "commentary").length === 1);
    speak(live, audio, "I'll add the manifest.");
    await until(() => sent(live, "instructions").length === 1);
    assert.match(sent(live, "instructions")[0].content, /"Your question is answered at the end\. First, the format\."$/);
    await controller.stop();
});

test("a fully spoken reply is not repeated", async () => {
    const { controller, live, session, audio } = await startedController({ timing: fast });
    session.fire("assistant.message", { data: { messageId: "m1", content: "Two files. Both are text." } });
    await until(() => sent(live, "commentary").length === 1);
    speak(live, audio, "Two files. Both are text.");
    await sleep(600);
    assert.equal(sent(live, "instructions").length, 0);
    assert.equal(controller.inFlight, null);
    await controller.stop();
});

/** Sends idle audio the way GPT-Live does: 100 ms every 100 ms, for as long as the session runs. */
function streamIdle(live) {
    const timer = setInterval(() => live.server({ type: "session.output_audio.delta", delta: idle(4800) }), 100);
    return () => clearInterval(timer);
}

test("each reply is read while GPT-Live streams idle audio", async () => {
    const { controller, live, session, audio } = await startedController({ timing: { spokenIdleMs: 300, retryAfterMs: 2000 } });
    const stopIdle = streamIdle(live);
    try {
        session.fire("assistant.message", { data: { messageId: "m1", content: "I'll gather the pipeline changes." } });
        await until(() => sent(live, "commentary").length === 1);
        assert.equal(audio.played, 0, "idle audio before speech is not played");

        speak(live, audio, "I'll gather the pipeline changes.");
        session.fire("assistant.message", { data: { messageId: "m2", content: "Now the pipeline layout." } });
        await until(() => sent(live, "commentary").length === 2);
        assert.equal(sent(live, "commentary")[1].content, "Now the pipeline layout.");
        assert.equal(sent(live, "instructions").length, 0);
    } finally {
        stopIdle();
        await controller.stop();
    }
});

test("a short pause after speech plays, and idle audio after it doesn't", async () => {
    const { controller, live, audio } = await startedController();
    try {
        live.server({ type: "session.output_audio.delta", delta: speech(4800) });
        for (let i = 0; i < 15; i++) live.server({ type: "session.output_audio.delta", delta: idle(4800) });
        assert.equal(audio.played, 1 + 10);
        live.server({ type: "session.output_audio.delta", delta: speech(4800) });
        assert.equal(audio.played, 12);
    } finally {
        await controller.stop();
    }
});

test("an extra hand-off without words doesn't make GPT-Live ask the user to repeat", async () => {
    const { controller, live, typed } = await startedController();
    handOff(live, "add the manifest", 2000);
    await until(() => typed.length === 1);
    live.server({ type: "session.delegation.created", offset_ms: 2600, delegation: { id: "extra", target: "client" } });
    await until(() => live.sent.some((e) => e.delegationId === "extra"));
    const reply = live.sent.find((e) => e.delegationId === "extra");
    assert.equal(reply.type, "thinking");
    assert.match(reply.content, /Don't ask the user to repeat/);
    assert.equal(typed.length, 1);
    await controller.stop();
});

test("saying shush ends the conversation even while Copilot is working", async () => {
    const { controller, live, audio } = await startedController();
    live.server({ type: "session.input_transcript.delta", delta: " Shush", start_ms: 1000, end_ms: 1300 });
    live.server({ type: "session.input_transcript.delta", delta: ".", start_ms: 1300, end_ms: 1400 });
    await until(() => controller.state === "idle");
    assert.ok(audio.stopped && live.closed);
});

test("/talk voice <name> during a conversation saves it and restarts with a sample", async () => {
    const { controller, live: first, configFile, session } = await startedController();
    await controller.chooseVoice("meridian");
    assert.equal(JSON.parse(readFileSync(configFile, "utf8")).voice, "meridian");
    assert.ok(first.closed);
    const next = FakeLive.last;
    assert.notEqual(next, first);
    assert.equal(next.session.audio.output.voice, "meridian");
    assert.match(next.session.input[0].content[0].text, /Hi, I'm Meridian\./);
    assert.equal(controller.state, "running");
    assert.equal(controller.mode, "talk");
    assert.ok(session.logs.some((line) => line.includes("voice set to meridian")));
    await controller.stop();
});

test("/talk voice picks from a list and plays a short sample when not talking", async () => {
    const { controller, session, configFile } = await startedController({ timing: fast, start: false });
    session.pick = "halo";
    const choosing = controller.chooseVoice("");
    await until(() => FakeLive.last?.session?.audio?.output?.voice === "halo");
    const preview = FakeLive.last;
    assert.ok(session.picks[0].some((option) => option.startsWith("halo — English, British")));
    speak(preview, FakeAudio.last, "Hi, I'm Halo.");
    await choosing;
    assert.equal(controller.state, "idle");
    assert.ok(preview.closed);
    assert.equal(JSON.parse(readFileSync(configFile, "utf8")).voice, "halo");
});

test("/talk-voice reports a config file it can't read instead of crashing", async () => {
    const { controller, session, configFile } = await startedController({ start: false });
    writeFileSync(configFile, "{ not json");
    await controller.chooseVoice("");
    assert.match(session.logs.at(-1), /Could not read .*config\.json/);
});

test("an unknown voice is reported and not saved", async () => {
    const { controller, session, configFile } = await startedController({ start: false });
    await controller.chooseVoice("robot");
    assert.match(session.logs.at(-1), /unknown voice "robot"/);
    assert.equal(JSON.parse(readFileSync(configFile, "utf8")).voice, undefined);
});

test("in Rex, /talk voice opens the picker pane, mutes the microphone, and applies the choice", async () => {
    let opened;
    const picker = async (options) => {
        opened = options;
        FakeAudio.last.emit("mic", Buffer.alloc(4800, 7));
        return { voice: "vesper" };
    };
    const { controller, live: first, configFile } = await startedController({ deps: { findNode: () => "/usr/bin/node", openVoicePicker: picker } });
    await controller.chooseVoice("");
    assert.deepEqual(opened.terminal, { kind: "rex", pane: "block:test" });
    assert.match(opened.script, /extensions\/talk-pilot\/voice-picker\.mjs$/);
    assert.deepEqual(first.sent.filter((e) => e.type === "audio").map((e) => e.silent), [true]);
    assert.equal(JSON.parse(readFileSync(configFile, "utf8")).voice, "vesper");
    const next = FakeLive.last;
    assert.notEqual(next, first);
    assert.equal(next.session.audio.output.voice, "vesper");
    assert.equal(next.session.input, undefined);
    FakeAudio.last.emit("mic", Buffer.alloc(4800, 7));
    assert.equal(next.sent.filter((e) => e.type === "audio").at(-1).silent, false);
    await controller.stop();
});

test("cancelling the picker pane keeps the voice", async () => {
    const { controller, configFile, session } = await startedController({
        start: false,
        deps: { findNode: () => "/usr/bin/node", openVoicePicker: async () => ({ cancelled: true }) },
    });
    await controller.chooseVoice("");
    assert.match(session.logs.at(-1), /voice unchanged/);
    assert.equal(JSON.parse(readFileSync(configFile, "utf8")).voice, undefined);
    assert.equal(controller.state, "idle");
});

const menu = (audio, action) => audio.emit("menu", { event: "menu", action });
const loudMic = (audio) => audio.emit("mic", Buffer.alloc(4800, 7));
const micSent = (live) => sent(live, "audio").map((e) => e.silent);

test("the menu bar item shows during a conversation and not for a voice sample", async () => {
    const { controller, audio, session } = await startedController({ timing: fast });
    assert.equal(audio.options.statusItem, true);
    assert.deepEqual(audio.states.at(-1), { muted: false, speaking: false, reading: false, canResume: false, voice: "marin" });
    await controller.stop();

    session.pick = "halo";
    const choosing = controller.chooseVoice("");
    await until(() => FakeLive.last?.session?.audio?.output?.voice === "halo");
    assert.equal(FakeAudio.last.options.statusItem, false);
    speak(FakeLive.last, FakeAudio.last, "Hi, I'm Halo.");
    await choosing;
    assert.deepEqual(FakeAudio.last.states, []);
});

test("muting from the menu bar sends silence and talking doesn't stop the read-out", async () => {
    const { controller, live, audio, session } = await startedController();
    menu(audio, "mute");
    assert.equal(audio.states.at(-1).muted, true);
    loudMic(audio);
    session.fire("assistant.message", { data: { messageId: "m1", content: "First part of the answer." } });
    await until(() => sent(live, "commentary").length === 1);
    live.server({ type: "session.output_audio.delta", delta: speech(4800) });
    audio.emit("playback_start");
    audio.emit("speech_start");
    audio.emit("barge_in");
    assert.equal(audio.flushes, 0);
    assert.equal(controller.userSpeaking, false);
    assert.deepEqual(controller.remainder, []);

    menu(audio, "unmute");
    assert.equal(audio.states.at(-1).muted, false);
    loudMic(audio);
    assert.deepEqual(micSent(live), [true, false]);
    await controller.stop();
});

test("Stop speaking drops GPT-Live's audio, and Continue reading reads the rest", async () => {
    const { controller, live, audio, session } = await startedController({ timing: fast });
    session.fire("assistant.message", { data: { messageId: "m1", content: "First part of the answer." } });
    await until(() => sent(live, "commentary").length === 1);
    live.server({ type: "session.output_audio.delta", delta: speech(4800) });
    audio.emit("playback_start");
    session.fire("assistant.message", { data: { messageId: "m2", content: "Second part." } });
    assert.equal(audio.states.at(-1).speaking, true);

    menu(audio, "stop-speaking");
    assert.equal(audio.flushes, 1);
    assert.match(sent(live, "instructions")[0].content, /Stop speaking now/);
    assert.deepEqual(controller.remainder, ["First part of the answer.", "Second part."]);
    assert.deepEqual(audio.states.at(-1), { muted: false, speaking: false, reading: false, canResume: true, voice: "marin" });
    audio.emit("playback_idle");
    // Past the short mute after any interruption, GPT-Live finishing the stopped piece stays silent.
    await sleep(400);
    live.server({ type: "session.output_audio.delta", delta: speech(4800) });
    assert.equal(audio.played, 1);

    // Continue doesn't bring that back; the rest is read once GPT-Live is quiet.
    menu(audio, "continue");
    live.server({ type: "session.output_audio.delta", delta: speech(4800) });
    assert.equal(audio.played, 1);
    assert.equal(sent(live, "commentary").length, 1);
    await until(() => sent(live, "commentary").length === 2);
    assert.equal(sent(live, "commentary")[1].content, "First part of the answer. Second part.");
    live.server({ type: "session.output_audio.delta", delta: speech(4800) });
    assert.equal(audio.played, 2);
    await controller.stop();
});

test("a muted microphone stays muted through a voice change, and a new /talk starts unmuted", async () => {
    const { controller, audio, session } = await startedController();
    menu(audio, "mute");
    await controller.chooseVoice("meridian");
    const restarted = FakeAudio.last;
    assert.notEqual(restarted, audio);
    assert.equal(restarted.states.at(-1).muted, true);
    loudMic(restarted);
    assert.deepEqual(micSent(FakeLive.last), [true]);

    menu(restarted, "end");
    await until(() => controller.state === "idle");
    assert.ok(restarted.stopped);
    assert.equal(session.aborted, 0);
    await controller.start();
    loudMic(FakeAudio.last);
    assert.deepEqual(micSent(FakeLive.last), [false]);
    await controller.stop();
});

test("a stopped piece that GPT-Live starts late stays silent", async () => {
    const { controller, live, audio, session } = await startedController({ timing: fast });
    session.fire("assistant.message", { data: { messageId: "m1", content: "A reply GPT-Live hasn't started." } });
    await until(() => sent(live, "commentary").length === 1);
    menu(audio, "stop-speaking");
    await sleep(400);
    live.server({ type: "session.output_audio.delta", delta: speech(4800) });
    assert.equal(audio.played, 0);
    await controller.stop();
});

test("after Stop speaking, Copilot's next reply waits for continue", async () => {
    const { controller, live, audio, session } = await startedController({ timing: fast });
    live.server({ type: "session.output_audio.delta", delta: speech(4800) });
    audio.emit("playback_start");
    menu(audio, "stop-speaking");
    audio.emit("playback_idle");
    session.fire("assistant.message", { data: { messageId: "m1", content: "Copilot finished." } });
    await sleep(300);
    assert.equal(sent(live, "commentary").length, 0);
    assert.deepEqual(controller.remainder, ["Copilot finished."]);
    menu(audio, "continue");
    await until(() => sent(live, "commentary").length === 1, 4000);
    assert.equal(sent(live, "commentary")[0].content, "Copilot finished.");
    await controller.stop();
});
