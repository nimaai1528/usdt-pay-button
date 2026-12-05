// Tests for the TRC20 verification, the config reader and both Netlify functions, with mocked fetch.
// Run: npm test   (Node 18+ built-in test runner, no dependencies, no network)
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { verifyTron, tronToHex20, formatUnits, normalizeHash, sumTransfers, TRANSFER_TOPIC, VerifyError } from "../lib/verify.mjs";
import { readConfig, publicConfig, ConfigError, USDT_TRC20_CONTRACT } from "../lib/config.mjs";
import { handleVerify } from "../netlify/functions/verify.mjs";
import { handleConfig } from "../netlify/functions/config.mjs";

// ---------- fixtures ----------
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
/** 20-byte hex -> Tron base58check address (test helper). */
function hex20ToTron(hex20) {
  const body = Buffer.from("41" + hex20, "hex");
  const sum = createHash("sha256").update(createHash("sha256").update(body).digest()).digest().subarray(0, 4);
  let n = BigInt("0x" + Buffer.concat([body, sum]).toString("hex"));
  let s = "";
  while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  return s;
}
const RECEIVER = hex20ToTron("11".repeat(20));
const SENDER_HEX = "22".repeat(20);
const OTHER_HEX = "33".repeat(20);
const T_US = tronToHex20(RECEIVER);
const T_USDT = tronToHex20(USDT_TRC20_CONTRACT);

const NOW = Date.UTC(2026, 11, 5, 12, 0, 0);
const HOUR = 3600 * 1000;
const HASH = "ab".repeat(32);
const pad = (hex) => hex.replace(/^0x/, "").toLowerCase().padStart(64, "0");

const log = ({ token = T_USDT, to = T_US, amount = 10_000000n } = {}) => ({
  address: token, topics: [TRANSFER_TOPIC, pad(SENDER_HEX), pad(to)], data: pad(amount.toString(16)),
});
const info = (over = {}) => ({ id: HASH, blockNumber: 1, blockTimeStamp: NOW - HOUR, receipt: { result: "SUCCESS" }, log: [log()], ...over });

/** Mock fetch routing by URL path. A handler value may be a body, a function(url) -> body, an Error, or { status }. */
function mockFetch(routes) {
  const calls = [];
  const f = async (url, init) => {
    const u = new URL(url);
    calls.push({ host: u.host, path: u.pathname, body: init?.body ? JSON.parse(init.body) : undefined });
    let h = routes[u.pathname];
    if (typeof h === "function") h = h(u);
    if (h instanceof Error) throw h;
    if (h && h.status) return new Response("err", { status: h.status });
    return new Response(JSON.stringify(h ?? {}), { status: 200, headers: { "content-type": "application/json" } });
  };
  f.calls = calls;
  return f;
}
const opts = (fetchImpl, over = {}) => ({ receiver: RECEIVER, minUsdt: 10, maxAgeHours: 72, now: NOW, fetchImpl, ...over });
const rejectsCode = (p, code) => assert.rejects(p, (e) => e instanceof VerifyError && e.code === code);

// ---------- helpers ----------
describe("helpers", () => {
  test("tronToHex20 decodes the official USDT contract", () => {
    assert.equal(tronToHex20(USDT_TRC20_CONTRACT), "a614f803b6fd780986a42c78ec9c7f77e6ded13c");
  });
  test("tronToHex20 round-trips and rejects bad checksums / non-Tron input", () => {
    assert.equal(tronToHex20(RECEIVER), "11".repeat(20));
    const bad = RECEIVER.slice(0, -1) + (RECEIVER.endsWith("a") ? "b" : "a");
    assert.throws(() => tronToHex20(bad));
    assert.throws(() => tronToHex20("0x" + "11".repeat(20)));
    assert.throws(() => tronToHex20(""));
  });
  test("formatUnits", () => {
    assert.equal(formatUnits(15_000000n, 6), "15");
    assert.equal(formatUnits(9_990000n, 6), "9.99");
    assert.equal(formatUnits(1n, 6), "0.000001");
  });
  test("normalizeHash accepts 64 hex (with optional 0x, any case) and rejects the rest", () => {
    assert.equal(normalizeHash("  0x" + HASH.toUpperCase() + " "), HASH);
    assert.throws(() => normalizeHash("abc"), (e) => e.code === "BAD_HASH");
    assert.throws(() => normalizeHash("z".repeat(64)), (e) => e.code === "BAD_HASH");
  });
  test("sumTransfers adds multiple USDT transfers to us and ignores others", () => {
    const r = sumTransfers([log({ amount: 4_000000n }), log({ amount: 6_000000n }), log({ to: OTHER_HEX }), log({ token: OTHER_HEX })], T_USDT, T_US);
    assert.equal(r.toUs, 10_000000n);
    assert.equal(r.usdtTransfers, 3);
    assert.equal(r.otherTokenToUs, true);
  });
});

