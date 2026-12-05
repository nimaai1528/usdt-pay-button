// On-chain verification of a USDT TRC20 (Tron) payment, using keyless public Tron APIs.
// Pure logic with an injectable fetch, so it can be unit-tested with mocked responses.
import { createHash } from "node:crypto";

export const TRANSFER_TOPIC = "ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const DEFAULT_CONTRACT = "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t";
const DEFAULT_APIS = ["https://api.trongrid.io", "https://tron-rpc.publicnode.com"];

export class VerifyError extends Error {
  constructor(code, message, status = 400, cause) {
    super(message, cause ? { cause } : undefined);
    this.code = code;
    this.status = status;
  }
}

// ---------- helpers ----------
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/** Tron base58check address -> 20-byte hex (lowercase, no 0x, no 41 prefix). Throws on a bad address. */
export function tronToHex20(addr) {
  const a = String(addr || "");
  if (!a) throw new Error("empty address");
  let n = 0n;
  for (const ch of a) {
    const i = B58.indexOf(ch);
    if (i < 0) throw new Error("bad base58 char");
    n = n * 58n + BigInt(i);
  }
  let hex = n.toString(16);
  if (hex.length % 2) hex = "0" + hex;
  let bytes = Buffer.from(hex, "hex");
  const leading = a.match(/^1*/)[0].length;
  if (leading) bytes = Buffer.concat([Buffer.alloc(leading), bytes]);
  if (bytes.length !== 25 || bytes[0] !== 0x41) throw new Error("not a Tron address");
  const body = bytes.subarray(0, 21);
  const sum = createHash("sha256").update(createHash("sha256").update(body).digest()).digest();
  if (!sum.subarray(0, 4).equals(bytes.subarray(21))) throw new Error("bad Tron checksum");
  return body.subarray(1).toString("hex");
}

const strip0x = (s) => String(s || "").toLowerCase().replace(/^0x/, "");
/** Last 20 bytes of a 32-byte topic, as lowercase hex without 0x. */
export const topicToAddr = (t) => strip0x(t).padStart(64, "0").slice(24);
const hexToBig = (h) => { const s = strip0x(h); return s ? BigInt("0x" + s) : 0n; };

