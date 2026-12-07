// Product page logic: load public config, copy address, verify the tx hash, then save the file the server returns.
(() => {
  const $ = (id) => document.getElementById(id);
  const status = (msg, cls = "") => { const s = $("status"); s.className = cls; s.textContent = msg; return s; };

  fetch("/api/config").then((r) => r.json()).then((c) => {
    if (!c.ok) { status(c.error || "This shop is not configured yet.", "err"); $("submit").disabled = true; return; }
    $("name").textContent = c.productName;
    document.title = `${c.productName} · ${c.priceUsdt} USDT`;
    $("price").textContent = c.priceUsdt;
    document.querySelectorAll(".p2").forEach((el) => { el.textContent = c.priceUsdt; });
    $("addr").textContent = c.receiver;
    if (c.demo) setupDemo(c);
  }).catch(() => status("Couldn't load the product info. Please reload the page.", "err"));

  // ---------- live demo only (DEMO_MODE=1 on the server) ----------
  function setupDemo(c) {
    $("demo").hidden = false;
    $("demo-label").textContent = c.demo.receiverLabel || "a public exchange wallet";
    $("addr-label").textContent = "Demo receiver (public address, not the seller)";
    $("copy").hidden = true; // nobody should pay this address
    $("fill").addEventListener("click", async () => {
      const btn = $("fill");
      btn.disabled = true;
      status("Looking for a recent USDT transfer to the demo address on TronGrid…");
      try {
        const t = await window.UsdtDemo.findRecentDemoTx({ receiver: c.receiver, priceUsdt: c.priceUsdt });
        if (!t) { status("No suitable transfer in the last few hours right now. Please try again in a minute.", "err"); return; }
        $("tx").value = t.transaction_id;
        const mins = Math.max(1, Math.round((Date.now() - Number(t.block_timestamp)) / 60000));
        status(`Filled a real transfer of ${Number(t.value) / 1e6} USDT to the demo address, about ${mins} min ago. Now press "Verify & download".`, "ok");
      } catch {
        status("TronGrid (the public Tron API) is busy right now. Wait a few seconds and press the button again.", "err");
      } finally { btn.disabled = false; }
    });
    $("fail").addEventListener("click", () => {
      const r = new Uint8Array(32); crypto.getRandomValues(r);
      $("tx").value = Array.from(r, (b) => b.toString(16).padStart(2, "0")).join("");
      status('Filled a random hash that is not a real transaction. Press "Verify & download" to see the error.');
    });
  }

  $("copy").addEventListener("click", async () => {
    const text = $("addr").textContent.trim();
    try { await navigator.clipboard.writeText(text); }
    catch {
      const r = document.createRange(); r.selectNodeContents($("addr"));
      const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); document.execCommand("copy");
    }
    $("copy").textContent = "Copied";
    setTimeout(() => { $("copy").textContent = "Copy"; }, 1500);
  });

  $("form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const txHash = $("tx").value.trim();
    if (!/^(0x)?[0-9a-fA-F]{64}$/.test(txHash)) { status("A Tron transaction hash is 64 hexadecimal characters (0-9, a-f).", "err"); return; }
    $("submit").disabled = true;
    status("Checking the Tron blockchain…");
    try {
      const r = await fetch("/api/verify", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ txHash }) });
      if (!r.ok || (r.headers.get("content-type") || "").includes("application/json")) {
        const j = await r.json().catch(() => ({ ok: false, error: "Unexpected server response. Please try again." }));
        status(j.error || "Verification failed.", "err");
        return;
      }
      // The server sends the file itself: there is no download link to share.
      const blob = await r.blob();
      const name = ((r.headers.get("content-disposition") || "").match(/filename="([^"]+)"/) || [])[1] || "download";
      const amount = r.headers.get("x-verified-amount");
      const mins = r.headers.get("x-redownload-minutes") || "30";
      const url = URL.createObjectURL(blob);
      const save = () => { const a = document.createElement("a"); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove(); };
      save();
      const s = status(`Payment${amount ? ` of ${amount} USDT` : ""} confirmed and your file (${name}) is downloading. Save it now: this payment can be used again only for the next ${mins} minutes. If nothing downloaded, `, "ok");
      const a = document.createElement("a");
      a.href = "#"; a.textContent = "click here to save it";
      a.addEventListener("click", (e) => { e.preventDefault(); save(); });
      s.appendChild(a); s.appendChild(document.createTextNode("."));
    } catch {
      status("Network error. Check your connection and try again.", "err");
    } finally {
      $("submit").disabled = false;
    }
  });
})();
