// Cloudflare Pages Function: GET /api/config (same response as the Netlify function).
import { pagesConfig } from "../../lib/pages-adapter.mjs";

export const onRequest = (context) => pagesConfig(context);
