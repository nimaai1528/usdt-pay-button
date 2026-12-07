// Tests for the TRC20 verification, the config reader and both Netlify functions, with mocked fetch.
// Run: npm test   (Node 18+ built-in test runner, no dependencies, no network)
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { verifyTron, tronToHex20, formatUnits, normalizeHash, sumTransfers, TRANSFER_TOPIC, VerifyError } from "../lib/verify.mjs";
import { readConfig, publicConfig, ConfigError, USDT_TRC20_CONTRACT } from "../lib/config.mjs";
import { handleVerify } from "../netlify/functions/verify.mjs";
import { memoryStore } from "../lib/used-tx.mjs";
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
const ENV = { RECEIVER_TRC20: RECEIVER, PRICE_USDT: "10", FILE_URL: "https://files.example.com/secret/book.pdf", PRODUCT_NAME: "Test Ebook" };
const FILE_BYTES = new TextEncoder().encode("%PDF-test-file");
const fileFetch = async () => new Response(FILE_BYTES, { status: 200 });

describe("readConfig", () => {
  test("reads a valid env with defaults", () => {
    assert.deepEqual(readConfig(ENV), { receiver: RECEIVER, price: 10, filePath: "", fileUrl: ENV.FILE_URL, fileName: "book.pdf", productName: "Test Ebook", maxAgeHours: 72, redownloadMinutes: 30 });
    assert.equal(readConfig({ ...ENV, FILE_NAME: "My Book.pdf" }).fileName, "My Book.pdf");
    assert.equal(readConfig({ ...ENV, REDOWNLOAD_MINUTES: "0" }).redownloadMinutes, 0);
    assert.equal(readConfig({ ...ENV, PRODUCT_NAME: "", MAX_AGE_HOURS: "24" }).productName, "Digital download");
    assert.equal(readConfig({ ...ENV, MAX_AGE_HOURS: "24" }).maxAgeHours, 24);
  });
  test("tells v1 users that DOWNLOAD_URL is replaced by FILE_URL", () => {
    assert.throws(() => readConfig({ RECEIVER_TRC20: RECEIVER, PRICE_USDT: "10", DOWNLOAD_URL: "https://x.example/f.zip" }), /DOWNLOAD_URL is no longer used.*FILE_URL/);
  });
  test("lists every problem in a bad env", () => {
    assert.throws(() => readConfig({}), (e) => e instanceof ConfigError && /RECEIVER_TRC20/.test(e.message) && /PRICE_USDT/.test(e.message) && /FILE_PATH or FILE_URL/.test(e.message));
    assert.throws(() => readConfig({ ...ENV, RECEIVER_TRC20: "0xabc" }), /valid Tron address/);
    assert.throws(() => readConfig({ ...ENV, PRICE_USDT: "-1" }), /positive/);
    assert.throws(() => readConfig({ ...ENV, PRICE_USDT: "abc" }), /positive/);
    assert.throws(() => readConfig({ ...ENV, FILE_URL: "not a url" }), /FILE_URL must be/);
    assert.throws(() => readConfig({ ...ENV, FILE_PATH: "private/x.zip" }), /only one of FILE_PATH or FILE_URL/);
    assert.throws(() => readConfig({ ...ENV, FILE_URL: "", FILE_PATH: "../etc/passwd" }), /must not contain/);
    assert.throws(() => readConfig({ ...ENV, REDOWNLOAD_MINUTES: "-1" }), /REDOWNLOAD_MINUTES/);
    assert.throws(() => readConfig({ ...ENV, MAX_AGE_HOURS: "0" }), /MAX_AGE_HOURS/);
  });
  test("publicConfig never exposes the file location", () => {
    const p = publicConfig(readConfig(ENV));
    assert.equal(JSON.stringify(p).includes("files.example.com"), false);
    assert.equal(p.receiver, RECEIVER);
    assert.equal(p.priceUsdt, 10);
  });
});

