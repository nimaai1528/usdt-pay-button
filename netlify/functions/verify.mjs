// POST /api/verify  { "txHash": "..." }
// Success: 200 with the file itself (content-disposition: attachment). There is no download link to share.
// Failure: JSON { ok: false, code, error } with a clear, user-readable message.
// Each transaction hash is single-use (lib/used-tx.mjs): after its first download it works again only
// for REDOWNLOAD_MINUTES (default 30), so a buyer can retry a failed download but can't pass it on.
import { verifyTron, VerifyError } from "../../lib/verify.mjs";
import { readConfig, ConfigError, USDT_TRC20_CONTRACT, USDT_DECIMALS, TRON_APIS } from "../../lib/config.mjs";
import { claimTx } from "../../lib/used-tx.mjs";
import { loadProductFile, FileError } from "../../lib/file.mjs";

const json = (status, body) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
});

/** opts: env, fetchImpl (Tron APIs), fileFetch (FILE_URL), store (used-tx store), now. */
export async function handleVerify(req, { env = process.env, fetchImpl = fetch, fileFetch, store, now = Date.now() } = {}) {
  if (req.method !== "POST") return json(405, { ok: false, code: "METHOD", error: "Use POST." });

  let cfg;
  try { cfg = readConfig(env); } catch (e) {
    if (e instanceof ConfigError) {
      console.error(JSON.stringify({ where: "verify", code: "CONFIG", error: e.message }));
      return json(500, { ok: false, code: "CONFIG", error: "This shop is not configured yet. The seller needs to set RECEIVER_TRC20, PRICE_USDT and FILE_PATH or FILE_URL." });
    }
    throw e;
  }

  let body;
  try { body = await req.json(); } catch { return json(400, { ok: false, code: "BAD_REQUEST", error: "Invalid request." }); }

  let r;
  try {
    r = await verifyTron(String(body?.txHash || ""), {
      receiver: cfg.receiver, minUsdt: cfg.price, maxAgeHours: cfg.maxAgeHours,
      contract: USDT_TRC20_CONTRACT, decimals: USDT_DECIMALS, apis: TRON_APIS,
      fetchImpl, now,
    });
  } catch (e) {
    if (e instanceof VerifyError) {
      if (e.code === "CHAIN_UNAVAILABLE") console.error(JSON.stringify({ where: "verify", code: e.code, cause: String(e.cause?.message || e.cause || "") }));
      return json(e.status, { ok: false, code: e.code, error: e.message });
    }
    console.error(JSON.stringify({ where: "verify", error: String(e?.message || e) }));
    return json(500, { ok: false, code: "INTERNAL", error: "Something went wrong while checking your payment. Please try again." });
  }

  // Load the file before claiming the hash, so a missing file never burns a buyer's payment.
  let bytes;
  try { bytes = await loadProductFile(cfg, { fetchImpl: fileFetch || fetchImpl }); }
  catch (e) {
    console.error(JSON.stringify({ where: "verify", code: "FILE_UNAVAILABLE", tx: r.txHash, error: String(e?.message || e) }));
    return json(e instanceof FileError ? 503 : 500, { ok: false, code: "FILE_UNAVAILABLE", error: "Your payment is valid, but the file couldn't be loaded right now. Try again in a few minutes with the same transaction hash, or contact the seller. Your payment is not lost." });
  }

  let claim;
  try { claim = await claimTx({ store, txHash: r.txHash, now, redownloadMinutes: cfg.redownloadMinutes }); }
  catch (e) {
    if (e instanceof VerifyError) {
      console[e.code === "SERVICE_DOWN" ? "error" : "log"](JSON.stringify({ where: "verify", code: e.code, tx: r.txHash, cause: String(e.cause?.message || "") }));
      return json(e.status, { ok: false, code: e.code, error: e.message });
    }
    throw e;
  }

  console.log(JSON.stringify({ where: "verify", code: "PAID", tx: r.txHash, amount: r.amount, redownload: !claim.firstUse }));
  return new Response(bytes, {
    status: 200,
    headers: {
      "content-type": "application/octet-stream",
      "content-disposition": `attachment; filename="${cfg.fileName}"`,
      "content-length": String(bytes.byteLength),
      "cache-control": "no-store",
      "x-verified-amount": r.amount,
      "x-redownload-minutes": String(cfg.redownloadMinutes),
    },
  });
}

export default (req) => handleVerify(req);
export const config = { path: "/api/verify" };
