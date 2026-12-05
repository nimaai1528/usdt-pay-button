// POST /api/verify  { "txHash": "..." }
// Success: 200 JSON { ok: true, downloadUrl, amount, txHash, timestamp }
// Failure: JSON { ok: false, code, error } with a clear, user-readable message.
// Note (free version): the same hash keeps working until it is older than MAX_AGE_HOURS. See README "Limitations".
import { verifyTron, VerifyError } from "../../lib/verify.mjs";
import { readConfig, ConfigError, USDT_TRC20_CONTRACT, USDT_DECIMALS, TRON_APIS } from "../../lib/config.mjs";

const json = (status, body) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
});

export async function handleVerify(req, { env = process.env, fetchImpl = fetch, now = Date.now() } = {}) {
  if (req.method !== "POST") return json(405, { ok: false, code: "METHOD", error: "Use POST." });

  let cfg;
  try { cfg = readConfig(env); } catch (e) {
    if (e instanceof ConfigError) {
      console.error(JSON.stringify({ where: "verify", code: "CONFIG", error: e.message }));
      return json(500, { ok: false, code: "CONFIG", error: "This shop is not configured yet. The seller needs to set RECEIVER_TRC20, PRICE_USDT and DOWNLOAD_URL." });
    }
    throw e;
  }

  let body;
  try { body = await req.json(); } catch { return json(400, { ok: false, code: "BAD_REQUEST", error: "Invalid request." }); }

  try {
    const r = await verifyTron(String(body?.txHash || ""), {
      receiver: cfg.receiver, minUsdt: cfg.price, maxAgeHours: cfg.maxAgeHours,
      contract: USDT_TRC20_CONTRACT, decimals: USDT_DECIMALS, apis: TRON_APIS,
      fetchImpl, now,
    });
    console.log(JSON.stringify({ where: "verify", code: "PAID", tx: r.txHash, amount: r.amount }));
    return json(200, { ok: true, downloadUrl: cfg.downloadUrl, amount: r.amount, txHash: r.txHash, timestamp: r.timestamp });
  } catch (e) {
    if (e instanceof VerifyError) {
      if (e.code === "CHAIN_UNAVAILABLE") console.error(JSON.stringify({ where: "verify", code: e.code, cause: String(e.cause?.message || e.cause || "") }));
      return json(e.status, { ok: false, code: e.code, error: e.message });
    }
    console.error(JSON.stringify({ where: "verify", error: String(e?.message || e) }));
    return json(500, { ok: false, code: "INTERNAL", error: "Something went wrong while checking your payment. Please try again." });
  }
}

export default (req) => handleVerify(req);
export const config = { path: "/api/verify" };
