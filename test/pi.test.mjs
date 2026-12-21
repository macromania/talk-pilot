import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import talkPilot, { createPiSession } from "../pi/extension.js";
import { TalkController } from "../extensions/talk-pilot/lib/controller.mjs";
import { fakePi } from "./helpers/pi.mjs";

const assistant = (text) => ({ role: "assistant", content: [{ type: "text", text }] });

test("the Pi package loads only the Pi entry point, not the Copilot extension", () => {
    const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    assert.deepEqual(manifest.pi.extensions, ["./pi/extension.js"]);
});

test("Pi streams only assistant text, with a unique ID per message and no thinking or tool output", async () => {
    const pi = fakePi();
    const session = createPiSession(pi);
    const deltas = [];
    const messages = [];
    session.on("assistant.message_delta", (event) => deltas.push(event.data));
    session.on("assistant.message", (event) => messages.push(event.data));
    await pi.fire("message_start", { message: assistant("") });
    await pi.fire("message_update", { message: assistant("Hello."), assistantMessageEvent: { type: "text_delta", delta: "Hello." } });
    await pi.fire("message_update", { message: assistant("Hello."), assistantMessageEvent: { type: "thinking_delta", delta: "Private reasoning" } });
    await pi.fire("message_update", { message: assistant("Hello."), assistantMessageEvent: { type: "toolcall_delta", delta: "tool arguments" } });
    await pi.fire("message_end", { message: { role: "assistant", content: [
        { type: "thinking", thinking: "Private reasoning" },
        { type: "text", text: "Hello." },
        { type: "toolCall", name: "bash" },
    ] } });
    await pi.fire("message_end", { message: { role: "toolResult", content: [{ type: "text", text: "Tool output" }] } });
    await pi.fire("message_start", { message: assistant("") });
    await pi.fire("message_end", { message: assistant("Next reply.") });
    assert.equal(deltas.length, 1);
    assert.equal(deltas[0].deltaContent, "Hello.");
    assert.equal(messages.length, 2);
    assert.equal(messages[0].content, "Hello.");
    assert.equal(messages[0].messageId, deltas[0].messageId);
    assert.notEqual(messages[0].messageId, messages[1].messageId);
});

test("Pi events can be unsubscribed and direct requests use non-cancelling follow-up delivery", async () => {
    const pi = fakePi();
    const session = createPiSession(pi);
    const users = [];
    const tools = [];
    const unsubscribe = session.on("user.message", (event) => users.push(event.data.content));
    session.on("tool.execution_start", (event) => tools.push(event.data.toolName));
    await pi.fire("message_start", { message: { role: "user", content: [{ type: "text", text: "Run tests" }, { type: "image" }] } });
    unsubscribe();
    await pi.fire("message_start", { message: { role: "user", content: "Not subscribed" } });
    await pi.fire("tool_execution_start", { toolName: "bash" });
    await session.send({ prompt: "/not-a-command" });
    assert.deepEqual(users, ["Run tests"]);
    assert.deepEqual(tools, ["bash"]);
    assert.deepEqual(pi.sent, [{ content: "/not-a-command", options: { deliverAs: "followUp" } }]);
    assert.equal(session.inputMethod, "sdk");
});

test("Pi notifications and voice selection use the current context", async () => {
    const pi = fakePi();
    const session = createPiSession(pi);
    await pi.fire("session_start");
    await session.log("Listening", { level: "warning" });
    assert.deepEqual(pi.notifications, [{ message: "Listening", level: "warning" }]);
    assert.equal(await session.ui.select("Voice", ["marin", "cedar"]), "marin");
    assert.deepEqual(pi.selections, [{ title: "Voice", options: ["marin", "cedar"] }]);
    session.bindContext({ hasUI: false });
    await assert.rejects(session.ui.select("Voice", []), /needs a UI/);
});

test("Pi commands share the controller and shutdown awaits cleanup without exiting Pi", async (t) => {
    const calls = [];
    t.mock.method(TalkController.prototype, "start", async function () {
        this.state = "running";
        calls.push("start");
    });
    t.mock.method(TalkController.prototype, "chooseVoice", async (name) => calls.push(["voice", name]));
    t.mock.method(TalkController.prototype, "stop", async function (reason) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        this.state = "idle";
        calls.push(["stop", reason]);
    });
    const pi = fakePi();
    talkPilot(pi);
    assert.deepEqual([...pi.commands.keys()], ["talk", "talk-voice", "shush"]);
    const run = (name, args = "") => pi.commands.get(name).handler(args, pi.ctx);
    await run("talk", "voice cedar");
    await run("talk-voice", "marin");
    await run("talk", "invalid");
    assert.match(pi.notifications[0].message, /unknown option/);
    await run("talk");
    await run("shush");
    await run("talk");
    await pi.fire("session_shutdown", { reason: "reload" });
    await pi.fire("session_shutdown", { reason: "quit" });
    assert.deepEqual(calls, [["voice", "cedar"], ["voice", "marin"], "start", ["stop", "voice stopped"], "start", ["stop", "voice stopped"]]);
});
