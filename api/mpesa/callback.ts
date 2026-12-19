import type { VercelRequest, VercelResponse } from '@vercel/node';
import { getSupabaseAdmin, isSupabaseConfigured } from '../_lib/supabaseAdmin.js';
import { isMpesaConfigured } from '../_lib/mpesa.js';
import { safeEqual } from '../_lib/auth.js';
import { reconcilePendingSubscription, type SubscriptionRow } from '../_lib/subscription.js';
import { fromCents, parseMoney } from '../../src/lib/money.js';

/**
 * POST /api/mpesa/callback?token=<MPESA_CALLBACK_SECRET>
 * Safaricom STK callback.
 *
 * The body is NOT trusted: it is only a hint that a CheckoutRequestID has
 * settled. Pro is activated only after Daraja's STK Push Query API confirms
 * the payment (see reconcilePendingSubscription) and the callback Amount
 * matches the amount we pushed. The secret token in the URL (set by stk.ts)
 * filters out forged requests before any work is done.
 */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  const ack = () => res.status(200).json({ ResultCode: 0, ResultDesc: 'Accepted' });

  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const secret = process.env.MPESA_CALLBACK_SECRET || '';
  const provided = typeof req.query.token === 'string' ? req.query.token : '';
  if (!secret || !provided || !safeEqual(provided, secret)) {
    return res.status(403).json({ ResultCode: 1, ResultDesc: 'Forbidden' });
  }

  try {
    const stk = req.body?.Body?.stkCallback;
    if (!stk) return ack();

    const checkoutId = typeof stk.CheckoutRequestID === 'string' ? stk.CheckoutRequestID : '';
    if (!checkoutId || !isSupabaseConfigured() || !isMpesaConfigured()) return ack();

    const meta = stk.CallbackMetadata?.Item as { Name: string; Value?: string | number }[] | undefined;
    let receipt = '';
    let amount = 0;
    let phone = '';
    if (Array.isArray(meta)) {
      for (const item of meta) {
        if (item.Name === 'MpesaReceiptNumber') receipt = String(item.Value || '').slice(0, 32);
        if (item.Name === 'Amount') amount = fromCents(parseMoney(item.Value));
        if (item.Name === 'PhoneNumber') phone = String(item.Value || '').slice(0, 20);
      }
    }

    const admin = getSupabaseAdmin();
    const { data: row, error } = await admin
      .from('subscriptions')
      .select('user_id, plan, status, amount, checkout_request_id')
      .eq('checkout_request_id', checkoutId)
      .maybeSingle();
    if (error || !row) return ack();

    // Idempotent: only pending rows are settled; repeats are no-ops.
    await reconcilePendingSubscription(admin, row as SubscriptionRow, {
      success: Number(stk.ResultCode) === 0,
      amount,
      receipt,
      phone,
    });
  } catch {
    // Fail closed (nothing activated); still ACK so Safaricom stops retrying.
  }

  return ack();
}
