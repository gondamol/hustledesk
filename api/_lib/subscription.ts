import type { SupabaseClient } from '@supabase/supabase-js';
import { stkQuery } from './mpesa.js';
import { toCents } from '../../src/lib/money.js';

export type SubscriptionRow = {
  user_id: string;
  plan: string;
  status: string;
  amount: number | null;
  checkout_request_id: string | null;
};

export type ReconcileOutcome = 'activated' | 'failed' | 'pending' | 'review' | 'noop';

/**
 * Settle a *pending* subscription using Daraja's STK Push Query API as the
 * source of truth. Fails closed: Pro is only activated when Daraja itself
 * reports ResultCode 0 for this CheckoutRequestID. All writes are conditional
 * on status = 'pending', so repeated/duplicate calls are idempotent.
 *
 * `claimed` carries the fields from a Safaricom callback (if any). When the
 * callback reported an Amount it must match the amount we pushed.
 */
export async function reconcilePendingSubscription(
  admin: SupabaseClient,
  row: SubscriptionRow,
  claimed?: { success: boolean; amount?: number; receipt?: string; phone?: string },
): Promise<ReconcileOutcome> {
  if (row.status !== 'pending' || !row.checkout_request_id) return 'noop';
  const checkoutId = row.checkout_request_id;
  const now = () => new Date().toISOString();

  const q = await stkQuery(checkoutId);

  if (q.state === 'paid') {
    // Compare in integer cents: Daraja may send "799", 799 or 799.00.
    const expected = toCents(row.amount ?? 0);
    if (claimed?.success && (!expected || toCents(claimed.amount ?? 0) !== expected)) {
      // Amount mismatch on a claimed success: park for manual review, never auto-activate.
      await admin
        .from('subscriptions')
        .update({ status: 'review', updated_at: now() })
        .eq('checkout_request_id', checkoutId)
        .eq('status', 'pending');
      return 'review';
    }
    const update: Record<string, unknown> = { plan: 'pro', status: 'active', updated_at: now() };
    if (claimed?.success && claimed.receipt) update.mpesa_receipt = claimed.receipt;
    if (claimed?.success && claimed.phone) update.phone = claimed.phone;
    const { error } = await admin
      .from('subscriptions')
      .update(update)
      .eq('checkout_request_id', checkoutId)
      .eq('status', 'pending');
    if (error) throw error;
    return 'activated';
  }

  if (q.state === 'failed') {
    await admin
      .from('subscriptions')
      .update({ status: 'failed', updated_at: now() })
      .eq('checkout_request_id', checkoutId)
      .eq('status', 'pending');
    return 'failed';
  }

  // 'pending' or 'unknown' (Daraja unreachable etc.): leave as pending.
  return 'pending';
}
