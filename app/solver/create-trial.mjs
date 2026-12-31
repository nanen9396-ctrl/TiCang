import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [hours = "48", daily = "3", total = "6", ...extras] = process.argv.slice(2);
const limits = [hours, daily, total].map(Number);
const [duration, dailyLimit, totalLimit] = limits;
const expires = Math.floor(Date.now() / 1000) + duration * 3600;
if (extras.length || !limits.every(value => Number.isSafeInteger(value) && value > 0) ||
    !Number.isSafeInteger(expires) || dailyLimit > totalLimit) {
  throw new Error("Usage: node solver/create-trial.mjs [valid hours] [daily solves] [total solves]");
}

const dir = mkdtempSync(join(tmpdir(), "ticang-invite-"));
const code = randomBytes(32).toString("hex");
const digest = createHash("sha256").update(code).digest("hex");
const options = { mode: 0o600, flag: "wx" };
writeFileSync(join(dir, "activate.txt"), code + "\n", options);
writeFileSync(join(dir, "register.sql"), `INSERT INTO solve_trials (code_digest, expires, daily_limit, total_limit)
VALUES ('${digest}', ${expires}, ${dailyLimit}, ${totalLimit});\n`, options);
writeFileSync(join(dir, "revoke.sql"), `UPDATE solve_trials SET revoked=1 WHERE code_digest='${digest}';\n`, options);
console.log(dir);
