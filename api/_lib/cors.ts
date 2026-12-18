import type { VercelRequest, VercelResponse } from '@vercel/node';

/**
 * CORS allowlist.
 *
 * The SPA calls /api/* on its own origin, so same-origin requests need no CORS
 * headers at all. Cross-origin callers are only allowed when their origin is
 * listed in ALLOWED_ORIGINS (comma-separated, e.g.
 * "https://hustledesk.example.com,https://www.hustledesk.example.com") or
 * matches PUBLIC_APP_URL / VITE_PUBLIC_APP_URL. Unknown origins get no
 * Access-Control-Allow-Origin header, so browsers block the response.
 */
function originOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url.trim()).origin;
  } catch {
    return null;
  }
}

export function allowedOrigins(): Set<string> {
  const out = new Set<string>();
  for (const raw of (process.env.ALLOWED_ORIGINS || '').split(',')) {
    const o = originOf(raw);
    if (o) out.add(o);
  }
  const app = originOf(process.env.PUBLIC_APP_URL) || originOf(process.env.VITE_PUBLIC_APP_URL);
  if (app) out.add(app);
  return out;
}

export function setCors(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Vary', 'Origin');
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
  if (!origin || !allowedOrigins().has(origin)) return;
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Max-Age', '600');
}

export function handleOptions(req: VercelRequest, res: VercelResponse) {
  setCors(req, res);
  return res.status(204).end();
}
