import { describe, expect, it } from 'vitest';
import {
  balanceCents,
  centsToFixed,
  formatCents,
  fromCents,
  invoiceTotalsCents,
  isPaidInFull,
  lineCents,
  multiplyCents,
  parseAmountInput,
  parseMoney,
  percentOf,
  sumCents,
  toCents,
  wholeUnitsForMpesa,
} from '../money';
import { formatMoney, invoiceTotals, lineAmount } from '../format';

describe('parseMoney / toCents', () => {
  it('parses decimal text exactly (no float multiply)', () => {
    expect(parseMoney('1.005')).toBe(101); // float: 1.005*100 = 100.4999...
    expect(toCents(1.005)).toBe(101);
    expect(toCents(0.1)).toBe(10);
    expect(toCents(17.98)).toBe(1798);
    expect(parseMoney('1,250.50')).toBe(125050);
    expect(parseMoney('KES 799')).toBe(79900);
    expect(parseMoney('Ksh 1 000')).toBe(100000);
    expect(parseMoney('-2.345')).toBe(-235); // half away from zero
    expect(parseMoney(1.5e3)).toBe(150000); // exponent notation from String(number)
    expect(parseMoney('1.2e2')).toBe(12000);
    expect(toCents(1e-7)).toBe(0); // String(1e-7) === '1e-7'
  });

  it('returns 0 for junk input', () => {
    expect(parseMoney('')).toBe(0);
    expect(parseMoney('abc')).toBe(0);
    expect(parseMoney('.')).toBe(0);
    expect(parseMoney(undefined)).toBe(0);
    expect(parseMoney(null)).toBe(0);
    expect(parseMoney(Number.NaN)).toBe(0);
    expect(parseMoney(Number.POSITIVE_INFINITY)).toBe(0);
  });

  it('rejects amounts beyond safe integer cents', () => {
    expect(() => parseMoney('999999999999999999')).toThrow(RangeError);
  });

  it('round-trips through fromCents', () => {
    for (const c of [0, 1, 10, 99, 1798, 123456789]) expect(toCents(fromCents(c))).toBe(c);
  });
});

describe('arithmetic', () => {
  it('multiplies and takes percentages with half-up rounding', () => {
    expect(multiplyCents(1033, 1.5)).toBe(1550); // 15.495 -> 15.50
    expect(percentOf(1550, 16)).toBe(248); // 2.48
    expect(percentOf(1, 50)).toBe(1); // 0.5c -> 1c
    expect(percentOf(1000, '7.5')).toBe(75);
    expect(sumCents([10, 20, 0.0])).toBe(30);
  });

  it('computes line amounts from the exact product, rounding once', () => {
    expect(lineCents(1.5, 10.33)).toBe(1550);
    expect(lineCents(1000, 0.125)).toBe(12500); // sub-cent unit price honoured
    expect(lineCents(3, 0.335)).toBe(101); // 1.005 -> 1.01
    expect(lineAmount(1.5, 10.33)).toBe(15.5);
  });
});

describe('invoice totals', () => {
  it('subtotal - discount + tax === total, all in whole cents', () => {
    const cases: Array<[{ quantity: number; unitPrice: number }[], number, number]> = [
      [[{ quantity: 1.5, unitPrice: 10.33 }], 16, 0],
      [[{ quantity: 3, unitPrice: 33.33 }], 16, 0],
      [[{ quantity: 7, unitPrice: 0.07 }, { quantity: 2, unitPrice: 19.99 }], 16, 1.01],
      [[{ quantity: 1, unitPrice: 0.1 }, { quantity: 1, unitPrice: 0.2 }], 0, 0],
    ];
    for (const [items, rate, discount] of cases) {
      const t = invoiceTotalsCents(items, rate, discount);
      for (const v of Object.values(t)) expect(Number.isInteger(v)).toBe(true);
      expect(t.subtotal - t.discount + t.tax).toBe(t.total);
    }
  });

  it('VAT 16% on KES 99.99 is 16.00 (15.9984 rounded once)', () => {
    const t = invoiceTotalsCents([{ quantity: 3, unitPrice: 33.33 }], 16, 0);
    expect(t).toEqual({ subtotal: 9999, discount: 0, taxable: 9999, tax: 1600, total: 11599 });
  });

  it('discount larger than subtotal clamps to zero total', () => {
    const t = invoiceTotalsCents([{ quantity: 1, unitPrice: 100 }], 16, 500);
    expect(t.taxable).toBe(0);
    expect(t.total).toBe(0);
  });

  it('invoiceTotals (compat wrapper) exposes major units matching cents', () => {
    const t = invoiceTotals([{ quantity: 1.5, unitPrice: 10.33 }], 16, 0);
    expect(t.total).toBe(17.98);
    expect(t.cents.total).toBe(1798);
    expect(formatMoney(t.total)).toBe(formatCents(1798));
  });
});

describe('payments and balances', () => {
  it('detects paid-in-full exactly, without a float epsilon', () => {
    const { total } = invoiceTotalsCents([{ quantity: 1.5, unitPrice: 10.33 }], 16, 0); // 17.98
    expect(isPaidInFull(total, 17.98)).toBe(true);
    expect(isPaidInFull(total, 17.97)).toBe(false); // old code: >= total - 0.01 -> paid
    expect(balanceCents(total, 17.97)).toBe(1);
    expect(balanceCents(total, 20)).toBe(0);
  });

  it('partial payments summed in cents reach the total exactly', () => {
    const { total } = invoiceTotalsCents(
      [
        { quantity: 1, unitPrice: 0.1 },
        { quantity: 1, unitPrice: 0.2 },
      ],
      0,
      0,
    );
    const paid = sumCents([toCents(0.1), toCents(0.2)]);
    expect(paid).toBe(total);
    expect(isPaidInFull(total, fromCents(paid))).toBe(true);
  });

  it('normalises form input to the cent', () => {
    expect(parseAmountInput('12.345')).toBe(12.35);
    expect(parseAmountInput('-5')).toBe(0);
    expect(parseAmountInput('')).toBe(0);
  });
});

describe('formatting and M-Pesa', () => {
  it('formats cents with 2 decimals', () => {
    expect(centsToFixed(1798)).toBe('17.98');
    expect(centsToFixed(5)).toBe('0.05');
    expect(centsToFixed(-5)).toBe('-0.05');
    expect(formatCents(123456, 'KES')).toBe(formatMoney(1234.56, 'KES'));
  });

  it('M-Pesa STK amounts are whole shillings, minimum 1', () => {
    expect(wholeUnitsForMpesa(79900)).toBe(799);
    expect(wholeUnitsForMpesa(79950)).toBe(800);
    expect(wholeUnitsForMpesa(0)).toBe(1);
    expect(parseMoney('799')).toBe(parseMoney(799.0));
  });
});
