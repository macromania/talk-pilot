import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

function compile(source, output) {
    return new Promise((resolve, reject) => {
        execFile(
            "xcrun",
            ["swiftc", "-O", "-o", output, source, "-framework", "AVFoundation", "-framework", "AppKit"],
            { timeout: 180_000, maxBuffer: 4 * 1024 * 1024 },
            (error, _stdout, stderr) => {
                if (error) reject(new Error(`Building the audio helper failed: ${String(stderr || error.message).trim()}`));
                else resolve();
            },
        );
    });
}

/**
 * Returns the path of the compiled audio helper, building it from source on first use.
 * The build is cached by source hash, so plugin updates rebuild automatically.
 */
export async function ensureNativeHelper({ source, cacheRoot = join(homedir(), "Library", "Caches", "talk-pilot"), onBuild } = {}) {
    if (process.platform !== "darwin") throw new Error("The native audio helper needs macOS.");
    if (!existsSync(source)) throw new Error(`Audio helper source is missing: ${source}`);
    const hash = createHash("sha256").update(readFileSync(source)).digest("hex").slice(0, 16);
    const dir = join(cacheRoot, hash);
    const binary = join(dir, "talk-pilot-audio");
    if (existsSync(binary)) return binary;
    mkdirSync(dir, { recursive: true });
    onBuild?.();
    const temp = `${binary}.${process.pid}.tmp`;
    await compile(source, temp);
    renameSync(temp, binary);
    return binary;
}
