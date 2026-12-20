import { execFile, spawn } from "node:child_process";
import { accessSync, constants, existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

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

function capture(command, args) {
    return new Promise((resolve, reject) => {
        execFile(command, args, { timeout: 15_000 }, (error, stdout, stderr) => {
            if (error) reject(Object.assign(new Error(`${command} ${args[0]} failed: ${String(stderr).trim()}`), { code: error.code }));
            else resolve(stdout);
        });
    });
}

/** Finds a program on PATH, or returns null. */
export function findOnPath(program, env = process.env) {
    for (const dir of (env.PATH ?? "").split(delimiter)) {
        const candidate = join(dir, program);
        try {
            accessSync(candidate, constants.X_OK);
            return candidate;
        } catch {
            // Not in this directory.
        }
    }
    return null;
}

/**
 * Opens the voice picker in a pane below `block` and resolves with its JSON result, or null
 * when the pane closes without one. Focus returns to `block` afterwards.
 */
export async function openVoicePicker({ block, script, node, rexCommand = "rex", env = process.env, timeoutMs = 15 * 60_000 }) {
    const resultPath = join(tmpdir(), `talk-pilot-voice-${process.pid}-${Date.now()}.json`);
    const extraEnv = env.TALK_PILOT_CONFIG ? ["--env", `TALK_PILOT_CONFIG=${env.TALK_PILOT_CONFIG}`] : [];
    const created = JSON.parse(
        await capture(rexCommand, [
            "split", "-b", block, "--split=below", "--ratio", "50", "--label", "talk-pilot voices", ...extraEnv,
            "--json", "--", node, script, "--result", resultPath,
        ]),
    );
    const pane = created.block_ids?.[0];
    const started = Date.now();
    let lastCheck = 0;
    try {
        while (Date.now() - started < timeoutMs) {
            if (existsSync(resultPath)) {
                const result = JSON.parse(readFileSync(resultPath, "utf8"));
                return result;
            }
            if (pane && Date.now() - lastCheck > 2000) {
                lastCheck = Date.now();
                const alive = await capture(rexCommand, ["block", "inspect", pane, "--json"]).then(() => true, () => false);
                if (!alive && !existsSync(resultPath)) return null;
            }
            await new Promise((resolve) => setTimeout(resolve, 200));
        }
        return null;
    } finally {
        rmSync(resultPath, { force: true });
        capture(rexCommand, ["focus", block]).catch(() => {});
    }
}
