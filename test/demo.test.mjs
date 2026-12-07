// Offline tests for the Cloudflare Pages adapter, demo mode and the demo page helper.
// Run: npm test   (Node 18+ built-in test runner, no dependencies, no network)
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { TRANSFER_TOPIC, tronToHex20 } from "../lib/verify.mjs";
import { USDT_TRC20_CONTRACT } from "../lib/config.mjs";
import { isDemoMode, demoInfo } from "../lib/demo.mjs";
import { pagesEnv, pagesConfig, pagesVerify, pagesStore } from "../lib/pages-adapter.mjs";
import { memoryStore } from "../lib/used-tx.mjs";
import { onRequest as onConfig } from "../functions/api/config.js";
import { onRequest as onVerify } from "../functions/api/verify.js";
import { handleConfig } from "../netlify/functions/config.mjs";
import "../public/demo.js"; // defines globalThis.UsdtDemo

const RECEIVER = "TJTKCzQpsG19CSMYF9TPtxz6wSHPSyeKfa"; // the demo receiver (a public exchange wallet)
const OTHER = "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t";
const NOW = Date.UTC(2026, 11, 6, 12, 0, 0);
const HASH = "cd".repeat(32);
const ORIGIN = "https://usdt-pay-button-demo.pages.dev";
const ENV = { DEMO_MODE: "1", RECEIVER_TRC20: RECEIVER, PRICE_USDT: "1", FILE_URL: "/demo-download.txt", PRODUCT_NAME: "Demo", DEMO_RECEIVER_LABEL: "a public Binance hot wallet" };
const pad = (hex) => hex.padStart(64, "0");

