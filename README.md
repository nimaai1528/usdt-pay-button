# USDT Pay Button

Sell **one digital file** for **USDT on TRC20 (Tron)**, with the payment checked **on-chain**, on a site you can host **for free on Netlify**. No payment processor, no account with a crypto gateway, no API keys, no database.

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
4. If all checks pass, the buyer is sent to your `DOWNLOAD_URL`. If not, they get a plain-English reason ("not confirmed yet, wait a minute", "sent to a different address", "you sent 9.5 USDT but the price is 10", etc.).

The money goes straight from the buyer to your wallet. This code never holds funds or private keys.

## This branch: the live demo (Cloudflare Pages)

The `demo` branch runs the public live demo on Cloudflare Pages, so anyone can try the flow **without paying**:

- `DEMO_MODE=1` shows a "Live demo, no payment needed" banner and a **Fill a real recent transaction** button. The button asks the public TronGrid API (from your browser) for a recent, confirmed USDT TRC20 transfer to the demo receiver and fills in its TXID. The normal, unchanged on-chain check then runs and sends you to a sample file (`public/demo-download.txt`).
- The demo receiver is a **public, very busy Binance hot wallet**, not the seller and not us. Don't send anything to it. In real use, `RECEIVER_TRC20` is your own wallet.
- Paste any other hash (or press **Try one that fails**) to see the plain-English error a buyer would get.

Cloudflare Pages support: `functions/api/config.js` and `functions/api/verify.js` are thin adapters (`lib/pages-adapter.mjs`) around the same handlers and `lib/verify.mjs` the Netlify functions use. `wrangler.toml` sets the `nodejs_compat` flag and the demo's variables. On Pages, `DOWNLOAD_URL` may also be a path such as `/file.txt`; it is resolved against the site's own address.

## Deploy in 5 steps

1. **Get the code.** Fork or download this repository and put it in your own GitHub account (or keep the folder locally).
2. **Upload your file somewhere** that gives you a direct link: Google Drive, Dropbox, a GitHub release, S3, etc. This becomes `DOWNLOAD_URL`.
3. **Create the site on Netlify.** In Netlify: *Add new site → Import an existing project*, pick the repository. No build command is needed; the publish directory (`public`) and functions are read from `netlify.toml`. (Without GitHub, you can deploy the folder with the Netlify CLI: `npx netlify-cli deploy --prod`. Drag-and-drop deploys do not include functions.)
4. **Set the environment variables** in *Site configuration → Environment variables* (see `.env.example`):

   | Variable | Required | Example | Meaning |
   |---|---|---|---|
   | `RECEIVER_TRC20` | yes | `TXyz…` | Your Tron address that receives USDT |
   | `PRICE_USDT` | yes | `9.99` | Minimum amount that must arrive |
   | `DOWNLOAD_URL` | yes | `https://…/file.zip` | Where paying buyers are sent |
   | `PRODUCT_NAME` | no | `My Ebook` | Name shown on the page |
   | `MAX_AGE_HOURS` | no | `72` | Oldest transaction accepted |

5. **Redeploy and test.** Trigger a redeploy so the functions pick up the variables, open your site, and make a small real payment to yourself (set a low `PRICE_USDT` temporarily) to check the whole flow end to end.

If a variable is missing or wrong, the page says the shop isn't configured and the function logs say exactly which variable to fix.

## Run the tests

```bash
npm test
```

Uses Node's built-in test runner (Node 18+) with a mocked `fetch`: no dependencies and no network. The tests cover valid payments, under- and overpayment, wrong recipient, fake tokens, plain TRX, failed and pending transactions, old transactions, API fallback and outage, and config validation.

## Project layout

```
public/index.html            product page (inline CSS)
public/app.js                page logic (load config, copy address, verify, redirect)
netlify/functions/verify.mjs POST /api/verify {txHash} -> { ok, downloadUrl } or { ok:false, code, error }
netlify/functions/config.mjs GET  /api/config -> public product info (never the download URL)
lib/verify.mjs               TRC20 verification logic (injectable fetch)
lib/config.mjs               reads and validates the environment variables
test/verify.test.mjs         tests
```

## Limitations of the free version

Please read these before you sell anything with it:

- **One product per site.** One price, one file. For a second product you deploy a second site.
- **TRC20 only.** USDT on other networks (BEP20, ERC20…), TRX and other tokens can't be verified. Buyers who pay on the wrong network have to contact you.
- **The download link is not single-use, and a transaction hash can be reused.** The free version keeps no record of used hashes, so the same valid hash unlocks the download again (by anyone who has it) until it is older than `MAX_AGE_HOURS`. And once someone has your `DOWNLOAD_URL`, they can share it. Fine for low-priced files; not for anything you need to protect tightly. Lowering `MAX_AGE_HOURS` and rotating the file link now and then reduces the risk.
- **No order forms and no alerts.** You aren't notified when someone pays (check your wallet), and you can't collect a buyer's email or details.
- **Public APIs.** Verification relies on the free, keyless TronGrid and PublicNode endpoints. They're rate-limited; if both are down, buyers see "try again in a minute".
- **No refunds or support flow.** Underpayments and mistakes are handled by you, manually.

## Need more? USDT Paywall Store Kit

If you outgrow the free version, the paid [USDT Paywall Store Kit](https://nimaco.biz.id/p/usdt-paywall-store-kit/) is built on the same verification code and adds:

- a multi-product catalogue,
- TRC20 **and** BEP20 (BNB Smart Chain) payments,
- one-time payment hashes (each payment unlocks one download, with a short re-download window),
- private file streaming (files are served by the function, so there's no shareable public link),
- Telegram alerts to the owner for each paid order,
- SEO-friendly product pages,
- order forms for services and custom work,
- an optional done-for-you setup.

The free version stays free and MIT-licensed either way.

## License

[MIT](LICENSE) © 2026 nimaai1528