// ---------- verifyTron ----------
describe("verifyTron", () => {
  test("accepts a confirmed USDT transfer of exactly the price", async () => {
    const f = mockFetch({ "/walletsolidity/gettransactioninfobyid": info() });
    const r = await verifyTron(HASH, opts(f));
    assert.deepEqual(r, { ok: true, txHash: HASH, amount: "10", timestamp: new Date(NOW - HOUR).toISOString() });
    assert.equal(f.calls[0].host, "api.trongrid.io");
    assert.deepEqual(f.calls[0].body, { value: HASH });
  });
  test("accepts an overpayment and decimal prices", async () => {
    const f = mockFetch({ "/walletsolidity/gettransactioninfobyid": info({ log: [log({ amount: 9_990000n })] }) });
    assert.equal((await verifyTron(HASH, opts(f, { minUsdt: 9.99 }))).amount, "9.99");
    const g = mockFetch({ "/walletsolidity/gettransactioninfobyid": info({ log: [log({ amount: 25_000000n })] }) });
    assert.equal((await verifyTron(HASH, opts(g))).amount, "25");
  });
  test("rejects an underpayment with the received amount in the message", async () => {
    const f = mockFetch({ "/walletsolidity/gettransactioninfobyid": info({ log: [log({ amount: 9_500000n })] }) });
    await assert.rejects(verifyTron(HASH, opts(f)), (e) => e.code === "AMOUNT_TOO_LOW" && /9\.5 USDT/.test(e.message));
  });
  test("rejects USDT sent to someone else", async () => {
    const f = mockFetch({ "/walletsolidity/gettransactioninfobyid": info({ log: [log({ to: OTHER_HEX })] }) });
    await rejectsCode(verifyTron(HASH, opts(f)), "WRONG_RECIPIENT");
  });
  test("rejects a fake/other token sent to us", async () => {
    const f = mockFetch({ "/walletsolidity/gettransactioninfobyid": info({ log: [log({ token: OTHER_HEX })] }) });
    await assert.rejects(verifyTron(HASH, opts(f)), (e) => e.code === "NO_USDT_TRANSFER" && /different token/.test(e.message));
  });
  test("rejects a plain TRX transfer (no receipt result, no logs)", async () => {
    const f = mockFetch({ "/walletsolidity/gettransactioninfobyid": info({ receipt: { net_usage: 268 }, log: undefined }) });
    await rejectsCode(verifyTron(HASH, opts(f)), "NO_USDT_TRANSFER");
  });
  test("rejects a failed (reverted) transaction", async () => {
    const f = mockFetch({ "/walletsolidity/gettransactioninfobyid": info({ receipt: { result: "REVERT" }, log: [] }) });
    await rejectsCode(verifyTron(HASH, opts(f)), "TX_FAILED");
  });
  test("rejects a transaction older than maxAgeHours", async () => {
    const f = mockFetch({ "/walletsolidity/gettransactioninfobyid": info({ blockTimeStamp: NOW - 73 * HOUR }) });
    await rejectsCode(verifyTron(HASH, opts(f)), "TOO_OLD");
    const g = mockFetch({ "/walletsolidity/gettransactioninfobyid": info({ blockTimeStamp: NOW - 2 * HOUR }) });
    await rejectsCode(verifyTron(HASH, opts(g, { maxAgeHours: 1 })), "TOO_OLD");
  });
  test("reports PENDING when the tx is in a block but not solidified", async () => {
    const f = mockFetch({ "/walletsolidity/gettransactioninfobyid": {}, "/wallet/gettransactioninfobyid": { id: HASH } });
    await assert.rejects(verifyTron(HASH, opts(f)), (e) => e.code === "PENDING" && e.status === 409);
  });
  test("reports PENDING when the tx is broadcast but not in a block", async () => {
    const f = mockFetch({ "/walletsolidity/gettransactioninfobyid": {}, "/wallet/gettransactioninfobyid": {}, "/wallet/gettransactionbyid": { txID: HASH } });
    await rejectsCode(verifyTron(HASH, opts(f)), "PENDING");
  });
  test("reports NOT_FOUND for an unknown hash", async () => {
    const f = mockFetch({});
    await assert.rejects(verifyTron(HASH, opts(f)), (e) => e.code === "NOT_FOUND" && e.status === 404);
  });
  test("falls back to the second API when TronGrid fails", async () => {
    const f = mockFetch({ "/walletsolidity/gettransactioninfobyid": (u) => (u.host === "api.trongrid.io" ? { status: 429 } : info()) });
    assert.equal((await verifyTron(HASH, opts(f))).ok, true);
    assert.deepEqual(f.calls.map((c) => c.host), ["api.trongrid.io", "tron-rpc.publicnode.com"]);
  });
  test("reports CHAIN_UNAVAILABLE (503) when every API is down", async () => {
    const f = mockFetch({ "/walletsolidity/gettransactioninfobyid": new Error("ECONNRESET") });
    await assert.rejects(verifyTron(HASH, opts(f)), (e) => e.code === "CHAIN_UNAVAILABLE" && e.status === 503);
  });
  test("rejects a malformed hash without calling the network", async () => {
    const f = mockFetch({});
    await rejectsCode(verifyTron("not-a-hash", opts(f)), "BAD_HASH");
    assert.equal(f.calls.length, 0);
  });
});

