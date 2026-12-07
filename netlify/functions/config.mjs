// GET /api/config -> the public product info for the page (name, price, receiver address).
// The file location (FILE_PATH / FILE_URL) is never included here.
import { readConfig, publicConfig, ConfigError } from "../../lib/config.mjs";
import { demoInfo } from "../../lib/demo.mjs";

export function handleConfig(req, { env = process.env } = {}) {
  const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=60" };
  try {
    const demo = demoInfo(env); // only present when DEMO_MODE=1 (the public live demo)
    const body = { ok: true, ...publicConfig(readConfig(env)), ...(demo ? { demo } : {}) };
    return new Response(JSON.stringify(body), { status: 200, headers });
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    console.error(JSON.stringify({ where: "config", error: e.message }));
    return new Response(JSON.stringify({ ok: false, code: "CONFIG", error: "This shop is not configured yet. The seller needs to set RECEIVER_TRC20, PRICE_USDT and FILE_PATH or FILE_URL." }),
      { status: 500, headers: { ...headers, "cache-control": "no-store" } });
  }
}

export default (req) => handleConfig(req);
export const config = { path: "/api/config" };
