import { execFile, spawn } from "node:child_process";
import { accessSync, constants, existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

/** Terminals that talk-pilot can type into and split, by `input.method` name. */
export const TERMINAL_NAMES = { rex: "Rex", cmux: "cmux", herdr: "herdr" };

const CMUX_APP_CLI = "/Applications/cmux.app/Contents/Resources/bin/cmux";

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

function capture(command, args) {
    return new Promise((resolve, reject) => {
        execFile(command, args, { timeout: 15_000 }, (error, stdout, stderr) => {
            if (error) reject(Object.assign(new Error(`${command} ${args[0]} failed: ${String(stderr).trim()}`), { code: error.code }));
            else resolve(stdout);
        });
    });
}

const succeeds = (command, args) => capture(command, args).then(() => true, () => false);

function shellQuote(value) {
    return `'${String(value).replace(/'/g, `'\\''`)}'`;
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
 * The terminal pane that runs this Copilot session, or null when requests go through the SDK.
 * Pane variables leak: herdr panes inherit the variables of the terminal that runs herdr, and an
 * app opened from a terminal inherits that terminal's. So with `auto`, only the terminal that
 * set TERM_PROGRAM counts (herdr sets "herdr", Rex "rex", cmux "ghostty" like Ghostty itself).
 */
export function detectTerminal(env = process.env, method = "auto") {
    if (method === "sdk") return null;
    const found = {
        herdr: env.HERDR_ENV === "1" && env.HERDR_PANE_ID ? { kind: "herdr", pane: env.HERDR_PANE_ID } : null,
        rex: env.REX_BLOCK ? { kind: "rex", pane: env.REX_BLOCK } : null,
        cmux: env.CMUX_SURFACE_ID ? { kind: "cmux", pane: env.CMUX_SURFACE_ID, workspace: env.CMUX_WORKSPACE_ID || null } : null,
    };
    if (method !== "auto") return found[method] ?? null;
    switch (env.TERM_PROGRAM) {
        case "herdr":
            return found.herdr;
        case "rex":
            return found.rex;
        case "ghostty":
            // Ghostty opened from cmux inherits cmux's variables; cmux's own Ghostty lives in cmux.app.
            return env.GHOSTTY_RESOURCES_DIR && !env.GHOSTTY_RESOURCES_DIR.includes("cmux") ? null : found.cmux;
        default:
            return null;
    }
}

/** The CLI for a terminal: the configured command, or cmux's bundled CLI when `cmux` isn't on PATH. */
function cli(kind, commands, env) {
    const command = commands?.[kind] || kind;
    if (kind === "cmux" && command === "cmux" && !findOnPath("cmux", env) && existsSync(CMUX_APP_CLI)) return CMUX_APP_CLI;
    return command;
}

const cmuxTarget = (terminal) => ["--surface", terminal.pane, ...(terminal.workspace ? ["--workspace", terminal.workspace] : [])];

/**
 * Types text into the Copilot pane and submits it, the same as the user typing it. Like typing,
 * it also answers a question or permission prompt that Copilot has open.
 */
export async function typeIntoPane(text, { terminal, commands = {}, env = process.env }) {
    const command = cli(terminal.kind, commands, env);
    switch (terminal.kind) {
        case "rex":
            await run(command, ["send", "-b", terminal.pane], text);
            await run(command, ["send-key", "-b", terminal.pane, "enter"]);
            return;
        case "cmux":
            // A paste is taken literally, where typed text would turn "\n" into Enter. --force also
            // types into an open question or permission prompt, which cmux otherwise refuses.
            await run(command, ["paste", ...cmuxTarget(terminal), "--force", "--submit", "--", text]);
            return;
        case "herdr":
            // herdr takes the text literally, even when it starts with "-"; it would read "--" as text too.
            await run(command, ["pane", "run", terminal.pane, text]);
            return;
        default:
            throw new Error(`can't type into ${terminal.kind}`);
    }
}

