import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { joinSession } from "@microsoft/copilot-sdk/extension";
import { TalkController } from "./lib/controller.mjs";

const extensionDir = dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(readFileSync(resolve(extensionDir, "extension.json"), "utf8"));
const declared = Object.fromEntries(manifest.commands.map((command) => [command.name, command]));

let controller;

// Start and stop return right away; progress and errors appear in the timeline.
const handlers = {
    talk: ({ args = "" }) => {
        const [sub = "", ...rest] = args.trim().split(/\s+/);
        if (!sub) controller.start();
        else if (sub === "voice") controller.chooseVoice(rest.join(" "));
        else session.log(`talk-pilot: unknown option "${sub}". Use /talk, /talk-voice, or /talk-voice <name>.`, { level: "warning" });
    },
    "talk-voice": ({ args = "" }) => {
        controller.chooseVoice(args);
    },
    shush: () => {
        controller.stop("voice stopped");
    },
};

const session = await joinSession({
    commands: Object.entries(handlers).map(([name, handler]) => ({ ...declared[name], handler })),
});

controller = new TalkController({ session, pluginRoot: resolve(extensionDir, "..", "..") });

const shutdown = () => {
    if (controller.active) controller.stop("voice stopped").finally(() => process.exit(0));
    else process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
