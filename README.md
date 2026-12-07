# USDT Pay Button

Sell **one digital file** for **USDT on TRC20 (Tron)**, with the payment checked **on-chain**, on a site you can host **for free on Netlify**. No payment processor, no account with a crypto gateway, no API keys, no database to run (used payments are recorded in Netlify Blobs, which is free and needs no setup).

**[Live demo](https://usdt-pay-button-demo.pages.dev/)**: try the whole flow without paying (it checks a real, recent USDT transfer to a public exchange wallet; demo code on the [`demo` branch](https://github.com/nimaai1528/usdt-pay-button/tree/demo)).

Free and open source (MIT). It's the lite version of the [USDT Paywall Store Kit](https://nimaco.biz.id/p/usdt-paywall-store-kit/).

## What it does

1. Your buyer opens a single product page showing the product name, the price in USDT and your TRC20 address (with a copy button).
2. They send USDT from any wallet or exchange, then paste the transaction hash (TXID) into the form.
3. A Netlify Function asks the public Tron API (TronGrid, with PublicNode as a fallback, no key needed) about that transaction and checks that:
   - it is **confirmed** (solidified, so it can't be reversed),
   - it **succeeded** on-chain,
   - it contains a transfer of **official USDT** (contract `TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t`, so fake tokens don't count),
   - the USDT went **to your address**,
   - the amount received is **at least your price** (several transfers to you in one transaction are added up),
   - it is **no older than `MAX_AGE_HOURS`** (72 by default).
4. If all checks pass, the function **sends the file itself** (there is no download link to copy or share), and records the transaction hash as used. The same hash can download again only for `REDOWNLOAD_MINUTES` (30 by default) so a buyer can retry a failed download; after that it is refused, so one payment can't be passed around.
5. If a check fails, the buyer gets a plain-English reason ("not confirmed yet, wait a minute", "sent to a different address", "you sent 9.5 USDT but the price is 10", etc.).

The money goes straight from the buyer to your wallet. This code never holds funds or private keys.

## This branch: the live demo (Cloudflare Pages)

The `demo` branch runs the public live demo on Cloudflare Pages, so anyone can try the flow **without paying**:

- `DEMO_MODE=1` shows a "Live demo, no payment needed" banner and a **Fill a real recent transaction** button. The button asks the public TronGrid API (from your browser) for a recent, confirmed USDT TRC20 transfer to the demo receiver and fills in its TXID. The normal, unchanged on-chain check then runs and the function sends you a sample file (`public/demo-download.txt`). Using the same TXID again after the 30-minute re-download window is refused.
- The demo receiver is a **public, very busy Binance hot wallet**, not the seller and not us. Don't send anything to it. In real use, `RECEIVER_TRC20` is your own wallet.
- Paste any other hash (or press **Try one that fails**) to see the plain-English error a buyer would get.

Cloudflare Pages support: `functions/api/config.js` and `functions/api/verify.js` are thin adapters (`lib/pages-adapter.mjs`) around the same handlers and `lib/verify.mjs` the Netlify functions use. `wrangler.toml` sets the `nodejs_compat` flag and the demo's variables. On Pages, `FILE_URL` may also be a path such as `/file.txt`; it is read on the server from the site's own assets. Netlify Blobs isn't available on Pages, so a real shop there binds a KV namespace as `USED_TX` for single-use hashes (best effort: KV has no atomic write, so Netlify is the stricter host); with no binding, verify refuses to release the file. The demo uses an in-memory store.

## Deploy in 5 steps

1. **Get the code.** Fork or download this repository and put it in your own GitHub account (or keep the folder locally).
2. **Add your file.** Either put it in `private/` (e.g. `private/my-ebook.pdf`) and set `FILE_PATH` to it: it is bundled into the function and never published as a page. **Keep your repository private** if you commit the file there (GitHub private repos are free). Or keep it anywhere with a direct link (S3/R2, Dropbox, Drive...) and set `FILE_URL`: the function fetches it on the server and the address is never sent to buyers.
3. **Create the site on Netlify.** In Netlify: *Add new site → Import an existing project*, pick the repository. No build command is needed; the publish directory (`public`) and functions are read from `netlify.toml`. (Without GitHub, you can deploy the folder with the Netlify CLI: `npx netlify-cli deploy --prod`. Drag-and-drop deploys do not include functions.)
4. **Set the environment variables** in *Site configuration → Environment variables* (see `.env.example`):

   | Variable | Required | Example | Meaning |
   |---|---|---|---|
   | `RECEIVER_TRC20` | yes | `TXyz…` | Your Tron address that receives USDT |
   | `PRICE_USDT` | yes | `9.99` | Minimum amount that must arrive |
   | `FILE_PATH` | one of these two | `private/my-ebook.pdf` | File bundled into the function |
   | `FILE_URL` | one of these two | `https://…/file.zip` | Private address the server fetches (never shown) |
   | `FILE_NAME` | no | `my-ebook.pdf` | File name the buyer gets |
   | `PRODUCT_NAME` | no | `My Ebook` | Name shown on the page |
   | `MAX_AGE_HOURS` | no | `72` | Oldest transaction accepted |
   | `REDOWNLOAD_MINUTES` | no | `30` | Re-download window for the same hash (`0` = strictly once) |

5. **Redeploy and test.** Trigger a redeploy so the functions pick up the variables, open your site, and make a small real payment to yourself (set a low `PRICE_USDT` temporarily) to check the whole flow end to end.

If a variable is missing or wrong, the page says the shop isn't configured and the function logs say exactly which variable to fix.

## Run the tests

```bash
npm test
```

Uses Node's built-in test runner (Node 18+) with a mocked `fetch` and an in-memory store: no network. The tests cover valid payments, under- and overpayment, wrong recipient, fake tokens, plain TRX, failed and pending transactions, old transactions, API fallback and outage, config validation, single-use hashes (including the re-download window and concurrent claims), failing closed when the store is down, and never leaking the file's location.

## Project layout

```
public/index.html            product page (inline CSS)
public/app.js                page logic (load config, copy address, verify, save the file)
netlify/functions/verify.mjs POST /api/verify {txHash} -> the file itself, or { ok:false, code, error }
netlify/functions/config.mjs GET  /api/config -> public product info (never the file location)
lib/verify.mjs               TRC20 verification logic (injectable fetch)
lib/used-tx.mjs              single-use transaction hashes (Netlify Blobs, atomic "only if new" write)
lib/file.mjs                 loads the file from FILE_PATH (bundled) or FILE_URL (server-side)
lib/config.mjs               reads and validates the environment variables
private/                     put a bundled product file here (FILE_PATH)
test/                        tests
```

## Limitations of the free version

Please read these before you sell anything with it:

- **One product per site.** One price, one file. For a second product you deploy a second site.
- **TRC20 only.** USDT on other networks (BEP20, ERC20…), TRX and other tokens can't be verified. Buyers who pay on the wrong network have to contact you.
- **Upgrading from v1:** `DOWNLOAD_URL` is gone. Set `FILE_URL` to the same address (it's now fetched on the server and never shown), or switch to `FILE_PATH`. A site still set up the v1 way says so in its function log.
- **File size.** The file goes through the function, so keep it within your host's function response limits (a few MB is safe; check Netlify's current limits for bigger files).
- **A buyer can still share the file they downloaded.** No paywall can stop that; what's prevented is reusing the payment or a link.
- **No order forms and no alerts.** You aren't notified when someone pays (check your wallet), and you can't collect a buyer's email or details.
- **Public APIs.** Verification relies on the free, keyless TronGrid and PublicNode endpoints. They're rate-limited; if both are down, buyers see "try again in a minute".
- **No refunds or support flow.** Underpayments and mistakes are handled by you, manually.

## Need more? USDT Paywall Store Kit

If you outgrow the free version, the paid [USDT Paywall Store Kit](https://nimaco.biz.id/p/usdt-paywall-store-kit/) is built on the same verification code and adds:

- a multi-product catalogue,
- TRC20 **and** BEP20 (BNB Smart Chain) payments,
- Telegram alerts to the owner for each paid order,
- SEO-friendly product pages,
- order forms for services and custom work,
- an optional done-for-you setup.

The free version stays free and MIT-licensed either way.

## License

[MIT](LICENSE) © 2026 nimaai1528