const info = (amount = 2_500000n, to = RECEIVER) => ({
  id: HASH, blockNumber: 1, blockTimeStamp: NOW - 10 * 60_000, receipt: { result: "SUCCESS" },
  log: [{ address: tronToHex20(USDT_TRC20_CONTRACT), topics: [TRANSFER_TOPIC, pad("22".repeat(20)), pad(tronToHex20(to))], data: pad(amount.toString(16)) }],
});
function mockFetch(routes) {
  return async (url) => {
    const h = routes[new URL(url).pathname];
    return new Response(JSON.stringify(h ?? {}), { status: 200, headers: { "content-type": "application/json" } });
  };
}
const ctx = (path, { method = "GET", body, env = ENV } = {}) => ({
  request: new Request(ORIGIN + path, body === undefined ? { method } : { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  env: { ...env, ASSETS: { async fetch(req) { return new URL(req.url).pathname === "/demo-download.txt" ? new Response("sample file") : new Response("nf", { status: 404 }); } } },
});

describe("demo mode flag", () => {
  test("is off unless DEMO_MODE is 1/true/yes", () => {
    assert.equal(isDemoMode({}), false);
    assert.equal(isDemoMode({ DEMO_MODE: "0" }), false);
    assert.equal(isDemoMode({ DEMO_MODE: "1" }), true);
    assert.equal(isDemoMode({ DEMO_MODE: "TRUE" }), true);
    assert.equal(demoInfo({}), null);
    assert.deepEqual(demoInfo({ DEMO_MODE: "1" }), { receiverLabel: "a public exchange wallet" });
  });
  test("the Netlify config function adds demo info only in demo mode", async () => {
    const env = { ...ENV, FILE_URL: "https://files.example.com/x.txt" };
    const on = await handleConfig(new Request("https://x/api/config"), { env }).json();
    assert.deepEqual(on.demo, { receiverLabel: "a public Binance hot wallet" });
    const off = await handleConfig(new Request("https://x/api/config"), { env: { ...env, DEMO_MODE: "" } }).json();
    assert.equal("demo" in off, false);
    assert.equal(JSON.stringify(on).includes("files.example.com"), false);
  });
});

describe("Cloudflare Pages adapter", () => {
  test("pagesEnv keeps string vars, drops bindings, resolves a relative FILE_URL", () => {
    const e = pagesEnv({ ...ENV, ASSETS: {} }, new Request(ORIGIN + "/api/verify"));
    assert.equal(e.ASSETS, undefined);
    assert.equal(e.FILE_URL, ORIGIN + "/demo-download.txt");
    assert.equal(pagesEnv({ FILE_URL: "https://cdn.example/f.zip" }, new Request(ORIGIN)).FILE_URL, "https://cdn.example/f.zip");
    assert.equal(pagesEnv({ FILE_URL: "//evil.example/f" }, new Request(ORIGIN)).FILE_URL, "//evil.example/f");
  });
  test("GET /api/config serves public info plus the demo banner info, never the file location", async () => {
    const res = await onConfig(ctx("/api/config"));
    assert.equal(res.status, 200);
    const j = await res.json();
    assert.equal(j.ok, true);
    assert.equal(j.receiver, RECEIVER);
    assert.equal(j.priceUsdt, 1);
    assert.deepEqual(j.demo, { receiverLabel: "a public Binance hot wallet" });
    assert.equal(JSON.stringify(j).includes("demo-download"), false);
    assert.equal((await pagesConfig(ctx("/api/config", { env: {} }))).status, 500);
  });
  test("POST /api/verify passes a real-shaped transfer and returns the sample file itself", async () => {
    const res = await pagesVerify(ctx("/api/verify", { method: "POST", body: { txHash: HASH } }),
      { fetchImpl: mockFetch({ "/walletsolidity/gettransactioninfobyid": info() }), now: NOW, store: memoryStore() });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("x-verified-amount"), "2.5");
    assert.equal(res.headers.get("content-disposition"), 'attachment; filename="demo-download.txt"');
    assert.equal(await res.text(), "sample file");
  });
  test("the same hash is refused after the re-download window, on Pages too", async () => {
    const store = memoryStore();
    const go = (now) => pagesVerify(ctx("/api/verify", { method: "POST", body: { txHash: HASH } }),
      { fetchImpl: mockFetch({ "/walletsolidity/gettransactioninfobyid": info() }), now, store });
    assert.equal((await go(NOW)).status, 200);
    const late = await go(NOW + 31 * 60_000);
    assert.equal(late.status, 409);
    assert.equal((await late.json()).code, "USED_HASH");
  });
  test("pagesStore: memory in demo mode, KV when bound, fails closed when neither", async () => {
    assert.equal(pagesStore({ DEMO_MODE: "1" }), pagesStore({ DEMO_MODE: "1" }));
    const m = new Map();
    const kv = pagesStore({ USED_TX: { get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); } } });
    assert.deepEqual(await kv.setJSON("k", { firstUsed: 1 }, { onlyIfNew: true }), { modified: true });
    assert.deepEqual(await kv.setJSON("k", { firstUsed: 2 }, { onlyIfNew: true }), { modified: false });
    assert.deepEqual(await kv.get("k"), { firstUsed: 1 });
    const none = await pagesVerify(ctx("/api/verify", { method: "POST", body: { txHash: HASH }, env: { ...ENV, DEMO_MODE: "" } }),
      { fetchImpl: mockFetch({ "/walletsolidity/gettransactioninfobyid": info() }), now: NOW });
    assert.equal(none.status, 503);
    assert.equal((await none.json()).code, "SERVICE_DOWN");
  });
  test("POST /api/verify gives plain-English errors (wrong recipient, not found, bad hash)", async () => {
    const wrong = await (await pagesVerify(ctx("/api/verify", { method: "POST", body: { txHash: HASH } }),
      { fetchImpl: mockFetch({ "/walletsolidity/gettransactioninfobyid": info(5_000000n, OTHER) }), now: NOW })).json();
    assert.equal(wrong.code, "WRONG_RECIPIENT");
    assert.match(wrong.error, /not sent to the payment address/);
    const nf = await pagesVerify(ctx("/api/verify", { method: "POST", body: { txHash: HASH } }), { fetchImpl: mockFetch({}), now: NOW });
    assert.equal(nf.status, 404);
    assert.equal((await nf.json()).code, "NOT_FOUND");
    const bad = await (await onVerify(ctx("/api/verify", { method: "POST", body: { txHash: "nope" } }))).json();
    assert.equal(bad.code, "BAD_HASH");
  });
  test("non-POST on /api/verify is a 405", async () => {
    assert.equal((await onVerify(ctx("/api/verify"))).status, 405);
  });
});

