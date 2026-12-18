import type { VercelRequest, VercelResponse } from '@vercel/node';
import { handleOptions, setCors } from '../_lib/cors.js';
import { getSupabaseAdmin, isSupabaseConfigured } from '../_lib/supabaseAdmin.js';
import { isMpesaConfigured, stkPush } from '../_lib/mpesa.js';
import { requireUser } from '../_lib/auth.js';

const PRO_AMOUNT = Number(process.env.PRO_PRICE_KES || 799);

/**
 * POST /api/mpesa/stk
 * Headers: Authorization: Bearer <supabase access token>
 * Body: { phone }
 * Initiates STK Push for Pro subscription for the authenticated user.
 */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  setCors(req, res);
  if (req.method === 'OPTIONS') return handleOptions(req, res);
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  if (!isMpesaConfigured()) {
    return res.status(503).json({
      error: 'M-Pesa not configured. Set MPESA_* env vars on Vercel.',
      code: 'MPESA_MISSING',
      demoAmount: PRO_AMOUNT,
    });
  }

  const user = await requireUser(req, res);
  if (!user) return;
  const userId = user.id;

  try {
    const phone = typeof req.body?.phone === 'string' ? req.body.phone.trim().slice(0, 20) : '';
    if (!phone) return res.status(400).json({ error: 'phone required' });

    const appUrl = (process.env.PUBLIC_APP_URL || '').replace(/\/$/, '');
    if (!appUrl) {
      return res.status(500).json({ error: 'PUBLIC_APP_URL not set (needed for M-Pesa callback)' });
    }
    const callbackSecret = process.env.MPESA_CALLBACK_SECRET || '';
    if (!callbackSecret) {
      // Fail closed: without the secret the callback would reject Safaricom anyway.
      return res.status(503).json({ error: 'MPESA_CALLBACK_SECRET not set', code: 'MPESA_MISSING' });
    }

    const result = await stkPush({
      phone,
      amount: PRO_AMOUNT,
      accountReference: 'HustlePro',
      transactionDesc: 'HustleDesk Pro',
      callbackUrl: `${appUrl}/api/mpesa/callback?token=${encodeURIComponent(callbackSecret)}`,
    });

    if (isSupabaseConfigured()) {
      const admin = getSupabaseAdmin();
      // `plan` deliberately omitted: new rows get the 'free' default and an
      // existing Pro user is not downgraded while a renewal is pending.
      const { error } = await admin.from('subscriptions').upsert({
        user_id: userId,
        status: 'pending',
        phone,
        checkout_request_id: result.CheckoutRequestID,
        merchant_request_id: result.MerchantRequestID,
        amount: PRO_AMOUNT,
        updated_at: new Date().toISOString(),
      });
      if (error) throw error;
    }

    return res.status(200).json({
      ok: true,
      message: result.CustomerMessage || 'Check your phone for M-Pesa prompt',
      checkoutRequestId: result.CheckoutRequestID,
      merchantRequestId: result.MerchantRequestID,
      amount: PRO_AMOUNT,
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : 'STK failed';
    return res.status(500).json({ error: message });
  }
}
