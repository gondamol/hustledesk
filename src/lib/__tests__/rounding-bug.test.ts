import { describe, expect, it } from 'vitest';
import { formatMoney, invoiceTotals } from '../format';

// Regression for the float-money bug (audit C-hustledesk §2, format.ts:40-51):
// totals were computed in floats and only rounded at display time, so the
// printed Subtotal + VAT did not equal the printed Total.
describe('invoice totals add up as printed', () => {
  it('1.5 x KES 10.33 at 16% VAT: subtotal + tax === total (to the cent)', () => {
    const t = invoiceTotals([{ quantity: 1.5, unitPrice: 10.33 }], 16, 0);
    const shown = (n: number) => formatMoney(n);
    expect(shown(t.subtotal)).toBe(formatMoney(15.5));
    expect(shown(t.tax)).toBe(formatMoney(2.48));
    expect(shown(t.total)).toBe(formatMoney(17.98));
    expect(Math.round(t.subtotal * 100) + Math.round(t.tax * 100)).toBe(Math.round(t.total * 100));
  });

  it('0.1 + 0.2 line items total exactly 0.30', () => {
    const t = invoiceTotals(
      [
        { quantity: 1, unitPrice: 0.1 },
        { quantity: 1, unitPrice: 0.2 },
      ],
      0,
      0,
    );
    expect(t.total).toBe(0.3);
  });
});
