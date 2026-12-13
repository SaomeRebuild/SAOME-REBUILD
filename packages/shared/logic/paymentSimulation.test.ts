import { describe, expect, it } from 'vitest';
import { buildSimulatedPaymentLink, GENERIC_SIMULATED_BASE, PAYFAST_SIMULATED_BASE } from './paymentSimulation';

describe('buildSimulatedPaymentLink', () => {
  it('uses Payfast for ZAR', () => {
    const url = buildSimulatedPaymentLink({ currency: 'ZAR', amount: 123.4, reference: 'op-1' });
    expect(url?.startsWith(PAYFAST_SIMULATED_BASE)).toBe(true);
    expect(url).toContain('amount=123.40');
    expect(url).toContain('currency=ZAR');
    expect(url).toContain('item_name=op-1');
  });

  it('uses the generic simulated checkout for TWD', () => {
    const url = buildSimulatedPaymentLink({ currency: 'TWD', amount: 100, reference: 'op-2' });
    expect(url?.startsWith(GENERIC_SIMULATED_BASE)).toBe(true);
    expect(url).toContain('currency=TWD');
  });

  it('returns null for an invalid amount or empty reference', () => {
    expect(buildSimulatedPaymentLink({ currency: 'TWD', amount: 0, reference: 'x' })).toBeNull();
    expect(buildSimulatedPaymentLink({ currency: 'TWD', amount: Number.NaN, reference: 'x' })).toBeNull();
    expect(buildSimulatedPaymentLink({ currency: 'ZAR', amount: 10, reference: '   ' })).toBeNull();
  });
});
