// One-time use of payment transaction hashes.
//
// Each verified hash is recorded once, atomically (a conditional "only if new" write), so the same
// payment can't unlock the file again for someone else. The same hash is accepted again only within
// REDOWNLOAD_MINUTES of its first use, so a buyer whose download failed can retry.
//
// On Netlify the store is Netlify Blobs (free, no keys: inside a Netlify Function it is configured
// automatically). Any object with setJSON(key, value, { onlyIfNew }) -> { modified } and
// get(key, { type: "json" }) works, which is how the tests (and other hosts) plug in their own store.
import { VerifyError } from "./verify.mjs";

export const STORE_NAME = "used-tx";
export const DEFAULT_REDOWNLOAD_MINUTES = 30;

/** Canonical key: "tron-" + lowercase hash without 0x. */
export function usedTxKey(txHash) {
  return "tron-" + String(txHash || "").trim().toLowerCase().replace(/^0x/, "");
}

let cached;
/** The real Netlify Blobs store (strong consistency, so a repeat is seen immediately). */
export async function netlifyStore() {
  if (!cached) {
    // A variable specifier keeps other bundlers (e.g. Cloudflare Pages) from trying to bundle it;
    // netlify.toml marks @netlify/blobs as an external node module so Netlify ships it.
    const pkg = "@netlify/blobs";
    const { getStore } = await import(pkg);
    cached = getStore({ name: STORE_NAME, consistency: "strong" });
  }
  return cached;
}

/** A process-local store, for tests and the no-payment live demo only. Not shared between instances. */
export function memoryStore() {
  const m = new Map();
  return {
    async setJSON(key, value, { onlyIfNew } = {}) {
      if (onlyIfNew && m.has(key)) return { modified: false };
      m.set(key, JSON.stringify(value));
      return { modified: true };
    },
    async get(key) { return m.has(key) ? JSON.parse(m.get(key)) : null; },
  };
}

const serviceDown = (cause) => new VerifyError(
  "SERVICE_DOWN",
  "Your payment is valid, but the download service is temporarily unavailable, so the file can't be released right now. Try again in a few minutes with the same transaction hash. Your payment is not lost.",
  503, cause,
);

const usedHash = (minutes) => new VerifyError(
  "USED_HASH",
  `This payment was already used to download the file. Each payment unlocks one download; the same hash works again only for ${minutes} minutes after the first download. If your download failed, contact the seller with your transaction hash.`,
  409,
);

/**
 * Record (or re-check) a verified hash. Resolves { firstUse, firstUsed } when the file may be
 * released; throws VerifyError USED_HASH (409) or SERVICE_DOWN (503) otherwise. Fails closed:
 * if the store can't prove the hash is unused (or inside its re-download window), no file.
 */
export async function claimTx({ store, txHash, now = Date.now(), redownloadMinutes = DEFAULT_REDOWNLOAD_MINUTES }) {
  const key = usedTxKey(txHash);
  let s, res;
  try {
    s = store || await netlifyStore();
    res = await s.setJSON(key, { firstUsed: now }, { onlyIfNew: true });
  } catch (e) { throw serviceDown(e); }
  if (res && res.modified) return { firstUse: true, firstUsed: now };

  let rec;
  try { rec = await s.get(key, { type: "json", consistency: "strong" }); }
  catch (e) { throw serviceDown(e); }
  if (!rec || !Number.isFinite(rec.firstUsed)) throw serviceDown(new Error("used-tx record unreadable"));

  if (now - rec.firstUsed <= redownloadMinutes * 60 * 1000) return { firstUse: false, firstUsed: rec.firstUsed };
  throw usedHash(redownloadMinutes);
}
