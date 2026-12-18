import type { VercelRequest, VercelResponse } from '@vercel/node';
import type { User } from '@supabase/supabase-js';
import { createHash, timingSafeEqual } from 'crypto';
import { getSupabaseAdmin, isSupabaseConfigured } from './supabaseAdmin.js';

/** Extract a Bearer token from the Authorization header. */
export function bearerToken(req: VercelRequest): string | null {
  const h = req.headers.authorization;
  if (typeof h !== 'string') return null;
  const m = /^Bearer\s+(.+)$/i.exec(h.trim());
  return m ? m[1].trim() : null;
}

/**
 * Verify the caller's Supabase access token server-side and return the user.
 * Sends a 401/503 response and returns null when the caller is not
 * authenticated; callers must `return` immediately in that case.
 * Never trust a userId sent in the body or query string.
 */
export async function requireUser(req: VercelRequest, res: VercelResponse): Promise<User | null> {
  if (!isSupabaseConfigured()) {
    res.status(503).json({ error: 'Cloud auth not configured', code: 'SUPABASE_MISSING' });
    return null;
  }
  const token = bearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'Sign in to cloud first', code: 'AUTH_REQUIRED' });
    return null;
  }
  try {
    const { data, error } = await getSupabaseAdmin().auth.getUser(token);
    if (error || !data?.user) {
      res.status(401).json({ error: 'Session expired. Sign in again.', code: 'AUTH_INVALID' });
      return null;
    }
    return data.user;
  } catch {
    res.status(401).json({ error: 'Could not verify session', code: 'AUTH_INVALID' });
    return null;
  }
}

/** Constant-time string comparison (hashes first so lengths never leak). */
export function safeEqual(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb) && a.length === b.length;
}
