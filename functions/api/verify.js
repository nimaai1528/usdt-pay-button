// Cloudflare Pages Function: POST /api/verify (same response as the Netlify function).
// Non-POST methods get the handler's own 405.
import { pagesVerify } from "../../lib/pages-adapter.mjs";

export const onRequest = (context) => pagesVerify(context);
