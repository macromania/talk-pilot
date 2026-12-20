import assert from "node:assert/strict";
import { test } from "node:test";
import { ReadoutChunker, speakableText } from "../extensions/talk-pilot/lib/readout.mjs";

const reply = [
    "## Summary",
    "",
    "I updated the **retry logic** in `src/lib/http.ts` and ran the tests.",
    "",
    "```ts",
    "const retries = 3;",
    "```",
    "",
    "```diff",
    "@@ -1,2 +1,2 @@",
    "- old line",
    "+ new line",
    "```",
    "",
    "$ npm test",
    "",
    "- Added a backoff",
    "- Fixed the timeout",
    "",
    "| File | Result |",
    "| --- | --- |",
    "| http.ts | passed |",
    "",
    "Run `npm run build` to check, or see https://example.com/docs for details.",
].join("\n");

test("speakableText keeps prose word for word and skips code, diffs, commands and URLs", () => {
    const spoken = speakableText(reply);
    assert.match(spoken, /^Summary\./);
    assert.match(spoken, /I updated the retry logic in http\.ts and ran the tests\./);
    assert.match(spoken, /Added a backoff\. Fixed the timeout\./);
    assert.match(spoken, /http\.ts, passed\./);
    assert.match(spoken, /Run to check, or see for details\./);
    for (const skipped of ["retries", "old line", "new line", "npm test", "npm run build", "example.com", "```", "|", "**"]) {
        assert.ok(!spoken.includes(skipped), `"${skipped}" should not be spoken: ${spoken}`);
    }
});

test("ReadoutChunker never speaks a code block split across deltas", () => {
    const chunker = new ReadoutChunker();
    const deltas = ["Here is the fix.\n\n``", "`js\nconst secret", " = 1;\n``", "`\n\nAll tests pass", "ed."];
    const chunks = [...deltas.flatMap((delta) => chunker.push(delta)), ...chunker.flush()];
    assert.deepEqual(chunks, ["Here is the fix.", "All tests passed."]);
});

test("ReadoutChunker emits a finished sentence before the line ends", () => {
    const chunker = new ReadoutChunker();
    assert.deepEqual(chunker.push("I found the bug. It is in the par"), ["I found the bug."]);
    assert.deepEqual(chunker.push("ser."), []);
    assert.deepEqual(chunker.flush(), ["It is in the parser."]);
});

test("ReadoutChunker keeps every chunk within the size limit", () => {
    const chunker = new ReadoutChunker({ maxChars: 60 });
    const long = `${"This sentence is fairly long. ".repeat(10)}\n\n`;
    const chunks = [...chunker.push(long), ...chunker.flush()];
    assert.ok(chunks.length > 1);
    for (const chunk of chunks) assert.ok(chunk.length <= 60, chunk);
    assert.equal(chunks.join(" "), "This sentence is fairly long. ".repeat(10).trim());
});

test("fences close only on a matching fence", () => {
    const markdown = [
        "Before.",
        "",
        "````md",
        "```js",
        "const leaked = 1;",
        "```",
        "````",
        "",
        "~~~",
        "code",
        "```",
        "still code",
        "~~~",
        "",
        "After.",
    ].join("\n");
    assert.equal(speakableText(markdown), "Before.\n\nAfter.");
});

test("ReadoutChunker keeps an inline command whole when it contains a full stop", () => {
    const chunker = new ReadoutChunker();
    const deltas = ['Run `node -e "console.log(\'Done. ', "next')\"` to check. All", " good."];
    const chunks = [...deltas.flatMap((delta) => chunker.push(delta)), ...chunker.flush()];
    assert.deepEqual(chunks, ["Run to check.", "All good."]);
});
