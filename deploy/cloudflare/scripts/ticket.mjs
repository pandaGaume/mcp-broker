// Prints a ticket signed with TICKET_SECRET, taken from the environment or .dev.vars.
//
//   npm run ticket -- page  page-42        --ttl 5m   --sub alice
//   npm run ticket -- agent "page-*"       --ttl 12h  --sub studio
//   npm run ticket -- ops                  --ttl 10m
import { secret } from "./secret.mjs";
import { signTicket } from "../src/ticket.js";

const UNITS = { s: 1, m: 60, h: 3600, d: 86400 };
const DEFAULT_TTL = { page: "5m", agent: "12h", ops: "10m" };

const args = process.argv.slice(2);
const option = (name, fallback) => {
    const at = args.indexOf(`--${name}`);
    return at < 0 ? fallback : args.splice(at, 2)[1];
};
const role = args[0];
const ttl = option("ttl", DEFAULT_TTL[role]);
const sub = option("sub", "unnamed");
const slots = args.slice(1);
const [, count, unit] = /^(\d+)([smhd])$/.exec(ttl ?? "") ?? [];

if (!DEFAULT_TTL[role] || !unit || (role !== "ops" && slots.length === 0)) {
    console.error('usage: npm run ticket -- <page|agent|ops> [slot | "prefix*" ...] [--ttl 5m] [--sub name]');
    process.exit(2);
}
console.log(await signTicket(secret("TICKET_SECRET"), { role, slots, sub, ttlSeconds: Number(count) * UNITS[unit] }));
