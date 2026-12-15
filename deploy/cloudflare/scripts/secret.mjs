import { readFileSync } from "node:fs";

/** A secret from the environment, or from .dev.vars next to wrangler.jsonc. Never printed. */
export function secret(name) {
    if (process.env[name]) return process.env[name];
    let text = "";
    try {
        text = readFileSync(new URL("../.dev.vars", import.meta.url), "utf8");
    } catch {
        /* no .dev.vars: reported below */
    }
    const value = new RegExp(`^${name}=(.+)$`, "m").exec(text)?.[1]?.trim().replace(/^"(.*)"$/, "$1");
    if (!value) {
        console.error(`${name} is not set: export it, or copy .dev.vars.example to .dev.vars and fill it in.`);
        process.exit(2);
    }
    return value;
}
