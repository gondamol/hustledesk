import type { VercelRequest, VercelResponse } from '@vercel/node';
import { handleOptions, setCors } from '../_lib/cors.js';
import { getSupabaseAdmin, isSupabaseConfigured } from '../_lib/supabaseAdmin.js';
import { shortId } from '../_lib/ids.js';
import { requireUser } from '../_lib/auth.js';

/** Max serialized payload size (logo is capped at ~80 KB client-side). */
const MAX_PAYLOAD_BYTES = 200_000;

/**
 * POST /api/shares/create
 * Headers: Authorization: Bearer <supabase access token>
 * Body: { kind, payload }
 * Creates short share id in Supabase, owned by the authenticated user.
 */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  setCors(req, res);
  if (req.method === 'OPTIONS') return handleOptions(req, res);
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  if (!isSupabaseConfigured()) {
    return res.status(503).json({
      error: 'Cloud shares not configured',
      code: 'SUPABASE_MISSING',
    });
  }

  const user = await requireUser(req, res);
  if (!user) return;

  try {
    const { kind, payload } = req.body || {};
    if (!kind || !payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return res.status(400).json({ error: 'kind and payload required' });
    }
    if (!['invoice', 'quote', 'receipt'].includes(kind)) {
      return res.status(400).json({ error: 'invalid kind' });
    }
    if (Buffer.byteLength(JSON.stringify(payload), 'utf8') > MAX_PAYLOAD_BYTES) {
      return res.status(413).json({ error: 'Share payload too large' });
    }

    const admin = getSupabaseAdmin();
    let id = shortId(10);
    // rare collision retry
    for (let i = 0; i < 3; i++) {
      const { data: existing } = await admin.from('shares').select('id').eq('id', id).maybeSingle();
      if (!existing) break;
      id = shortId(10);
    }

    const expires = new Date();
    expires.setDate(expires.getDate() + 90);

    const { error } = await admin.from('shares').insert({
      id,
      user_id: user.id,
      kind,
      payload,
      expires_at: expires.toISOString(),
    });

    if (error) throw error;

    const appUrl = (process.env.PUBLIC_APP_URL || process.env.VITE_PUBLIC_APP_URL || '').replace(
      /\/$/,
      '',
    );
    const url = appUrl ? `${appUrl}/s/${id}` : `/s/${id}`;

    return res.status(200).json({ id, url, kind });
  } catch (e) {
    const message = e instanceof Error ? e.message : 'Share create failed';
    return res.status(500).json({ error: message });
  }
}
