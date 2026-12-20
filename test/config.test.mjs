import assert from "node:assert/strict";
import { test } from "node:test";
import { liveSessionsUrl, loadConfig } from "../extensions/talk-pilot/lib/config.mjs";

const reader = (json) => () => JSON.stringify(json);

test("loadConfig merges the file over defaults", () => {
    const { config, problems } = loadConfig(
        { TALK_PILOT_CONFIG: "/x/config.json" },
        reader({ endpoint: "https://res.openai.azure.com/", readout: { mode: "summary" } }),
    );
    assert.deepEqual(problems, []);
    assert.equal(config.readout.mode, "summary");
    assert.equal(config.readout.maxChunkChars, 1200);
    assert.equal(config.deployment, "gpt-live-1.2");
});

test("loadConfig reports a missing endpoint and unknown values", () => {
    const { problems } = loadConfig({ TALK_PILOT_CONFIG: "/x/config.json" }, reader({ readout: { mode: "loud" } }));
    assert.equal(problems.length, 2);
    assert.match(problems[0], /endpoint/);
    assert.match(problems[1], /readout\.mode/);
});

test("loadConfig treats a missing file as defaults", () => {
    const missing = () => {
        throw Object.assign(new Error("nope"), { code: "ENOENT" });
    };
    const { config, problems } = loadConfig({ TALK_PILOT_CONFIG: "/x/config.json" }, missing);
    assert.equal(config.readout.mode, "verbatim");
    assert.match(problems[0], /endpoint/);
});

test("liveSessionsUrl points at the GPT-Live WebSocket", () => {
    assert.equal(liveSessionsUrl("https://res.openai.azure.com/"), "wss://res.openai.azure.com/openai/v1/live/sessions");
});
