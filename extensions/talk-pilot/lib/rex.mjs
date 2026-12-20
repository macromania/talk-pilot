import { spawn } from "node:child_process";

function run(command, args, input) {
    return new Promise((resolve, reject) => {
        const child = spawn(command, args, { stdio: ["pipe", "ignore", "pipe"] });
        let stderr = "";
        child.stderr.on("data", (chunk) => {
            stderr += chunk;
        });
        child.on("error", reject);
        child.on("close", (code) => {
            if (code === 0) resolve();
            else reject(new Error(`${command} ${args[0]} failed (${code}): ${stderr.trim()}`));
        });
        child.stdin.end(input ?? "");
    });
}

/** Types text into a Rex pane and presses Enter, the same as the user typing it. */
export async function typeIntoPane(text, { block, rexCommand = "rex" }) {
    const target = block ? ["-b", block] : [];
    await run(rexCommand, ["send", ...target], text);
    await run(rexCommand, ["send-key", ...target, "enter"]);
}

/** The Rex pane that runs this Copilot session, or null outside Rex. */
export function currentRexBlock(env = process.env) {
    return env.REX_BLOCK || null;
}