// ---------- functions ----------
const post = (body) => new Request("https://shop.example/api/verify", { method: "POST", headers: { "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) });

describe("verify function", () => {
  const run = (body, over = {}) => handleVerify(post(body), { env: ENV, fetchImpl: mockFetch({ "/walletsolidity/gettransactioninfobyid": info() }), fileFetch, store: memoryStore(), now: NOW, ...over });

  test("returns the file itself (no link) for a valid payment", async () => {
    const res = await run({ txHash: HASH });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(res.headers.get("content-disposition"), 'attachment; filename="book.pdf"');
    assert.equal(res.headers.get("x-verified-amount"), "10");
    const buf = new Uint8Array(await res.arrayBuffer());
    assert.deepEqual(buf, FILE_BYTES);
    for (const [, v] of res.headers) assert.equal(v.includes("files.example.com"), false);
  });
  test("a transaction hash is single-use: a re-download only inside REDOWNLOAD_MINUTES", async () => {
    const store = memoryStore();
    assert.equal((await run({ txHash: HASH }, { store })).status, 200);
    assert.equal((await run({ txHash: "0x" + HASH.toUpperCase() }, { store, now: NOW + 10 * 60_000 })).status, 200);
    const late = await run({ txHash: HASH }, { store, now: NOW + 31 * 60_000 });
    assert.equal(late.status, 409);
    assert.equal((await late.json()).code, "USED_HASH");
  });
  test("REDOWNLOAD_MINUTES=0 means strictly one download", async () => {
    const store = memoryStore();
    const env = { ...ENV, REDOWNLOAD_MINUTES: "0" };
    assert.equal((await run({ txHash: HASH }, { store, env })).status, 200);
    const again = await run({ txHash: HASH }, { store, env, now: NOW + 1000 });
    assert.equal((await again.json()).code, "USED_HASH");
  });
  test("fails closed (503, no file) when the used-hash store is down", async () => {
    const broken = { setJSON: async () => { throw new Error("blobs down"); }, get: async () => null };
    const res = await run({ txHash: HASH }, { store: broken });
    assert.equal(res.status, 503);
    assert.equal((await res.json()).code, "SERVICE_DOWN");
  });
  test("a file that can't be loaded doesn't burn the payment", async () => {
    const store = memoryStore();
    const bad = await run({ txHash: HASH }, { store, fileFetch: async () => new Response("no", { status: 404 }) });
    assert.equal(bad.status, 503);
    const j = await bad.json();
    assert.equal(j.code, "FILE_UNAVAILABLE");
    assert.equal(JSON.stringify(j).includes("files.example.com"), false);
    assert.equal((await run({ txHash: HASH }, { store, now: NOW + 2 * 3600_000 })).status, 200);
  });
  test("serves a bundled FILE_PATH", async () => {
    const env = { ...ENV, FILE_URL: "", FILE_PATH: "private/README.txt" };
    const res = await run({ txHash: HASH }, { env });
    assert.equal(res.status, 200);
    assert.match(await res.text(), /bundled into the Netlify function/);
  });
  test("uses PRICE_USDT from env as the minimum", async () => {
    const res = await run({ txHash: HASH }, { env: { ...ENV, PRICE_USDT: "12" } });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).code, "AMOUNT_TOO_LOW");
  });
  test("a rejected payment never claims the hash", async () => {
    const store = memoryStore();
    await run({ txHash: HASH }, { store, env: { ...ENV, PRICE_USDT: "12" } });
    assert.equal(await store.get("tron-" + HASH), null);
  });
  test("passes verification errors through with their status", async () => {
    const res = await run({ txHash: HASH }, { fetchImpl: mockFetch({}) });
    assert.equal(res.status, 404);
    const j = await res.json();
    assert.equal(j.code, "NOT_FOUND");
    assert.equal(JSON.stringify(j).includes("files.example.com"), false);
  });
  test("rejects non-POST, bad JSON and a bad hash", async () => {
    assert.equal((await handleVerify(new Request("https://shop.example/api/verify"), { env: ENV })).status, 405);
    assert.equal((await handleVerify(post("{oops"), { env: ENV })).status, 400);
    const r = await run({ txHash: "123" }, { fetchImpl: mockFetch({}) });
    assert.equal((await r.json()).code, "BAD_HASH");
  });
  test("returns CONFIG (500) when env is missing", async () => {
    const res = await run({ txHash: HASH }, { env: {} });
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
