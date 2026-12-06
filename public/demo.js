// Live-demo helper (only used when /api/config reports demo mode).
// Finds a real, recent, confirmed official-USDT (TRC20) transfer to the demo receiver, using the
// public TronGrid API directly from the browser, so visitors can try the verification without paying.
(() => {
  const USDT = "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t";
  const API = "https://api.trongrid.io";

  /**
   * From TronGrid's /v1/accounts/{addr}/transactions/trc20 `data` array, pick the newest transfer that
   * is official USDT, sent to `receiver`, worth at least `priceUsdt`, and at least `minAgeMs` old
   * (so it is already solidified when the server checks it). Returns the item or null.
   */
  function pickDemoTx(items, { receiver, priceUsdt, now = Date.now(), minAgeMs = 60_000, maxAgeMs = 48 * 3600_000 } = {}) {
    const minRaw = BigInt(Math.round(Number(priceUsdt) * 1e6));
    const ok = (items || []).filter((t) => {
      try {
        return t && t.to === receiver && t.token_info && t.token_info.address === USDT
          && (t.type === undefined || t.type === "Transfer")
          && /^[0-9a-f]{64}$/i.test(t.transaction_id || "")
          && BigInt(String(t.value)) >= minRaw
          && now - Number(t.block_timestamp) >= minAgeMs
          && now - Number(t.block_timestamp) <= maxAgeMs;
      } catch { return false; }
    });
    ok.sort((a, b) => Number(b.block_timestamp) - Number(a.block_timestamp));
    return ok[0] || null;
  }

  /** URL for the recent incoming USDT transfers of `receiver` (confirmed only, newest first). */
  function recentTransfersUrl(receiver, now = Date.now(), lookbackMs = 6 * 3600_000) {
    const q = new URLSearchParams({
      only_to: "true", only_confirmed: "true", limit: "50", order_by: "block_timestamp,desc",
      contract_address: USDT, min_timestamp: String(now - lookbackMs),
    });
    return `${API}/v1/accounts/${encodeURIComponent(receiver)}/transactions/trc20?${q}`;
  }

  /** Fetch and pick one transfer. Retries once (TronGrid's keyless limit is shared). */
  async function findRecentDemoTx({ receiver, priceUsdt, fetchImpl = fetch, now = Date.now(), wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
    let lastErr;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetchImpl(recentTransfersUrl(receiver, now), { headers: { accept: "application/json" } });
        const j = await res.json();
        if (!res.ok || !Array.isArray(j.data)) throw new Error(j.Error || j.error || `HTTP ${res.status}`);
        return pickDemoTx(j.data, { receiver, priceUsdt, now });
      } catch (e) { lastErr = e; if (attempt === 0) await wait(1500); }
    }
    throw lastErr;
  }

  globalThis.UsdtDemo = { pickDemoTx, recentTransfersUrl, findRecentDemoTx, USDT };
})();