// ---------- config ----------
const ENV = { RECEIVER_TRC20: RECEIVER, PRICE_USDT: "10", DOWNLOAD_URL: "https://files.example.com/book.pdf", PRODUCT_NAME: "Test Ebook" };

describe("readConfig", () => {
  test("reads a valid env with defaults", () => {
    assert.deepEqual(readConfig(ENV), { receiver: RECEIVER, price: 10, downloadUrl: ENV.DOWNLOAD_URL, productName: "Test Ebook", maxAgeHours: 72 });
    assert.equal(readConfig({ ...ENV, PRODUCT_NAME: "", MAX_AGE_HOURS: "24" }).productName, "Digital download");
    assert.equal(readConfig({ ...ENV, MAX_AGE_HOURS: "24" }).maxAgeHours, 24);
  });
  test("lists every problem in a bad env", () => {
    assert.throws(() => readConfig({}), (e) => e instanceof ConfigError && /RECEIVER_TRC20/.test(e.message) && /PRICE_USDT/.test(e.message) && /DOWNLOAD_URL/.test(e.message));
    assert.throws(() => readConfig({ ...ENV, RECEIVER_TRC20: "0xabc" }), /valid Tron address/);
    assert.throws(() => readConfig({ ...ENV, PRICE_USDT: "-1" }), /positive/);
    assert.throws(() => readConfig({ ...ENV, PRICE_USDT: "abc" }), /positive/);
    assert.throws(() => readConfig({ ...ENV, DOWNLOAD_URL: "not a url" }), /DOWNLOAD_URL/);
    assert.throws(() => readConfig({ ...ENV, MAX_AGE_HOURS: "0" }), /MAX_AGE_HOURS/);
  });
  test("publicConfig never exposes the download URL", () => {
    const p = publicConfig(readConfig(ENV));
    assert.equal(JSON.stringify(p).includes("files.example.com"), false);
    assert.equal(p.receiver, RECEIVER);
    assert.equal(p.priceUsdt, 10);
  });
});

// ---------- functions ----------
const post = (body) => new Request("https://shop.example/api/verify", { method: "POST", headers: { "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) });

describe("verify function", () => {
  test("returns the download URL for a valid payment", async () => {
    const f = mockFetch({ "/walletsolidity/gettransactioninfobyid": info() });
    const res = await handleVerify(post({ txHash: HASH }), { env: ENV, fetchImpl: f, now: NOW });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    const j = await res.json();
    assert.equal(j.ok, true);
    assert.equal(j.downloadUrl, ENV.DOWNLOAD_URL);
    assert.equal(j.amount, "10");
  });
  test("uses PRICE_USDT from env as the minimum", async () => {
    const f = mockFetch({ "/walletsolidity/gettransactioninfobyid": info() });
    const res = await handleVerify(post({ txHash: HASH }), { env: { ...ENV, PRICE_USDT: "12" }, fetchImpl: f, now: NOW });
    const j = await res.json();
    assert.equal(res.status, 400);
    assert.equal(j.code, "AMOUNT_TOO_LOW");
    assert.equal("downloadUrl" in j, false);
  });
  test("passes verification errors through with their status and no download URL", async () => {
    const f = mockFetch({});
    const res = await handleVerify(post({ txHash: HASH }), { env: ENV, fetchImpl: f, now: NOW });
    assert.equal(res.status, 404);
    const j = await res.json();
    assert.equal(j.code, "NOT_FOUND");
    assert.equal(JSON.stringify(j).includes("files.example.com"), false);
  });
  test("rejects non-POST, bad JSON and a bad hash", async () => {
    assert.equal((await handleVerify(new Request("https://shop.example/api/verify"), { env: ENV })).status, 405);
    assert.equal((await handleVerify(post("{oops"), { env: ENV })).status, 400);
    const r = await handleVerify(post({ txHash: "123" }), { env: ENV, fetchImpl: mockFetch({}) });
    assert.equal((await r.json()).code, "BAD_HASH");
  });
  test("returns CONFIG (500) when env is missing", async () => {
    const res = await handleVerify(post({ txHash: HASH }), { env: {}, fetchImpl: mockFetch({}) });
    assert.equal(res.status, 500);
    assert.equal((await res.json()).code, "CONFIG");
  });
});

describe("config function", () => {
  test("serves public product info only", async () => {
    const res = handleConfig(new Request("https://shop.example/api/config"), { env: ENV });
    assert.equal(res.status, 200);
    const j = await res.json();
    assert.deepEqual(j, { ok: true, productName: "Test Ebook", priceUsdt: 10, receiver: RECEIVER, network: "TRC20 (Tron)", maxAgeHours: 72 });
  });
  test("reports a missing config", async () => {
    const res = handleConfig(new Request("https://shop.example/api/config"), { env: {} });
    assert.equal(res.status, 500);
    assert.equal((await res.json()).ok, false);
  });
});
