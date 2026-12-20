/**
 * Collects GPT-Live transcript fragments and works out what the user asked for when
 * GPT-Live hands a request over. Delegation events carry no text, so the request is
 * rebuilt from the user's transcript since the previous hand-off.
 */
export class TranscriptTracker {
    constructor({ windowMs = 60_000, graceMs = 600 } = {}) {
        this.windowMs = windowMs;
        this.graceMs = graceMs;
        this.user = [];
        this.cutMs = 0;
        this.lastUserArrival = 0;
        this.inAnnotation = false;
    }

    /**
     * Adds a fragment of the user's speech and returns its words. Sound annotations such as
     * "[cough]" are dropped, even when they span fragments.
     */
    addUser(event, now = Date.now()) {
        if (typeof event?.delta !== "string") return "";
        let text = "";
        for (const char of event.delta) {
            if (char === "[") this.inAnnotation = true;
            else if (char === "]") this.inAnnotation = false;
            else if (!this.inAnnotation) text += char;
        }
        if (!/[\p{L}\p{N}]/u.test(text)) return "";
        this.user.push({
            text,
            start: Number.isFinite(event.start_ms) ? event.start_ms : Number.MAX_SAFE_INTEGER,
            end: Number.isFinite(event.end_ms) ? event.end_ms : Number.MAX_SAFE_INTEGER,
        });
        this.lastUserArrival = now;
        return text;
    }

    /** The user's words that no hand-off has taken yet, joined. */
    pendingText() {
        return this.user
            .map((f) => f.text)
            .join("")
            .replace(/\s+/g, " ")
            .trim();
    }

    /** Returns the user's words that belong to a hand-off created at offsetMs and consumes them. */
    takeRequest(offsetMs) {
        const limit = Number.isFinite(offsetMs) ? offsetMs + this.graceMs : Number.MAX_SAFE_INTEGER;
        const floor = Number.isFinite(offsetMs) ? Math.max(this.cutMs, offsetMs - this.windowMs) : this.cutMs;
        const taken = [];
        const kept = [];
        for (const fragment of this.user) {
            if (fragment.start < floor) continue;
            if (fragment.start < limit) taken.push(fragment);
            else kept.push(fragment);
        }
        this.user = kept;
        const ends = taken.map((f) => f.end).filter((end) => end !== Number.MAX_SAFE_INTEGER);
        this.cutMs = Math.max(this.cutMs, Number.isFinite(offsetMs) ? offsetMs : 0, ...ends);
        return taken
            .map((f) => f.text)
            .join("")
            .replace(/\s+/g, " ")
            .trim();
    }

    /** Milliseconds since the last user fragment arrived. */
    quietFor(now = Date.now()) {
        return this.lastUserArrival ? now - this.lastUserArrival : Number.POSITIVE_INFINITY;
    }
}