/** Format a raw token amount as a decimal string, e.g. 15000000n,6 -> "15". */
export function formatUnits(raw, decimals) {
  const base = 10n ** BigInt(decimals);
  const whole = raw / base;
  const frac = (raw % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : `${whole}`;
}

/** Validate and normalise a Tron tx hash (64 hex chars; an accidental 0x prefix is tolerated). */
export function normalizeHash(hash) {
  const s = String(hash || "").trim().toLowerCase().replace(/^0x/, "");
  if (!/^[0-9a-f]{64}$/.test(s)) {
    throw new VerifyError("BAD_HASH", "That doesn't look like a Tron transaction hash. It should be 64 hexadecimal characters (0-9, a-f).");
  }
  return s;
}

/**
 * Sum USDT Transfer logs in a Tron receipt. `logs` items: { address, topics[], data } (hex).
 * Returns { toUs, usdtTransfers, otherTokenToUs }.
 */
export function sumTransfers(logs, contractHex20, receiverHex20) {
  let toUs = 0n, usdtTransfers = 0, otherTokenToUs = false;
  for (const lg of logs || []) {
    const topics = lg.topics || [];
    if (topics.length < 3 || strip0x(topics[0]) !== TRANSFER_TOPIC) continue;
    const isUsdt = strip0x(lg.address).slice(-40) === contractHex20;
    const to = topicToAddr(topics[2]);
    if (isUsdt) {
      usdtTransfers++;
      if (to === receiverHex20) toUs += hexToBig(lg.data);
    } else if (to === receiverHex20) {
      otherTokenToUs = true;
    }
  }
  return { toUs, usdtTransfers, otherTokenToUs };
}

async function getJson(fetchImpl, url, init, timeoutMs) {
  const res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
  return res.json();
}

/**
 * Verify that `txHash` is a confirmed (solidified) USDT TRC20 transfer of at least `minUsdt`
 * to `receiver`, no older than `maxAgeHours`. Resolves to { ok, txHash, amount, timestamp }
 * or throws VerifyError with a user-readable message.
 */
export async function verifyTron(txHash, {
  receiver, minUsdt, maxAgeHours = 72,
  fetchImpl = fetch, now = Date.now(),
  contract = DEFAULT_CONTRACT, decimals = 6, apis = DEFAULT_APIS, timeoutMs = 7000,
} = {}) {
  const hash = normalizeHash(txHash);
  if (!receiver) throw new Error("receiver (your TRC20 address) is required");
  if (!(typeof minUsdt === "number" && minUsdt > 0)) throw new Error("minUsdt (the price) must be a positive number");

  const post = async (path) => {
    let lastErr;
    for (const base of apis) {
      try {
        return await getJson(fetchImpl, base + path, {
          method: "POST", headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({ value: hash }),
        }, timeoutMs);
      } catch (e) { lastErr = e; }
    }
    throw lastErr;
  };

  let info;
  try {
    // Solidified (irreversible) data first; fall back to the latest node data to tell "pending" from "not found".
    info = await post("/walletsolidity/gettransactioninfobyid");
    if (!info || !info.id) {
      const latest = await post("/wallet/gettransactioninfobyid");
      if (latest && latest.id) throw new VerifyError("PENDING", "Your transaction is on the Tron network but not confirmed yet. Wait about a minute and try again.", 409);
      const tx = await post("/wallet/gettransactionbyid");
      if (tx && tx.txID) throw new VerifyError("PENDING", "Your transaction was broadcast but isn't in a block yet. Wait a minute and try again.", 409);
      throw new VerifyError("NOT_FOUND", "Transaction not found on Tron. Check the hash, and make sure you sent USDT on the TRC20 (Tron) network.", 404);
    }
  } catch (e) {
    if (e instanceof VerifyError) throw e;
    throw new VerifyError("CHAIN_UNAVAILABLE", "The Tron network service is not responding right now. Please try again in a minute.", 503, e);
  }

  if (!info.receipt || info.receipt.result !== "SUCCESS") {
    // Plain TRX transfers have no receipt.result and no logs.
    if ((!info.log || info.log.length === 0) && !(info.receipt && info.receipt.result)) {
      throw new VerifyError("NO_USDT_TRANSFER", "This transaction contains no USDT TRC20 transfer. Only USDT is accepted (not TRX or other tokens).");
    }
    throw new VerifyError("TX_FAILED", `This transaction failed on-chain (${info.receipt?.result || "unknown"}). No payment was made.`);
  }

  const { toUs, usdtTransfers, otherTokenToUs } = sumTransfers(info.log, tronToHex20(contract), tronToHex20(receiver));
  if (usdtTransfers === 0) {
    throw new VerifyError("NO_USDT_TRANSFER", otherTokenToUs
      ? "This transaction sent a different token, not official USDT. Only USDT is accepted."
      : "This transaction contains no USDT TRC20 transfer. Only USDT is accepted (not TRX or other tokens).");
  }
  if (toUs === 0n) {
    throw new VerifyError("WRONG_RECIPIENT", "This USDT transfer was not sent to the payment address on this page. Check the address you sent to.");
  }
  const minRaw = BigInt(Math.round(minUsdt * 1e6)) * 10n ** BigInt(decimals - 6);
  if (toUs < minRaw) {
    throw new VerifyError("AMOUNT_TOO_LOW", `This transaction sent ${formatUnits(toUs, decimals)} USDT, but the price is ${minUsdt} USDT. Contact the seller to settle the difference.`);
  }
  const timestampMs = Number(info.blockTimeStamp);
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) {
    throw new VerifyError("CHAIN_UNAVAILABLE", "Couldn't read the transaction time. Please try again in a minute.", 503);
  }
  if (now - timestampMs > maxAgeHours * 3600 * 1000) {
    throw new VerifyError("TOO_OLD", `This transaction is older than ${maxAgeHours} hours, so it can't be used for a download. Contact the seller if you paid and lost your file.`);
  }
  return { ok: true, txHash: hash, amount: formatUnits(toUs, decimals), timestamp: new Date(timestampMs).toISOString() };
}
