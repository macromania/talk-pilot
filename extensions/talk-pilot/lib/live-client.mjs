import { EventEmitter } from "node:events";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const WebSocket = require("../vendor/ws");

let counter = 0;
const nextId = (prefix) => `${prefix}_${Date.now().toString(36)}_${(counter++).toString(36)}`;

/**
 * Minimal GPT-Live WebSocket client. Emits "event" for every server event, plus
 * "close" when the transport ends.
 */
export class LiveClient extends EventEmitter {
    constructor({ url, token, WebSocketImpl = WebSocket }) {
        super();
        this.url = url;
        this.token = token;
        this.WebSocketImpl = WebSocketImpl;
        this.ws = null;
        this.started = false;
    }

    connect(session) {
        return new Promise((resolve, reject) => {
            const ws = new this.WebSocketImpl(this.url, {
                headers: { Authorization: `Bearer ${this.token}` },
            });
            this.ws = ws;
            let settled = false;
            const fail = (error) => {
                if (settled) return;
                settled = true;
                reject(error);
            };
            ws.on("unexpected-response", (_request, response) => {
                fail(new Error(`GPT-Live refused the connection with HTTP ${response.statusCode}.`));
            });
            ws.on("error", (error) => {
                if (!settled) fail(error);
                else this.emit("transport-error", error);
            });
            ws.on("open", () => {
                this.send({ type: "session.start", event_id: nextId("start"), session });
            });
            ws.on("message", (data) => {
                let event;
                try {
                    event = JSON.parse(data.toString());
                } catch {
                    return;
                }
                if (event.type === "session.started" && !settled) {
                    settled = true;
                    this.started = true;
                    resolve(event);
                } else if (event.type === "error" && !settled) {
                    const { code, message } = event.error ?? {};
                    fail(new Error(`GPT-Live rejected the session: ${code ?? "error"}: ${message ?? "no details"}`));
                }
                this.emit("event", event);
            });
            ws.on("close", (code, reason) => {
                this.started = false;
                fail(new Error(`GPT-Live closed the connection (${code} ${String(reason)}).`));
                this.emit("close", { code, reason: String(reason) });
            });
        });
    }

    get open() {
        return this.ws?.readyState === 1;
    }

    send(event) {
        if (!this.open) return false;
        this.ws.send(JSON.stringify(event));
        return true;
    }

    appendAudio(pcm) {
        if (!this.started || pcm.length === 0) return;
        this.send({ type: "session.input_audio.append", audio: pcm.toString("base64") });
    }

    commentary(content, delegationId = null) {
        return this.#append("session.commentary.append", content, delegationId);
    }

    thinking(content, delegationId = null) {
        return this.#append("session.thinking.append", content, delegationId);
    }

    instructions(content, delegationId = null) {
        return this.#append("session.instructions.append", content, delegationId);
    }

    #append(type, content, delegationId) {
        const eventId = nextId(type.split(".")[1]);
        this.send({ type, event_id: eventId, delegation_id: delegationId, content });
        return eventId;
    }

    /** Sends session.close and waits for session.closed, then closes the socket. */
    close(timeoutMs = 5000) {
        return new Promise((resolve) => {
            if (this.ws?.readyState === 0) {
                // Still connecting: abort the handshake so session.start is never sent.
                this.ws.terminate();
                resolve(null);
                return;
            }
            if (!this.open) {
                resolve(null);
                return;
            }
            let done = false;
            const finish = (usage) => {
                if (done) return;
                done = true;
                clearTimeout(timer);
                this.off("event", onEvent);
                try {
                    this.ws.close();
                } catch {
                    // The socket may already be closing.
                }
                resolve(usage);
            };
            const onEvent = (event) => {
                if (event.type === "session.closed") finish(event.usage ?? null);
            };
            const timer = setTimeout(() => {
                try {
                    this.ws.terminate();
                } catch {
                    // Ignore: the socket is gone.
                }
                finish(null);
            }, timeoutMs);
            this.on("event", onEvent);
            this.send({ type: "session.close", event_id: nextId("close") });
        });
    }
}
