// Turns streamed Markdown from Copilot into text worth speaking: prose stays word for word,
// while code blocks, diffs, shell commands, URLs and Markdown syntax are dropped.

const FENCE_OPEN = /^\s{0,3}(`{3,}|~{3,})([^`]*)$/;
const FENCE_CLOSE = /^\s{0,3}(`{3,}|~{3,})\s*$/;
const DIFF_LINE = /^\s*(diff --git |index [0-9a-f]{6,}\.\.|@@ |\+\+\+ |--- (a|b)\/)/;
const COMMAND_LINE = /^\s*(\$|>\s*\$|PS>|❯|%)\s/;
const TABLE_SEPARATOR = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;
const TABLE_ROW = /^\s*\|.*\|\s*$/;
const RULE = /^\s*([-*_]\s*){3,}$/;
const HEADING = /^\s*#{1,6}\s+/;
const QUOTE = /^\s*>\s?/;
const LIST_ITEM = /^\s*([-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?/;
const SENTENCE_END = /[.!?…]["')\]]*(?=\s)/g;
const UNSAFE_PARTIAL_START = /^\s*(```|~~~|\||\$|>\s*\$|PS>|❯|%|diff |@@|\+\+\+|---)/;

function speakInlineCode(content) {
    const code = content.trim();
    if (!code || /\s/.test(code)) return "";
    if (code.includes("/")) {
        const parts = code.split("/").filter(Boolean);
        return parts.length ? parts[parts.length - 1] : "";
    }
    return code;
}

export function speakableInline(text) {
    return text
        .replace(/`([^`]*)`/g, (_, code) => speakInlineCode(code))
        .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
        .replace(/<https?:\/\/[^>]+>/g, "")
        .replace(/https?:\/\/\S+/g, "")
        .replace(/<\/?[a-zA-Z][^>]*>/g, "")
        .replace(/(\*\*|__)(.+?)\1/g, "$2")
        .replace(/(^|[\s(])\*(?!\s)([^*]+?)\*(?=[\s).,!?:;]|$)/g, "$1$2")
        .replace(/~~(.+?)~~/g, "$1")
        .replace(/\p{Extended_Pictographic}\uFE0F?/gu, "")
        .replace(/\s+([.,!?;:])/g, "$1")
        .replace(/\s{2,}/g, " ")
        .trim();
}

function endWithPause(text) {
    return /[.!?:;…]["')\]]*$/.test(text) ? text : `${text}.`;
}

/**
 * Converts one Markdown line to speakable text.
 * Returns null for lines that should be skipped, and "" for blank lines (paragraph breaks).
 */
export function speakableLine(line, state, { lineStart = true } = {}) {
    if (lineStart && state.fence) {
        const close = FENCE_CLOSE.exec(line);
        if (close && close[1][0] === state.fence.char && close[1].length >= state.fence.length) state.fence = null;
        return null;
    }
    if (state.fence) return null;
    const open = lineStart ? FENCE_OPEN.exec(line) : null;
    if (open) {
        state.fence = { char: open[1][0], length: open[1].length };
        return null;
    }
    if (!lineStart) return speakableInline(line) || null;
    if (line.trim() === "") return "";
    if (DIFF_LINE.test(line) || COMMAND_LINE.test(line) || RULE.test(line)) return null;
    if (TABLE_SEPARATOR.test(line) && line.includes("-")) return null;
    if (TABLE_ROW.test(line)) {
        const cells = line
            .trim()
            .replace(/^\||\|$/g, "")
            .split("|")
            .map((cell) => speakableInline(cell))
            .filter(Boolean);
        return cells.length ? endWithPause(cells.join(", ")) : null;
    }
    let structural = false;
    let body = line;
    if (HEADING.test(body)) {
        body = body.replace(HEADING, "");
        structural = true;
    } else if (QUOTE.test(body)) {
        body = body.replace(QUOTE, "");
    }
    if (LIST_ITEM.test(body)) {
        body = body.replace(LIST_ITEM, "");
        structural = true;
    }
    const spoken = speakableInline(body);
    if (!spoken) return null;
    return structural ? endWithPause(spoken) : spoken;
}

/** Converts a complete Markdown text to speakable paragraphs. */
export function speakableText(markdown) {
    const state = { fence: null };
    const paragraphs = [];
    let current = [];
    for (const line of markdown.split(/\r?\n/)) {
        const spoken = speakableLine(line, state);
        if (spoken === "") {
            if (current.length) paragraphs.push(current.join(" "));
            current = [];
        } else if (spoken) {
            current.push(spoken);
        }
    }
    if (current.length) paragraphs.push(current.join(" "));
    return paragraphs.join("\n\n");
}

// A sentence ends only outside inline code, so a command is never split across chunks.
function lastSentenceEnd(text) {
    let end = -1;
    for (const match of text.matchAll(SENTENCE_END)) {
        const backticks = text.slice(0, match.index).split("`").length - 1;
        if (backticks % 2 === 0) end = match.index + match[0].length;
    }
    return end;
}

