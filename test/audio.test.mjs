import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { FfmpegAudio, NativeAudio } from "../extensions/talk-pilot/lib/audio.mjs";

function fakeHelper(body) {
    const file = join(mkdtempSync(join(tmpdir(), "talk-pilot-helper-")), "helper.sh");
    writeFileSync(file, `#!/bin/sh\n${body}\n`);
    chmodSync(file, 0o755);
    return file;
}

test("a helper error during startup rejects start without crashing", async () => {
    const binary = fakeHelper(`echo '{"event":"error","message":"No microphone input"}' >&2; sleep 0.2; exit 3`);
    const audio = new NativeAudio({ binary });
    await assert.rejects(audio.start(2000), /No microphone input/);
});

test("a helper error after startup becomes a failure event", async () => {
    const binary = fakeHelper(
        `echo '{"event":"ready"}' >&2; sleep 0.1; echo '{"event":"error","message":"device lost"}' >&2; sleep 0.3`,
    );
    const audio = new NativeAudio({ binary });
    const failure = new Promise((resolve) => audio.once("failure", resolve));
    await audio.start(2000);
    assert.equal((await failure).message, "device lost");
    audio.stop();
});

test("ffmpeg startup fails cleanly when a command is missing or exits early", async () => {
    const missing = new FfmpegAudio({ ffmpegCommand: "talk-pilot-no-such-ffmpeg", ffplayCommand: "cat" });
    await assert.rejects(missing.start(2000), /could not start/);
    const noPlayer = new FfmpegAudio({ ffmpegCommand: "yes", ffplayCommand: "talk-pilot-no-such-ffplay" });
    await assert.rejects(noPlayer.start(2000), /ffplay could not start/);
    const early = new FfmpegAudio({ ffmpegCommand: "false", ffplayCommand: "cat" });
    await assert.rejects(early.start(2000), /exited before audio started/);
});
