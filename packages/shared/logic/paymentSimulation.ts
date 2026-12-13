/**
 * Simulated payment links (pure).
 *
 * @module shared/logic/paymentSimulation
 * @description Builds the URL encoded into the payment QR code the
 * tenant shows the customer. No real payment gateway is wired yet, so
 * the link only carries what a checkout page would need (currency,
 * amount, reference) and points at the provider's sandbox host.
 *
 * - ZAR  -> Payfast sandbox process URL (the provider South African
 *           tenants would use).
 * - TWD  -> a generic simulated checkout URL on the SAOME origin.
 *
 * No platform API is used, so React Native reuses this unchanged.
 */

export interface SimulatedPaymentLinkInput {
  currency: 'TWD' | 'ZAR';
  amount: number;
  /** Any stable reference (operation id, order id, ...). */
  reference: string;
}

/** Payfast sandbox endpoint used for ZAR simulation. */
export const PAYFAST_SIMULATED_BASE = 'https://sandbox.payfast.co.za/eng/process';
/** Generic simulated checkout endpoint used for TWD. */
export const GENERIC_SIMULATED_BASE = 'https://saome-frontend.josh1989213.workers.dev/simulated-payment';

/**
 * Build the payment link encoded in the QR code.
 *
 * @returns the URL, or `null` for an invalid amount / empty reference
 *          (never guesses a value).
 */
export function buildSimulatedPaymentLink(input: SimulatedPaymentLinkInput): string | null {
  const { currency, amount, reference } = input;
  if (!Number.isFinite(amount) || amount <= 0) return null;
  if (!reference.trim()) return null;
  const base = currency === 'ZAR' ? PAYFAST_SIMULATED_BASE : GENERIC_SIMULATED_BASE;
  const params = new URLSearchParams({
    amount: amount.toFixed(2),
    item_name: reference.trim(),
    currency,
    simulated: 'true',
  });
  return `${base}?${params.toString()}`;
}
