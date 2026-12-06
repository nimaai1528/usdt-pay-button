// Cloudflare Pages Functions adapter. Reuses the Netlify handlers (and so lib/verify.mjs) unchanged.
// Routes: functions/api/config.js -> GET /api/config, functions/api/verify.js -> POST /api/verify.
// Needs the nodejs_compat flag (set in wrangler.toml) because lib/verify.mjs uses node:crypto and Buffer.
import { handleConfig } from "../netlify/functions/config.mjs";
import { handleVerify } from "../netlify/functions/verify.mjs";

/**
 * Turn a Pages `context.env` into the plain env object the handlers read.
 * Only string values are kept (bindings such as ASSETS are dropped). A DOWNLOAD_URL that starts
 * with "/" is resolved against the request's own origin, so a file in public/ works on any
 * *.pages.dev or preview URL without hard-coding the hostname.
 */
export function pagesEnv(env = {}, request) {
  const out = {};
  for (const [k, v] of Object.entries(env || {})) if (typeof v === "string") out[k] = v;
  const dl = String(out.DOWNLOAD_URL || "").trim();
  if (dl.startsWith("/") && !dl.startsWith("//") && request?.url) out.DOWNLOAD_URL = new URL(dl, request.url).href;
  return out;
}

export function pagesConfig(context) {
  return handleConfig(context.request, { env: pagesEnv(context.env, context.request) });
}

export function pagesVerify(context, { fetchImpl = (...a) => fetch(...a), now } = {}) {
  return handleVerify(context.request, { env: pagesEnv(context.env, context.request), fetchImpl, now: now ?? Date.now() });
}
