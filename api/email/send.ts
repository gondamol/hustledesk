import type { VercelRequest, VercelResponse } from '@vercel/node';
import { allowedOrigins, handleOptions, setCors } from '../_lib/cors.js';
import { getSupabaseAdmin } from '../_lib/supabaseAdmin.js';
import { requireUser } from '../_lib/auth.js';
import { invoiceEmailHtml, isEmailConfigured, safeHttpUrl, sendEmail } from '../_lib/email.js';

const EMAIL_RE = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/;
const PER_HOUR = Number(process.env.EMAIL_RATE_LIMIT_PER_HOUR || 20);
const PER_DAY = Number(process.env.EMAIL_RATE_LIMIT_PER_DAY || 100);

/** Trim, drop control chars/newlines (header-injection safe), cap length. */
function clean(value: unknown, max = 200): string {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .trim()
    .slice(0, max);
}

/** Share links in the email must point at this app; otherwise the link is dropped. */
function appShareUrl(value: unknown): string | undefined {
  const url = safeHttpUrl(value);
  if (!url) return undefined;
  const allowed = allowedOrigins();
  if (allowed.size === 0) return url.startsWith('https://') ? url : undefined;
  return allowed.has(new URL(url).origin) ? url : undefined;
}

async function countSince(userId: string, ms: number): Promise<number> {
  const since = new Date(Date.now() - ms).toISOString();
  const { count, error } = await getSupabaseAdmin()
    .from('email_log')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId)
    .gte('created_at', since);
  if (error) throw error;
  return count ?? 0;
}

/**
 * POST /api/email/send
 * Headers: Authorization: Bearer <supabase access token>
 * Body: invoice email fields (to, businessName, clientName, invoiceNumber,
 * total, balance, dueDate, shareUrl?, mpesaTill?, mpesaPaybill?, notes?, replyTo?).
 * Raw HTML and custom subjects are not accepted; the body is always rendered
 * from the escaped invoice template. Per-user rate limited via email_log.
 */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  setCors(req, res);
  if (req.method === 'OPTIONS') return handleOptions(req, res);
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  if (!isEmailConfigured()) {
    return res.status(503).json({
      error: 'Email not configured. Set RESEND_API_KEY and EMAIL_FROM on Vercel.',
      code: 'EMAIL_MISSING',
    });
  }

  const user = await requireUser(req, res);
  if (!user) return;

  const body = req.body || {};
  const to = clean(body.to, 254);
  if (!EMAIL_RE.test(to)) {
    return res.status(400).json({ error: 'Valid client email (to) required' });
  }
  const replyToRaw = clean(body.replyTo, 254);
  const replyTo = EMAIL_RE.test(replyToRaw) ? replyToRaw : undefined;

  const invoiceNumber = clean(body.invoiceNumber, 64);
  const businessName = clean(body.businessName, 120) || 'Business';
  const subject = clean(`Invoice ${invoiceNumber} from ${businessName}`, 200);

  try {
    const [lastHour, lastDay] = await Promise.all([
      countSince(user.id, 60 * 60 * 1000),
      countSince(user.id, 24 * 60 * 60 * 1000),
    ]);
    if (lastHour >= PER_HOUR || lastDay >= PER_DAY) {
      res.setHeader('Retry-After', lastHour >= PER_HOUR ? '3600' : '86400');
      return res.status(429).json({ error: 'Email limit reached. Try again later.', code: 'RATE_LIMITED' });
    }
  } catch {
    // Fail closed if the limiter cannot be evaluated.
    return res.status(503).json({ error: 'Email temporarily unavailable' });
  }

  const html = invoiceEmailHtml({
    businessName,
    clientName: clean(body.clientName, 120) || 'Client',
    invoiceNumber,
    total: clean(body.total, 64),
    dueDate: clean(body.dueDate, 64),
    balance: clean(body.balance, 64),
    shareUrl: appShareUrl(body.shareUrl),
    mpesaTill: clean(body.mpesaTill, 32) || undefined,
    mpesaPaybill: clean(body.mpesaPaybill, 32) || undefined,
    notes: clean(body.notes, 1000) || undefined,
  });

  const log = async (status: string, meta: Record<string, unknown>) => {
    try {
      await getSupabaseAdmin().from('email_log').insert({
        user_id: user.id,
        to_email: to,
        subject,
        status,
        meta: { invoiceNumber, ...meta },
      });
    } catch {
      /* non-fatal */
    }
  };

  try {
    const result = await sendEmail({ to, subject, html, replyTo });
    await log('sent', { resendId: result.id });
    return res.status(200).json({ ok: true, id: result.id });
  } catch (e) {
    await log('failed', {});
    const message = e instanceof Error ? e.message : 'Email failed';
    return res.status(500).json({ error: message });
  }
}
