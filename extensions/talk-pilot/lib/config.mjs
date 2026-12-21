import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const DEFAULTS = Object.freeze({
    endpoint: "",
    deployment: "gpt-live-1.2",
    voice: "marin",
    speechEagerness: "medium",
    greeting: "Listening.",
    readout: {
        mode: "verbatim",
        maxChunkChars: 1200,
    },
    input: {
        method: "auto",
    },
    audio: {
        backend: "auto",
        echoCancellation: true,
        bargeInDb: -38,
        inputDevice: ":0",
    },
    menuBar: true,
    azCommand: "az",
    rexCommand: "rex",
    cmuxCommand: "cmux",
    herdrCommand: "herdr",
    debug: false,
    debugLog: "",
});

const READOUT_MODES = ["verbatim", "summary", "off"];
const INPUT_METHODS = ["auto", "rex", "cmux", "herdr", "sdk"];
const AUDIO_BACKENDS = ["auto", "native", "ffmpeg"];
const EAGERNESS = ["low", "medium", "high"];

export function configPath(env = process.env) {
    if (env.TALK_PILOT_CONFIG) return env.TALK_PILOT_CONFIG;
    const base = env.XDG_CONFIG_HOME || join(homedir(), ".config");
    return join(base, "talk-pilot", "config.json");
}

function isObject(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function mergeConfig(base, override) {
    const out = { ...base };
    for (const [key, value] of Object.entries(override ?? {})) {
        out[key] = isObject(value) && isObject(base[key]) ? mergeConfig(base[key], value) : value;
    }
    return out;
}

export function validateConfig(config) {
    const problems = [];
    if (!config.endpoint) {
        problems.push("`endpoint` is not set. Run scripts/deploy-azure.sh or add your Foundry endpoint to the config file.");
    } else if (!/^https:\/\/[^/]+/.test(config.endpoint)) {
        problems.push("`endpoint` must start with https://, for example https://my-resource.openai.azure.com/.");
    }
    if (!config.deployment) problems.push("`deployment` is not set.");
    if (!READOUT_MODES.includes(config.readout.mode)) {
        problems.push(`\`readout.mode\` must be one of ${READOUT_MODES.join(", ")}.`);
    }
    if (!INPUT_METHODS.includes(config.input.method)) {
        problems.push(`\`input.method\` must be one of ${INPUT_METHODS.join(", ")}.`);
    }
    if (!AUDIO_BACKENDS.includes(config.audio.backend)) {
        problems.push(`\`audio.backend\` must be one of ${AUDIO_BACKENDS.join(", ")}.`);
    }
    if (!EAGERNESS.includes(config.speechEagerness)) {
        problems.push(`\`speechEagerness\` must be one of ${EAGERNESS.join(", ")}.`);
    }
    return problems;
}

export function loadConfig(env = process.env, readFile = readFileSync) {
    const path = configPath(env);
    let fileConfig = {};
    try {
        fileConfig = JSON.parse(readFile(path, "utf8"));
    } catch (error) {
        if (error.code !== "ENOENT") {
            throw new Error(`Could not read ${path}: ${error.message}`);
        }
    }
    const config = mergeConfig(DEFAULTS, fileConfig);
    return { path, config, problems: validateConfig(config) };
}

export function debugLogPath(config) {
    return config.debugLog || join(homedir(), "Library", "Logs", "talk-pilot", "debug.log");
}

export function liveSessionsUrl(endpoint) {
    const host = new URL(endpoint).host;
    return `wss://${host}/openai/v1/live/sessions`;
}

/** Merges settings into the config file, keeping everything else in it. */
export function saveConfig(path, patch) {
    let current = {};
    try {
        current = JSON.parse(readFileSync(path, "utf8"));
    } catch (error) {
        if (error.code !== "ENOENT") throw new Error(`Could not read ${path}: ${error.message}`);
    }
    mkdirSync(dirname(path), { recursive: true });
    const temp = `${path}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify(mergeConfig(current, patch), null, 2)}\n`);
    renameSync(temp, path);
}
