import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DEFAULTS } from "../extensions/talk-pilot/lib/config.mjs";
import { readCachedSample, renderSample, sampleCachePath } from "../extensions/talk-pilot/lib/samples.mjs";

class SpeakingLive extends EventEmitter {
    async connect(session) {
        this.session = session;
        setTimeout(() => {
            for (let i = 0; i < 3; i++) {
                this.emit("event", { type: "session.output_audio.delta", delta: Buffer.alloc(9600, i + 1).toString("base64") });
            }
        }, 20);
        return { type: "session.started" };
    }
    appendAudio() {}
    async close() {
        this.closed = true;
    }
}

const config = { ...DEFAULTS, endpoint: "https://res.openai.azure.com/" };

/** Speaks, then keeps sending idle audio like GPT-Live does until the session closes. */
class SpeakingThenIdleLive extends SpeakingLive {
    async connect(session) {
        const started = await super.connect(session);
        this.timer = setInterval(() => this.emit("event", { type: "session.output_audio.delta", delta: Buffer.alloc(4800).toString("base64") }), 20);
        return started;
    }
    async close() {
        clearInterval(this.timer);
        await super.close();
    }
}

test("rendering ends once the sample is spoken, though GPT-Live keeps sending idle audio", async () => {
    const started = Date.now();
    await renderSample({ voice: "halo", config, token: "t", path: null, LiveClientImpl: SpeakingThenIdleLive, quietMs: 100, maxMs: 5000 });
    assert.ok(Date.now() - started < 2000, `took ${Date.now() - started} ms`);
});

test("a rendered sample streams as it arrives and is cached for next time", async () => {
    const path = sampleCachePath("halo", config, mkdtempSync(join(tmpdir(), "talk-pilot-")));
    const streamed = [];
    const pcm = await renderSample({ voice: "halo", config, token: "t", path, LiveClientImpl: SpeakingLive, quietMs: 100, onAudio: (c) => streamed.push(c) });
    assert.equal(streamed.length, 3);
    assert.equal(pcm.length, 28_800);
    assert.deepEqual(readCachedSample(path), pcm);
});

test("an aborted sample is not cached", async () => {
    const path = sampleCachePath("halo", config, mkdtempSync(join(tmpdir(), "talk-pilot-")));
    const controller = new AbortController();
    controller.abort();
    await renderSample({ voice: "halo", config, token: "t", path, LiveClientImpl: SpeakingLive, signal: controller.signal });
    assert.equal(readCachedSample(path), null);
});

test("the cache key follows the sample text and the resource", () => {
    const a = sampleCachePath("halo", config, "/c");
    assert.equal(a, sampleCachePath("halo", config, "/c"));
    assert.notEqual(a, sampleCachePath("halo", { ...config, endpoint: "https://other.openai.azure.com/" }, "/c"));
    assert.match(a, /^\/c\/samples\/halo-[0-9a-f]{12}\.pcm$/);
});
