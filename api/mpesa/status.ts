import type { VercelRequest, VercelResponse } from '@vercel/node';
import { handleOptions, setCors } from '../_lib/cors.js';
import { getSupabaseAdmin, isSupabaseConfigured } from '../_lib/supabaseAdmin.js';
import { requireUser } from '../_lib/auth.js';
import { isMpesaConfigured } from '../_lib/mpesa.js';
import { reconcilePendingSubscription, type SubscriptionRow } from '../_lib/subscription.js';

/** Only ask Daraja directly once a payment has been pending this long. */
const RECONCILE_AFTER_MS = 30_000;

/**
 * GET /api/mpesa/status
 * Headers: Authorization: Bearer <supabase access token>
 * Poll the authenticated user's Pro subscription status after STK.
 * If the Safaricom callback never settled the payment, falls back to the
 * Daraja STK Push Query API (fail-closed) so paid users are not stuck.
 */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  setCors(req, res);
  if (req.method === 'OPTIONS') return handleOptions(req, res);
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  if (!isSupabaseConfigured()) {
    return res.status(503).json({ error: 'Supabase not configured', plan: 'free', status: 'unknown' });
  }

  const user = await requireUser(req, res);
  if (!user) return;

  try {
    const admin = getSupabaseAdmin();
    const load = async () => {
      const { data, error } = await admin
        .from('subscriptions')
        .select('user_id, plan, status, amount, checkout_request_id, mpesa_receipt, updated_at')
        .eq('user_id', user.id)
        .maybeSingle();
      if (error) throw error;
      return data;
    };

    let data = await load();

    if (
      data &&
      data.status === 'pending' &&
      data.checkout_request_id &&
      isMpesaConfigured() &&
      Date.now() - new Date(data.updated_at).getTime() > RECONCILE_AFTER_MS
    ) {
      const outcome = await reconcilePendingSubscription(admin, data as SubscriptionRow);
      if (outcome !== 'pending' && outcome !== 'noop') data = await load();
    }

    return res.status(200).json({
      plan: data?.plan || 'free',
      status: data?.status || 'inactive',
      mpesaReceipt: data?.mpesa_receipt || null,
      amount: data?.amount || null,
      updatedAt: data?.updated_at || null,
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : 'Status failed';
    return res.status(500).json({ error: message });
  }
}