/** Per terminal: open a pane below Copilot's running `argv`, check that it is still open, and clean up. */
const PANES = {
    rex: {
        async open({ command, terminal, argv, extraEnv }) {
            const envArgs = Object.entries(extraEnv).flatMap(([key, value]) => ["--env", `${key}=${value}`]);
            const created = JSON.parse(
                await capture(command, [
                    "split", "-b", terminal.pane, "--split=below", "--ratio", "50", "--label", "talk-pilot voices", ...envArgs,
                    "--json", "--", ...argv,
                ]),
            );
            return created.block_ids?.[0] ?? null;
        },
        isOpen: ({ command, pane }) => succeeds(command, ["block", "inspect", pane, "--json"]),
        async close({ command, terminal }) {
            await capture(command, ["focus", terminal.pane]);
        },
    },
    cmux: {
        async open({ command, terminal, argv, extraEnv }) {
            const envPrefix = Object.entries(extraEnv).map(([key, value]) => `${key}=${shellQuote(value)}`);
            const shell = ["exec", "env", ...envPrefix, ...argv.map(shellQuote)].join(" ");
            const output = await capture(command, ["--id-format", "uuids", "new-split", "down", ...cmuxTarget(terminal), "--focus", "true", "--command", shell]);
            return output.match(/[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}/i)?.[0] ?? null;
        },
        isOpen: ({ command, terminal, pane }) => surfaceExists(command, terminal, pane),
        async close({ command, terminal, pane }) {
            if (pane && (await surfaceExists(command, terminal, pane))) {
                await capture(command, ["close-surface", "--surface", pane, "--force", ...(terminal.workspace ? ["--workspace", terminal.workspace] : [])]);
            }
            await capture(command, ["focus-panel", "--panel", terminal.pane, ...(terminal.workspace ? ["--workspace", terminal.workspace] : [])]);
        },
    },
    herdr: {
        async open({ command, terminal, argv, extraEnv }) {
            const envArgs = Object.entries(extraEnv).flatMap(([key, value]) => ["--env", `${key}=${value}`]);
            const created = JSON.parse(await capture(command, ["pane", "split", "--pane", terminal.pane, "--direction", "down", "--ratio", "0.5", ...envArgs, "--focus"]));
            const pane = created.result?.pane?.pane_id ?? null;
            if (!pane) return null;
            try {
                await run(command, ["pane", "run", pane, ["exec", ...argv.map(shellQuote)].join(" ")]);
            } catch (error) {
                await capture(command, ["pane", "close", pane]).catch(() => {});
                throw error;
            }
            return pane;
        },
        isOpen: ({ command, pane }) => succeeds(command, ["pane", "get", pane]),
        async close({ command, pane }) {
            if (pane && (await succeeds(command, ["pane", "get", pane]))) await capture(command, ["pane", "close", pane]);
        },
    },
};

async function surfaceExists(command, terminal, surface) {
    try {
        const tree = await capture(command, ["--id-format", "uuids", "tree", ...(terminal.workspace ? ["--workspace", terminal.workspace] : ["--all"])]);
        return tree.toLowerCase().includes(surface.toLowerCase());
    } catch {
        return false;
    }
}

/**
 * Opens the voice picker in a pane below Copilot's and resolves with its JSON result, or null
 * when the pane closes without one. The pane is closed and focus returns to Copilot afterwards.
 */
export async function openVoicePicker({ terminal, script, node, commands = {}, env = process.env, timeoutMs = 15 * 60_000, checkEveryMs = 2000 }) {
    const kind = PANES[terminal.kind];
    if (!kind) throw new Error(`can't open a pane in ${terminal.kind}`);
    const command = cli(terminal.kind, commands, env);
    const resultPath = join(tmpdir(), `talk-pilot-voice-${process.pid}-${Date.now()}.json`);
    const extraEnv = env.TALK_PILOT_CONFIG ? { TALK_PILOT_CONFIG: env.TALK_PILOT_CONFIG } : {};
    const pane = await kind.open({ command, terminal, argv: [node, script, "--result", resultPath], extraEnv });
    const started = Date.now();
    let lastCheck = Date.now();
    try {
        while (Date.now() - started < timeoutMs) {
            if (existsSync(resultPath)) return JSON.parse(readFileSync(resultPath, "utf8"));
            if (pane && Date.now() - lastCheck >= checkEveryMs) {
                lastCheck = Date.now();
                const open = await kind.isOpen({ command, terminal, pane });
                if (!open && !existsSync(resultPath)) return null;
            }
            await new Promise((resolve) => setTimeout(resolve, 100));
        }
        return null;
    } finally {
        rmSync(resultPath, { force: true });
        kind.close({ command, terminal, pane }).catch(() => {});
    }
}
