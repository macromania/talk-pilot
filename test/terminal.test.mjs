import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { detectTerminal, openVoicePicker, typeIntoPane } from "../extensions/talk-pilot/lib/terminal.mjs";

/**
 * A stand-in for a terminal's CLI. It records every call, replies by matching the arguments, and
 * with `writeResult` it plays the voice picker by writing a choice to the picker's --result file.
 */
function fakeCli({ replies = {}, writeResult = false, readStdin = [] } = {}) {
    const dir = mkdtempSync(join(tmpdir(), "talk-pilot-cli-"));
    const log = join(dir, "calls.jsonl");
    const path = join(dir, "cli");
    writeFileSync(
        path,
        `#!${process.execPath}
const fs = require("fs");
const args = process.argv.slice(2);
const stdin = ${JSON.stringify(readStdin)}.includes(args[0]) ? fs.readFileSync(0, "utf8") : "";
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, stdin }) + "\\n");
const joined = args.join(" ");
const result = joined.match(/--result'?\\s+'?([^'\\s]+)/);
if (${writeResult} && result) fs.writeFileSync(result[1], JSON.stringify({ voice: "vesper" }));
for (const [match, reply] of Object.entries(${JSON.stringify(replies)})) {
    if (joined.includes(match)) {
        process.stdout.write(reply.stdout ?? "");
        process.exit(reply.code ?? 0);
    }
}
`,
    );
    chmodSync(path, 0o755);
    const calls = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : []);
    return { path, calls };
}

async function until(predicate, timeoutMs = 3000) {
    const deadline = Date.now() + timeoutMs;
    while (!predicate()) {
        if (Date.now() > deadline) throw new Error("condition not met in time");
        await new Promise((resolve) => setTimeout(resolve, 20));
    }
}

const picker = { script: "/plugin/voice-picker.mjs", node: "/usr/bin/node", env: { TALK_PILOT_CONFIG: "/cfg/config.json" } };

test("the terminal that set TERM_PROGRAM owns the pane, not variables inherited from another", () => {
    // herdr inside Rex, and cmux opened from Rex, both carry Rex's REX_BLOCK.
    const leaked = { HERDR_ENV: "1", HERDR_PANE_ID: "w1:p2", REX_BLOCK: "block:1", CMUX_SURFACE_ID: "S", CMUX_WORKSPACE_ID: "W" };
    assert.deepEqual(detectTerminal({ ...leaked, TERM_PROGRAM: "herdr" }), { kind: "herdr", pane: "w1:p2" });
    assert.deepEqual(detectTerminal({ ...leaked, TERM_PROGRAM: "rex" }), { kind: "rex", pane: "block:1" });
    const cmux = { ...leaked, TERM_PROGRAM: "ghostty", GHOSTTY_RESOURCES_DIR: "/Applications/cmux.app/Contents/Resources/ghostty" };
    assert.deepEqual(detectTerminal(cmux), { kind: "cmux", pane: "S", workspace: "W" });
    assert.equal(detectTerminal({ ...cmux, GHOSTTY_RESOURCES_DIR: "/Applications/Ghostty.app/Contents/Resources/ghostty" }), null);
    assert.equal(detectTerminal({ ...leaked, TERM_PROGRAM: "Apple_Terminal" }), null);
    assert.equal(detectTerminal({ ...leaked, TERM_PROGRAM: "tmux" }), null);
    // input.method picks a terminal outright, or turns typing off.
    assert.deepEqual(detectTerminal({ ...leaked, TERM_PROGRAM: "tmux" }, "rex"), { kind: "rex", pane: "block:1" });
    assert.equal(detectTerminal({ ...leaked, TERM_PROGRAM: "rex" }, "sdk"), null);
    assert.equal(detectTerminal({ REX_BLOCK: "block:1" }, "herdr"), null);
});

