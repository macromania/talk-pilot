import { execFile } from "node:child_process";

const RESOURCE = "https://cognitiveservices.azure.com";

/**
 * Gets a Microsoft Entra token for Azure AI services from the current `az login`.
 * Throws with a readable message when az is missing or not signed in.
 */
export function getAzureToken({ azCommand = "az", run = execFile } = {}) {
    return new Promise((resolve, reject) => {
        run(
            azCommand,
            ["account", "get-access-token", "--resource", RESOURCE, "--output", "json"],
            { timeout: 30_000, maxBuffer: 1024 * 1024 },
            (error, stdout, stderr) => {
                if (error) {
                    const detail = String(stderr || error.message).trim().split("\n").pop();
                    reject(new Error(`az could not get a token (${detail}). Run \`az login\` and try /talk again.`));
                    return;
                }
                let parsed;
                try {
                    parsed = JSON.parse(stdout);
                } catch {
                    reject(new Error("az returned output that isn't JSON when asked for a token."));
                    return;
                }
                const token = parsed.accessToken;
                if (typeof token !== "string" || token.split(".").length !== 3 || token.length < 100) {
                    reject(new Error("az returned a token with an unexpected shape."));
                    return;
                }
                resolve({ token, expiresOn: parsed.expiresOn ?? parsed.expires_on ?? null });
            },
        );
    });
}
