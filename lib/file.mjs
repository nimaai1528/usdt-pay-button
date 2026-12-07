// Loads the product file on the server, so the buyer only ever receives the bytes and never a link.
//   FILE_PATH: a file bundled into the function (e.g. private/product.zip, see netlify.toml).
//   FILE_URL:  a private origin the function fetches; the URL itself is never sent to the browser.
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { resolve, dirname, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";

// Computed lazily: on some hosts (e.g. Cloudflare Pages Functions) import.meta.url is undefined,
// and FILE_PATH is only used on Netlify anyway.
function moduleDir() {
  try {
    return import.meta.url ? dirname(fileURLToPath(import.meta.url)) : null;
  } catch {
    return null;
  }
}

/** Find a bundled file: relative to the working directory, or to the project root. */
export function findBundledFile(p) {
  if (isAbsolute(p)) return existsSync(p) ? p : null;
  const here = moduleDir();
  const bases = [process.cwd(), ...(here ? [resolve(here, ".."), resolve(here, "../..")] : [])];
  for (const base of bases) {
    const full = resolve(base, p);
    if (existsSync(full)) return full;
  }
  return null;
}

export class FileError extends Error {}

/** Returns a Uint8Array with the file's bytes, or throws FileError. */
export async function loadProductFile(cfg, { fetchImpl = fetch, timeoutMs = 20000 } = {}) {
  if (cfg.filePath) {
    const full = findBundledFile(cfg.filePath);
    if (!full) throw new FileError(`FILE_PATH ${cfg.filePath} was not found in the deployed function (check included_files in netlify.toml)`);
    return new Uint8Array(await readFile(full));
  }
  let res;
  try { res = await fetchImpl(cfg.fileUrl, { redirect: "follow", signal: AbortSignal.timeout(timeoutMs) }); }
  catch (e) { throw new FileError(`FILE_URL fetch failed: ${e?.message || e}`); }
  if (!res.ok) throw new FileError(`FILE_URL returned HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}