function splitLong(text, maxChars) {
    const pieces = [];
    let rest = text;
    while (rest.length > maxChars) {
        const window = rest.slice(0, maxChars);
        let cut = lastSentenceEnd(`${window} `);
        if (cut <= 0) cut = window.lastIndexOf(" ");
        if (cut <= 0) cut = maxChars;
        pieces.push(rest.slice(0, cut).trim());
        rest = rest.slice(cut).trim();
    }
    if (rest) pieces.push(rest);
    return pieces;
}

/**
 * Accepts streamed Markdown deltas and emits speakable chunks as soon as whole sentences
 * are available. Code blocks are tracked across deltas so their content is never spoken.
 */
export class ReadoutChunker {
    constructor({ maxChars = 1200 } = {}) {
        this.maxChars = maxChars;
        this.reset();
    }

    reset() {
        this.state = { fence: null };
        this.partial = "";
        this.lineStarted = false;
        this.pending = "";
    }

    push(delta) {
        const out = [];
        this.partial += delta;
        let newline = this.partial.indexOf("\n");
        while (newline !== -1) {
            const line = this.partial.slice(0, newline).replace(/\r$/, "");
            this.partial = this.partial.slice(newline + 1);
            this.#completeLine(line, out);
            newline = this.partial.indexOf("\n");
        }
        this.#takeSafePartial(out);
        this.#emitSentences(out);
        return out;
    }

    flush() {
        const out = [];
        if (this.partial) {
            this.#completeLine(this.partial, out);
            this.partial = "";
        }
        this.#emitAll(out);
        this.state.fence = null;
        return out;
    }

    #completeLine(line, out) {
        const spoken = speakableLine(line, this.state, { lineStart: !this.lineStarted });
        this.lineStarted = false;
        if (spoken === "") {
            this.#emitAll(out);
        } else if (spoken) {
            this.#append(spoken);
        }
    }

    #takeSafePartial(out) {
        if (this.state.fence || !this.partial) return;
        if (!this.lineStarted && UNSAFE_PARTIAL_START.test(this.partial)) return;
        const end = lastSentenceEnd(this.partial);
        if (end <= 0 || end >= this.partial.length) return;
        const prefix = this.partial.slice(0, end);
        this.partial = this.partial.slice(end);
        const spoken = speakableLine(prefix, this.state, { lineStart: !this.lineStarted });
        this.lineStarted = true;
        if (spoken) this.#append(spoken);
        this.#emitSentences(out);
    }

    #append(text) {
        this.pending = this.pending ? `${this.pending} ${text}` : text;
    }

    #emitSentences(out) {
        if (!this.pending) return;
        const end = lastSentenceEnd(`${this.pending} `);
        if (end <= 0) {
            if (this.pending.length > this.maxChars) this.#emitAll(out);
            return;
        }
        const ready = this.pending.slice(0, end).trim();
        this.pending = this.pending.slice(end).trim();
        out.push(...splitLong(ready, this.maxChars));
    }

    #emitAll(out) {
        const text = this.pending.trim();
        this.pending = "";
        if (text) out.push(...splitLong(text, this.maxChars));
    }
}

/** Splits speakable text into sentences. */
export function splitSentences(text) {
    const sentences = [];
    let start = 0;
    for (const match of `${text} `.matchAll(SENTENCE_END)) {
        const end = match.index + match[0].length;
        sentences.push(text.slice(start, end).trim());
        start = end;
    }
    sentences.push(text.slice(start).trim());
    return sentences.filter(Boolean);
}

const words = (text) =>
    text
        .toLowerCase()
        .normalize("NFKD")
        .replace(/[^\p{L}\p{N}\s]/gu, " ")
        .split(/\s+/)
        .filter((word) => word.length > 1);

const MS_PER_WORD = 300;

/**
 * Returns the sentences GPT-Live left out, judged from its output transcript. A sentence
 * counts as spoken when most of its words were said. Without a transcript, the amount of
 * audio played decides how many sentences were covered.
 */
export function unspokenSentences(sentences, said, audioMs = 0) {
    if (said.trim()) {
        const heard = new Set(words(said));
        return sentences.filter((sentence) => {
            const expected = words(sentence);
            return expected.length > 0 && expected.filter((word) => heard.has(word)).length / expected.length < 0.6;
        });
    }
    let budget = audioMs;
    return sentences.filter((sentence) => {
        const needed = words(sentence).length * MS_PER_WORD;
        if (budget >= needed * 0.7) {
            budget -= needed;
            return false;
        }
        budget = 0;
        return true;
    });
}
