import { digest } from "./admission.mjs";

const secret = /^[0-9a-f]{64}$/;

export const trialVisitor = async value =>
  typeof value === "string" && secret.test(value) ? "trial:" + await digest(value) : null;

export async function activeTrial(db, visitor) {
  return Boolean(visitor && await db.prepare(`SELECT 1 FROM solve_trials
    WHERE visitor=? AND revoked=0 AND expires>unixepoch() AND used_total<total_limit`).bind(visitor).first());
}

export async function activateTrial(db, body) {
  if (typeof body?.code !== "string" || !secret.test(body.code) || Object.keys(body).length !== 2) return false;
  if (body.client === body.code) return false;
  const visitor = await trialVisitor(body.client);
  if (!visitor) return false;
  const code = await digest(body.code);
  // Same-client retry recovers from a dropped reply. A different client can
  // never claim an already redeemed invitation.
  const row = await db.prepare(`UPDATE solve_trials SET visitor=?
    WHERE code_digest=? AND (visitor IS NULL OR visitor=?) AND revoked=0 AND expires>unixepoch() AND used_total<total_limit
    AND NOT EXISTS (SELECT 1 FROM solve_trials WHERE visitor=? AND code_digest<>?)
    AND EXISTS (SELECT 1 FROM solve_admission)
    RETURNING visitor`).bind(visitor, code, visitor, visitor, code).first();
  return row?.visitor === visitor;
}
