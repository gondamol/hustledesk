import { toCents, wholeUnitsForMpesa } from '../../src/lib/money.js';

/**
 * Safaricom Daraja STK Push helpers
 * Docs: https://developer.safaricom.co.ke
 */

const env = () => (process.env.MPESA_ENV === 'production' ? 'production' : 'sandbox');

export function mpesaBaseUrl() {
  return env() === 'production'
    ? 'https://api.safaricom.co.ke'
    : 'https://sandbox.safaricom.co.ke';
}

export function isMpesaConfigured() {
  return !!(
    process.env.MPESA_CONSUMER_KEY &&
    process.env.MPESA_CONSUMER_SECRET &&
    process.env.MPESA_PASSKEY &&
    process.env.MPESA_SHORTCODE
  );
}

export async function getMpesaToken(): Promise<string> {
  const key = process.env.MPESA_CONSUMER_KEY!;
  const secret = process.env.MPESA_CONSUMER_SECRET!;
  const auth = Buffer.from(`${key}:${secret}`).toString('base64');
  const res = await fetch(
    `${mpesaBaseUrl()}/oauth/v1/generate?grant_type=client_credentials`,
    { headers: { Authorization: `Basic ${auth}` } },
  );
  if (!res.ok) {
    const t = await res.text();
    throw new Error(`M-Pesa token failed: ${res.status} ${t}`);
  }
  const data = (await res.json()) as { access_token: string };
  return data.access_token;
}

export function timestampNow() {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return (
    `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}` +
    `${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
  );
}

export function normalizePhone(phone: string): string {
  let p = phone.replace(/\D/g, '');
  if (p.startsWith('0')) p = `254${p.slice(1)}`;
  if (p.startsWith('7') || p.startsWith('1')) p = `254${p}`;
  if (!p.startsWith('254')) throw new Error('Phone must be Kenyan format e.g. 0712345678');
  return p;
}

/** Daraja STK password = base64(shortcode + passkey + timestamp) */
export function stkPassword(timestamp: string): string {
  const shortcode = process.env.MPESA_SHORTCODE!;
  const passkey = process.env.MPESA_PASSKEY!;
  return Buffer.from(`${shortcode}${passkey}${timestamp}`).toString('base64');
}

export type StkQueryState = 'paid' | 'failed' | 'pending' | 'unknown';

/**
 * Ask Daraja (STK Push Query API) for the authoritative result of a
 * CheckoutRequestID. Never throws: network/parse errors return 'unknown'.
 * Only returns 'paid' when Daraja itself reports ResultCode 0 for this exact id.
 */
export async function stkQuery(checkoutRequestId: string): Promise<{ state: StkQueryState; resultCode?: string }> {
  try {
    const token = await getMpesaToken();
    const timestamp = timestampNow();
    const res = await fetch(`${mpesaBaseUrl()}/mpesa/stkpushquery/v1/query`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        BusinessShortCode: process.env.MPESA_SHORTCODE!,
        Password: stkPassword(timestamp),
        Timestamp: timestamp,
        CheckoutRequestID: checkoutRequestId,
      }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ResponseCode?: string | number;
      ResultCode?: string | number;
      CheckoutRequestID?: string;
      errorCode?: string;
    };
    // e.g. errorCode 500.001.1001 "The transaction is being processed"
    if (data.errorCode) return { state: 'pending' };
    if (!res.ok || String(data.ResponseCode) !== '0') return { state: 'unknown' };
    if (data.CheckoutRequestID && data.CheckoutRequestID !== checkoutRequestId) return { state: 'unknown' };
    if (data.ResultCode === undefined || data.ResultCode === null || data.ResultCode === '') {
      return { state: 'pending' };
    }
    const rc = String(data.ResultCode);
    return { state: rc === '0' ? 'paid' : 'failed', resultCode: rc };
  } catch {
    return { state: 'unknown' };
  }
}

export async function stkPush(params: {
  phone: string;
  amount: number;
  accountReference: string;
  transactionDesc: string;
  callbackUrl: string;
}) {
  const token = await getMpesaToken();
  const shortcode = process.env.MPESA_SHORTCODE!;
  const timestamp = timestampNow();
  const password = stkPassword(timestamp);
  const phone = normalizePhone(params.phone);

  const body = {
    BusinessShortCode: shortcode,
    Password: password,
    Timestamp: timestamp,
    TransactionType: process.env.MPESA_TRANSACTION_TYPE || 'CustomerPayBillOnline',
    Amount: wholeUnitsForMpesa(toCents(params.amount)),
    PartyA: phone,
    PartyB: shortcode,
    PhoneNumber: phone,
    CallBackURL: params.callbackUrl,
    AccountReference: params.accountReference.slice(0, 12),
    TransactionDesc: params.transactionDesc.slice(0, 13),
  };

  const res = await fetch(`${mpesaBaseUrl()}/mpesa/stkpush/v1/processrequest`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });

  const data = await res.json();
  if (!res.ok || data.errorCode || data.ResponseCode === '1') {
    throw new Error(data.errorMessage || data.ResponseDescription || 'STK push failed');
  }
  return data as {
    MerchantRequestID: string;
    CheckoutRequestID: string;
    ResponseCode: string;
    ResponseDescription: string;
    CustomerMessage: string;
  };
}
