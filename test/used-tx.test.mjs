// Tests for single-use transaction hashes (lib/used-tx.mjs). No network, no dependencies.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { claimTx, memoryStore, usedTxKey } from "../lib/used-tx.mjs";

const H = "ef".repeat(32);
const T0 = Date.UTC(2026, 11, 7, 0, 0, 0);
const code = (c) => (e) => e.code === c;

describe("claimTx", () => {
  test("normalises the key", () => {
    assert.equal(usedTxKey("0x" + H.toUpperCase()), "tron-" + H);
  });
  test("first use, re-download window, then refused", async () => {
    const store = memoryStore();
    assert.deepEqual(await claimTx({ store, txHash: H, now: T0 }), { firstUse: true, firstUsed: T0 });
    assert.deepEqual(await claimTx({ store, txHash: H, now: T0 + 29 * 60_000 }), { firstUse: false, firstUsed: T0 });
    await assert.rejects(claimTx({ store, txHash: H, now: T0 + 31 * 60_000 }), code("USED_HASH"));
  });
  test("two concurrent claims: exactly one is the first use", async () => {
    const store = memoryStore();
    const [a, b] = await Promise.all([claimTx({ store, txHash: H, now: T0 }), claimTx({ store, txHash: H, now: T0 })]);
    assert.equal([a.firstUse, b.firstUse].filter(Boolean).length, 1);
  });
  test("fails closed when the store errors or the record is unreadable", async () => {
    await assert.rejects(claimTx({ store: { setJSON: async () => { throw new Error("x"); } }, txHash: H }), code("SERVICE_DOWN"));
    const weird = { setJSON: async () => ({ modified: false }), get: async () => null };
    await assert.rejects(claimTx({ store: weird, txHash: H }), code("SERVICE_DOWN"));
  });
});
