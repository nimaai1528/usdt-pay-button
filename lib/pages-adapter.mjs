// Cloudflare Pages Functions adapter. Reuses the Netlify handlers (and so lib/verify.mjs) unchanged.
// Routes: functions/api/config.js -> GET /api/config, functions/api/verify.js -> POST /api/verify.
// Needs the nodejs_compat flag (set in wrangler.toml) because lib/verify.mjs uses node:crypto and Buffer.
import { handleConfig } from "../netlify/functions/config.mjs";
import { handleVerify } from "../netlify/functions/verify.mjs";
import { isDemoMode } from "./demo.mjs";
import { memoryStore } from "./used-tx.mjs";

/**
 * Turn a Pages `context.env` into the plain env object the handlers read.
 * Only string values are kept (bindings such as ASSETS are dropped). A FILE_URL that starts with "/"
 * is resolved against the request's own origin (it is still fetched on the server, never sent out).
 */
export function pagesEnv(env = {}, request) {
  const out = {};
  for (const [k, v] of Object.entries(env || {})) if (typeof v === "string") out[k] = v;
  const fu = String(out.FILE_URL || "").trim();
  if (fu.startsWith("/") && !fu.startsWith("//") && request?.url) out.FILE_URL = new URL(fu, request.url).href;
  return out;
}

/**
 * The used-hash store on Pages. Netlify Blobs isn't available there, so:
 * - demo mode: a per-instance memory store (the demo takes no money);
 * - a KV namespace bound as USED_TX: best effort (KV has no atomic "only if new" write, so two
 *   simultaneous requests with the same hash could both pass; a single buyer retrying can't);
 * - nothing bound: no store, so verify fails closed with SERVICE_DOWN and no file is released.
 */
const demoStore = memoryStore();
export function pagesStore(env = {}) {
  if (isDemoMode(env)) return demoStore;
  const kv = env.USED_TX;
  if (kv && typeof kv.get === "function" && typeof kv.put === "function") {
    return {
      async setJSON(key, value, { onlyIfNew } = {}) {
        if (onlyIfNew && (await kv.get(key)) !== null) return { modified: false };
        await kv.put(key, JSON.stringify(value));
        return { modified: true };
      },
      async get(key) { const v = await kv.get(key); return v === null ? null : JSON.parse(v); },
    };
  }
  return { async setJSON() { throw new Error("no USED_TX KV binding on Cloudflare Pages"); }, async get() { return null; } };
}

/** Same-origin files (FILE_URL "/…") are read from the site's own static assets. */
const sameOriginFetch = (context) => (url, init) => {
  const u = new URL(url);
  if (context.env?.ASSETS?.fetch && u.origin === new URL(context.request.url).origin) return context.env.ASSETS.fetch(new Request(u.href));
  return fetch(url, init);
};

export function pagesConfig(context) {
  return handleConfig(context.request, { env: pagesEnv(context.env, context.request) });
}

export function pagesVerify(context, { fetchImpl = (...a) => fetch(...a), now, store, fileFetch } = {}) {
  return handleVerify(context.request, {
    env: pagesEnv(context.env, context.request), fetchImpl, now: now ?? Date.now(),
    store: store ?? pagesStore(context.env), fileFetch: fileFetch ?? sameOriginFetch(context),
  });
}
