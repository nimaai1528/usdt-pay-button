// Configuration, read from environment variables (set them in Netlify: Site configuration > Environment variables).
// FILE_PATH / FILE_URL are never sent to the browser: the verify function streams the file itself.
import { tronToHex20 } from "./verify.mjs";

export const USDT_TRC20_CONTRACT = "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t"; // official Tether USDT on Tron
export const USDT_DECIMALS = 6;
// Keyless public endpoints, tried in order (TronGrid first, PublicNode as fallback).
export const TRON_APIS = ["https://api.trongrid.io", "https://tron-rpc.publicnode.com"];
export const DEFAULT_MAX_AGE_HOURS = 72;
export const DEFAULT_REDOWNLOAD_MINUTES = 30;

export class ConfigError extends Error {}

/**
 * Read and validate the config from an env object (defaults to process.env).
 * Throws ConfigError listing every problem, so a misconfigured site fails loudly instead of selling nothing.
 */
export function readConfig(env = process.env) {
  const problems = [];
  const receiver = String(env.RECEIVER_TRC20 || "").trim();
  const priceRaw = String(env.PRICE_USDT || "").trim();
  const filePath = String(env.FILE_PATH || "").trim();
  const fileUrl = String(env.FILE_URL || "").trim();
  const fileNameRaw = String(env.FILE_NAME || "").trim();
  const redownloadRaw = String(env.REDOWNLOAD_MINUTES || "").trim();
  const productName = String(env.PRODUCT_NAME || "").trim() || "Digital download";
  const maxAgeRaw = String(env.MAX_AGE_HOURS || "").trim();

  if (!receiver) problems.push("RECEIVER_TRC20 is not set");
  else {
    try { tronToHex20(receiver); } catch { problems.push("RECEIVER_TRC20 is not a valid Tron address (it should start with T, 34 characters)"); }
  }

  const price = Number(priceRaw);
  if (!priceRaw) problems.push("PRICE_USDT is not set");
  else if (!Number.isFinite(price) || price <= 0) problems.push("PRICE_USDT must be a positive number, e.g. 9.99");
  else if (Math.round(price * 1e6) / 1e6 !== price) problems.push("PRICE_USDT can have at most 6 decimals");

  if (filePath && fileUrl) problems.push("set only one of FILE_PATH or FILE_URL, not both");
  else if (!filePath && !fileUrl) {
    problems.push(String(env.DOWNLOAD_URL || "").trim()
      ? "DOWNLOAD_URL is no longer used (it was a shareable link). Set FILE_URL to the same address instead (it is now fetched by the server and never shown to buyers), or bundle the file and set FILE_PATH"
      : "FILE_PATH or FILE_URL is not set");
  } else if (filePath) {
    if (filePath.includes("..")) problems.push("FILE_PATH must not contain \"..\"");
  } else {
    try {
      const u = new URL(fileUrl);
      if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error();
    } catch { problems.push("FILE_URL must be a full http(s) URL"); }
  }
  const fileName = (fileNameRaw || (filePath || (() => { try { return decodeURIComponent(new URL(fileUrl).pathname); } catch { return ""; } })()).split("/").pop() || "download")
    .replace(/[^\w.\- ]+/g, "_").slice(0, 120) || "download";

  let maxAgeHours = DEFAULT_MAX_AGE_HOURS;
  if (maxAgeRaw) {
    maxAgeHours = Number(maxAgeRaw);
    if (!Number.isFinite(maxAgeHours) || maxAgeHours <= 0) problems.push("MAX_AGE_HOURS must be a positive number");
  }

  let redownloadMinutes = DEFAULT_REDOWNLOAD_MINUTES;
  if (redownloadRaw) {
    redownloadMinutes = Number(redownloadRaw);
    if (!Number.isFinite(redownloadMinutes) || redownloadMinutes < 0) problems.push("REDOWNLOAD_MINUTES must be 0 or a positive number");
  }

  if (problems.length) throw new ConfigError("Configuration problem: " + problems.join("; "));
  return { receiver, price, filePath, fileUrl, fileName, productName, maxAgeHours, redownloadMinutes };
}

/** The part of the config that is safe to show on the public page. */
export function publicConfig(cfg) {
  return { productName: cfg.productName, priceUsdt: cfg.price, receiver: cfg.receiver, network: "TRC20 (Tron)", maxAgeHours: cfg.maxAgeHours };
}
