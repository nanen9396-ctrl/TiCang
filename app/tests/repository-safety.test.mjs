import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

const repository = new URL("../../", import.meta.url);
const ignored = (file) => {
  const result = spawnSync("git", ["check-ignore", "--no-index", "-q", "--", file], { cwd: repository });
  assert.equal(result.error, undefined);
  assert.ok(result.status === 0 || result.status === 1, `git check-ignore failed for ${file}`);
  return result.status === 0;
};

test("ignores local sessions, credentials and original-question backups at every repository level", () => {
  for (const file of [
    ".browser/profile.json", ".codex/session.json", ".agents/local.json", ".superpowers/audit.json",
    ".env", "app/.env.local", "upload.jks", "app/upload.keystore", "app/keystore.properties",
    "app/auth.p12", "app/auth.pfx", "app/private.key", "app/private.pem", "app/AuthKey_example.p8",
    "app/profile.mobileprovision", "local.properties", "app/android/local.properties",
    "ticang-example.ticang.json", "app/old.cuotiji.json", "app/debug.log", "app/crash.dmp",
  ]) assert.equal(ignored(file), true, `${file} must not enter a normal source commit`);
});

test("does not hide placeholder env examples or normal source and licence files", () => {
  for (const file of [
    ".env.example", "app/.env.example", "LICENSE", "THIRD_PARTY_NOTICES.md",
    "app/src/Prototype.tsx", "app/tests/wrongbook-backup.test.mjs", "app/pnpm-workspace.yaml",
  ]) assert.equal(ignored(file), false, `${file} must remain eligible for review`);
});