test("each terminal types the words and submits them, into open prompts too", async () => {
    const rex = fakeCli({ readStdin: ["send"] });
    await typeIntoPane("run the tests", { terminal: { kind: "rex", pane: "block:1" }, commands: { rex: rex.path } });
    assert.deepEqual(rex.calls(), [
        { args: ["send", "-b", "block:1"], stdin: "run the tests" },
        { args: ["send-key", "-b", "block:1", "enter"], stdin: "" },
    ]);

    const cmux = fakeCli();
    await typeIntoPane("-v isn't a flag", { terminal: { kind: "cmux", pane: "S", workspace: "W" }, commands: { cmux: cmux.path } });
    assert.deepEqual(cmux.calls()[0].args, ["paste", "--surface", "S", "--workspace", "W", "--force", "--submit", "--", "-v isn't a flag"]);

    const herdr = fakeCli();
    await typeIntoPane("-v isn't a flag", { terminal: { kind: "herdr", pane: "w1:p2" }, commands: { herdr: herdr.path } });
    assert.deepEqual(herdr.calls()[0].args, ["pane", "run", "w1:p2", "-v isn't a flag"]);
});

test("in herdr, the picker runs in a split below Copilot that is closed afterwards", async () => {
    const herdr = fakeCli({ writeResult: true, replies: { "pane split": { stdout: JSON.stringify({ result: { pane: { pane_id: "w1:p3" } } }) } } });
    const result = await openVoicePicker({ ...picker, terminal: { kind: "herdr", pane: "w1:p2" }, commands: { herdr: herdr.path } });
    assert.deepEqual(result, { voice: "vesper" });
    await until(() => herdr.calls().some((call) => call.args.join(" ") === "pane close w1:p3"));
    const [split, run] = herdr.calls();
    assert.deepEqual(split.args, ["pane", "split", "--pane", "w1:p2", "--direction", "down", "--ratio", "0.5", "--env", "TALK_PILOT_CONFIG=/cfg/config.json", "--focus"]);
    assert.deepEqual(run.args.slice(0, 3), ["pane", "run", "w1:p3"]);
    assert.match(run.args[3], /^exec '\/usr\/bin\/node' '\/plugin\/voice-picker\.mjs' '--result' '.+\.json'$/);
});

test("in cmux, the picker runs in a split below Copilot, then the split closes and Copilot gets focus", async () => {
    const surface = "1F2E3D4C-0000-4000-8000-00000000ABCD";
    const cmux = fakeCli({ writeResult: true, replies: { "new-split": { stdout: `OK ${surface}\n` }, tree: { stdout: `surface ${surface}\n` } } });
    const result = await openVoicePicker({ ...picker, terminal: { kind: "cmux", pane: "S", workspace: "W" }, commands: { cmux: cmux.path } });
    assert.deepEqual(result, { voice: "vesper" });
    await until(() => cmux.calls().some((call) => call.args[0] === "focus-panel"));
    const calls = cmux.calls().map((call) => call.args);
    assert.deepEqual(calls[0].slice(0, 10), ["--id-format", "uuids", "new-split", "down", "--surface", "S", "--workspace", "W", "--focus", "true"]);
    assert.match(calls[0][11], /^exec env TALK_PILOT_CONFIG='\/cfg\/config\.json' '\/usr\/bin\/node' '\/plugin\/voice-picker\.mjs' '--result' '.+\.json'$/);
    assert.ok(calls.some((args) => args.join(" ") === `close-surface --surface ${surface} --force --workspace W`));
    assert.deepEqual(calls.at(-1), ["focus-panel", "--panel", "S", "--workspace", "W"]);
});

test("a picker pane closed without a choice resolves with null", async () => {
    const herdr = fakeCli({ replies: { "pane split": { stdout: JSON.stringify({ result: { pane: { pane_id: "w1:p3" } } }) }, "pane get": { code: 1 } } });
    const result = await openVoicePicker({ ...picker, terminal: { kind: "herdr", pane: "w1:p2" }, commands: { herdr: herdr.path }, checkEveryMs: 50 });
    assert.equal(result, null);
});

test("in herdr, a split whose picker fails to start is closed", async () => {
    const herdr = fakeCli({ replies: { "pane split": { stdout: JSON.stringify({ result: { pane: { pane_id: "w1:p3" } } }) }, "pane run": { code: 1 } } });
    await assert.rejects(openVoicePicker({ ...picker, terminal: { kind: "herdr", pane: "w1:p2" }, commands: { herdr: herdr.path } }));
    assert.ok(herdr.calls().some((call) => call.args.join(" ") === "pane close w1:p3"));
});
