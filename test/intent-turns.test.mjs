import assert from "node:assert/strict";
import { test } from "node:test";
import { isContinueIntent, isShushIntent, isStopIntent, toComposerLine } from "../extensions/talk-pilot/lib/intent.mjs";
import { TranscriptTracker } from "../extensions/talk-pilot/lib/turns.mjs";

test("stop intent matches short cancel phrases only", () => {
    for (const said of ["Stop.", "cancel that", "Okay, stop it now", "never mind", "Abort!"]) {
        assert.ok(isStopIntent(said), said);
    }
    for (const said of ["stop the dev server", "cancel the build and run it again", "why did it stop?"]) {
        assert.ok(!isStopIntent(said), said);
    }
});

test("continue intent matches resume phrases", () => {
    assert.ok(isContinueIntent("Go on."));
    assert.ok(isContinueIntent("please continue reading"));
    assert.ok(!isContinueIntent("continue with the migration plan"));
});

test("toComposerLine makes one safe line", () => {
    assert.equal(toComposerLine("/clear everything\nnow"), "clear everything now");
    assert.equal(toComposerLine("!rm -rf"), "rm -rf");
});

test("toComposerLine removes control characters that would act as keys in the terminal", () => {
    assert.equal(toComposerLine("run\u001b[2J the\u0003 tests\tnow\u009b"), "run [2J the tests now");
});

test("takeRequest returns the words since the previous hand-off and keeps later ones", () => {
    const tracker = new TranscriptTracker({ graceMs: 500 });
    tracker.addUser({ delta: "Run the", start_ms: 1000, end_ms: 1300 });
    tracker.addUser({ delta: " unit tests", start_ms: 1300, end_ms: 1800 });
    tracker.addUser({ delta: "And then", start_ms: 9000, end_ms: 9300 });
    assert.equal(tracker.takeRequest(2000), "Run the unit tests");
    tracker.addUser({ delta: " commit", start_ms: 9300, end_ms: 9600 });
    assert.equal(tracker.takeRequest(10_000), "And then commit");
    assert.equal(tracker.takeRequest(12_000), "");
});

test("takeRequest ignores speech older than the window", () => {
    const tracker = new TranscriptTracker({ windowMs: 5000 });
    tracker.addUser({ delta: "old chatter", start_ms: 0, end_ms: 500 });
    tracker.addUser({ delta: "list the files", start_ms: 9000, end_ms: 9500 });
    assert.equal(tracker.takeRequest(10_000), "list the files");
});

test("shush intent ends the conversation only for whole shush phrases", () => {
    for (const said of ["Shush.", "shh", "stop listening", "Okay, end the call", "hang up now"]) assert.ok(isShushIntent(said), said);
    for (const said of ["stop", "shush the logs", "stop listening to the port"]) assert.ok(!isShushIntent(said), said);
});

test("sound annotations are dropped even across fragments", () => {
    const tracker = new TranscriptTracker();
    assert.equal(tracker.addUser({ delta: " [tong", start_ms: 0, end_ms: 100 }), "");
    assert.equal(tracker.addUser({ delta: "ue click]", start_ms: 100, end_ms: 200 }), "");
    assert.equal(tracker.addUser({ delta: " run it", start_ms: 200, end_ms: 400 }), " run it");
    assert.equal(tracker.takeRequest(1000), "run it");
});