describe("demo page helper (public/demo.js)", () => {
  const { pickDemoTx, recentTransfersUrl, findRecentDemoTx, USDT } = globalThis.UsdtDemo;
  const item = (over = {}) => ({ transaction_id: "ab".repeat(32), token_info: { address: USDT, decimals: 6 }, block_timestamp: NOW - 5 * 60_000, from: OTHER, to: RECEIVER, type: "Transfer", value: "82000000", ...over });

  test("uses the official USDT contract", () => assert.equal(USDT, USDT_TRC20_CONTRACT));
  test("picks the newest confirmed USDT transfer to the receiver worth at least the price", () => {
    const items = [
      item({ transaction_id: "01".repeat(32), block_timestamp: NOW - 20 * 60_000 }),
      item({ transaction_id: "02".repeat(32), block_timestamp: NOW - 3 * 60_000 }),
      item({ transaction_id: "03".repeat(32), block_timestamp: NOW - 2 * 60_000, value: "999999" }),   // below 1 USDT
      item({ transaction_id: "04".repeat(32), block_timestamp: NOW - 2 * 60_000, to: OTHER }),         // other recipient
      item({ transaction_id: "05".repeat(32), block_timestamp: NOW - 2 * 60_000, token_info: { address: "TXLAQ63Xg1NAzckPwKHvzw7CSEmLMEqcdj" } }), // other token
      item({ transaction_id: "06".repeat(32), block_timestamp: NOW - 10_000 }),                         // too fresh
    ];
    assert.equal(pickDemoTx(items, { receiver: RECEIVER, priceUsdt: 1, now: NOW }).transaction_id, "02".repeat(32));
    assert.equal(pickDemoTx([], { receiver: RECEIVER, priceUsdt: 1, now: NOW }), null);
    assert.equal(pickDemoTx([item({ value: "5" })], { receiver: RECEIVER, priceUsdt: 1, now: NOW }), null);
  });
  test("builds a confirmed-only, newest-first TronGrid query for USDT", () => {
    const u = new URL(recentTransfersUrl(RECEIVER, NOW));
    assert.equal(u.origin, "https://api.trongrid.io");
    assert.equal(u.pathname, `/v1/accounts/${RECEIVER}/transactions/trc20`);
    assert.equal(u.searchParams.get("only_confirmed"), "true");
    assert.equal(u.searchParams.get("only_to"), "true");
    assert.equal(u.searchParams.get("contract_address"), USDT);
    assert.equal(u.searchParams.get("order_by"), "block_timestamp,desc");
  });
  test("retries once when TronGrid is rate-limited", async () => {
    let n = 0;
    const f = async () => (++n === 1
      ? new Response(JSON.stringify({ Error: "request credit rate exceeded" }), { status: 200 })
      : new Response(JSON.stringify({ data: [item()], success: true }), { status: 200 }));
    const t = await findRecentDemoTx({ receiver: RECEIVER, priceUsdt: 1, fetchImpl: f, now: NOW, wait: async () => {} });
    assert.equal(n, 2);
    assert.equal(t.transaction_id, "ab".repeat(32));
  });
});

describe("demo site files", () => {
  test("the page loads demo.js and has the banner and both buttons", () => {
    const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
    assert.match(html, /Live demo, no payment needed/);
    assert.match(html, /not the seller/);
    assert.match(html, /id="fill"/);
    assert.match(html, /id="fail"/);
    assert.ok(html.indexOf("/demo.js") < html.indexOf("/app.js"));
  });
  test("CSP lets the browser reach TronGrid on both hosts", () => {
    assert.match(readFileSync(new URL("../public/_headers", import.meta.url), "utf8"), /connect-src 'self' https:\/\/api\.trongrid\.io/);
    assert.match(readFileSync(new URL("../netlify.toml", import.meta.url), "utf8"), /connect-src 'self' https:\/\/api\.trongrid\.io/);
  });
});
