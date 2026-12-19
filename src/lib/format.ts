import { formatCents, fromCents, invoiceTotalsCents, lineCents, toCents } from './money';

/** Format a major-unit amount (as stored) via integer cents. */
export function formatMoney(amount: number, currency = 'KES'): string {
  return formatCents(toCents(Number.isFinite(amount) ? amount : 0), currency);
}

export function formatDate(iso: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-KE', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

export function todayISO(): string {
  return new Date().toISOString().slice(0, 10);
}

export function addDaysISO(days: number, from = todayISO()): string {
  const d = new Date(from);
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

export function uid(prefix = 'id'): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`;
}

/**
 * Invoice/quote totals. Computed in integer cents (see money.ts for the
 * rounding rule) and returned as major-unit numbers for display/compat.
 * Use `cents` for any further arithmetic or aggregation.
 */
export function invoiceTotals(
  items: { quantity: number; unitPrice: number }[],
  taxRate: number,
  discount: number,
) {
  const cents = invoiceTotalsCents(items, taxRate, discount);
  return {
    subtotal: fromCents(cents.subtotal),
    discount: fromCents(cents.discount),
    tax: fromCents(cents.tax),
    total: fromCents(cents.total),
    cents,
  };
}

export function lineAmount(qty: number, unitPrice: number): number {
  return fromCents(lineCents(Number(qty) || 0, Number(unitPrice) || 0));
}

export function daysOverdue(dueDate: string): number {
  const due = new Date(dueDate);
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  due.setHours(0, 0, 0, 0);
  return Math.floor((now.getTime() - due.getTime()) / (1000 * 60 * 60 * 24));
}

export function fileToLogoDataUrl(file: File, maxPx = 400): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, maxPx / Math.max(img.width, img.height));
        const w = Math.round(img.width * scale);
        const h = Math.round(img.height * scale);
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(String(reader.result));
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/png', 0.9));
      };
      img.onerror = () => reject(new Error('Could not load image'));
      img.src = String(reader.result);
    };
    reader.onerror = () => reject(new Error('Could not read file'));
    reader.readAsDataURL(file);
  });
}
