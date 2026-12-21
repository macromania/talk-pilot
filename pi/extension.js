import { EventEmitter } from "node:events";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { TalkController } from "../extensions/talk-pilot/lib/controller.mjs";

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function messageText(message) {
    if (typeof message.content === "string") return message.content;
    return (message.content ?? []).filter((part) => part.type === "text").map((part) => part.text).join("\n");
}

/** Adapts Pi's events and UI to the session interface used by TalkController. */
export function createPiSession(pi) {
    const events = new EventEmitter();
    let context;
    let sequence = 0;
    let messageId = null;
    const bindContext = (ctx) => { context = ctx; };
    const currentMessage = () => messageId ??= `pi-${++sequence}`;

    pi.on("session_start", (_event, ctx) => bindContext(ctx));
    pi.on("message_start", (event, ctx) => {
        bindContext(ctx);
        if (event.message.role === "assistant") messageId = `pi-${++sequence}`;
        else if (event.message.role === "user") events.emit("user.message", { data: { content: messageText(event.message) } });
    });
    pi.on("message_update", (event, ctx) => {
        bindContext(ctx);
        const delta = event.assistantMessageEvent;
        if (event.message.role !== "assistant" || delta.type !== "text_delta") return;
        events.emit("assistant.message_delta", { data: { messageId: currentMessage(), deltaContent: delta.delta } });
    });
    pi.on("message_end", (event, ctx) => {
        bindContext(ctx);
        if (event.message.role !== "assistant") return;
        events.emit("assistant.message", { data: { messageId: currentMessage(), content: messageText(event.message) } });
        messageId = null;
    });
    pi.on("tool_execution_start", (event, ctx) => {
        bindContext(ctx);
        events.emit("tool.execution_start", { data: { toolName: event.toolName } });
    });

    return {
        agentName: "Pi",
        // Pi can accept voice requests directly, even while busy. Rex is only needed for its picker.
        inputMethod: "sdk",
        bindContext,
        async log(message, { level = "info" } = {}) {
            if (context?.hasUI) context.ui.notify(message, level);
            else console.error(message);
        },
        ui: {
            async select(title, options) {
                if (!context?.hasUI) throw new Error("Voice selection needs a UI. Use /talk-voice <name>.");
                return context.ui.select(title, options);
            },
        },
        on(type, handler) {
            events.on(type, handler);
            return () => events.off(type, handler);
        },
        async send({ prompt }) {
            // Follow-ups never cancel the current work. Do not expand spoken text as slash commands.
            await pi.sendUserMessage(prompt, { deliverAs: "followUp" });
        },
    };
}

export default function talkPilot(pi) {
    const session = createPiSession(pi);
    const controller = new TalkController({ session, pluginRoot });

    pi.registerCommand("talk", {
        description: "Start a voice conversation with Pi (GPT-Live on Azure). Stop with /shush.",
        handler: async (args, ctx) => {
            session.bindContext(ctx);
            const [sub = "", ...rest] = args.trim().split(/\s+/);
            if (!sub) await controller.start();
            else if (sub === "voice") await controller.chooseVoice(rest.join(" "));
            else await session.log(`talk-pilot: unknown option "${sub}". Use /talk, /talk-voice, or /talk-voice <name>.`, { level: "warning" });
        },
    });
    pi.registerCommand("talk-voice", {
        description: "Pick a voice for talk-pilot, or set one with /talk-voice <name>.",
        handler: async (args, ctx) => {
            session.bindContext(ctx);
            await controller.chooseVoice(args);
        },
    });
    pi.registerCommand("shush", {
        description: "Stop the voice conversation without cancelling Pi's work.",
        handler: async (_args, ctx) => {
            session.bindContext(ctx);
            await controller.stop("voice stopped");
        },
    });
    pi.on("session_shutdown", async () => {
        if (controller.active) await controller.stop("voice stopped");
    });
}
