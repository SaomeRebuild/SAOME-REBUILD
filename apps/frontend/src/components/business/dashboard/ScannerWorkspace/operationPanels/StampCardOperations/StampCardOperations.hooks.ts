import { useCallback, useMemo, useState } from 'react';
import type { ScannerLookupResponse } from '@saome/shared/schemas/scanner';
import { computeStampRewardDiscount } from '@saome/shared/logic/stampReward';
import { calculateStampCard, canGrantStamp, resolveStampAccrualMode } from '@saome/shared/logic/stampCard';
import { buildSimulatedPaymentLink } from '@saome/shared/logic/paymentSimulation';
import type { ScannerOperationDraft, ScannerSubmitResult } from '../../ScannerWorkspace.types';

export type PaymentMethod = 'cash' | 'card';

export interface StampCardOperationsState {
  mode: ReturnType<typeof resolveStampAccrualMode>;
  capacity: number | null;
  availableRewards: number;
  amount: string;
  setAmount: (v: string) => void;
  rewardsToUse: number;
  setRewardsToUse: (n: number) => void;
  rewardsTooMany: boolean;
  paymentMethod: PaymentMethod;
  setPaymentMethod: (m: PaymentMethod) => void;
  discount: number;
  payable: number;
  excessToBalance: number;
  rewardConfigInvalid: boolean;
  paymentLink: string | null;
  paymentPaid: boolean;
  markPaymentPaid: () => void;
  canStamp: boolean;
  stampDisabledReason: 'invalid_state' | 'no_capacity' | null;
  /** Why the checkout button is disabled (null = it can be pressed). */
  checkoutBlockedReason: 'noAmount' | 'rewardsTooMany' | 'rewardConfigInvalid' | 'paymentNotPaid' | null;
  submitCheckout: () => Promise<ScannerSubmitResult>;
  submitStamp: () => Promise<ScannerSubmitResult>;
  submitUnstamp: () => Promise<ScannerSubmitResult>;
  submitRefund: (method: PaymentMethod) => Promise<ScannerSubmitResult>;
}

/**
 * Derives everything the stamp panel shows from the lookup response and
 * the shared stamp logic. Holds no business rule of its own: the preview
 * is computed with the SAME shared functions the backend recomputes with.
 */
export function useStampCardOperations(params: {
  data: ScannerLookupResponse;
  onSubmit: (draft: ScannerOperationDraft) => Promise<ScannerSubmitResult>;
}): StampCardOperationsState {
  const { data, onSubmit } = params;
  const [amount, setAmount] = useState('');
  const [rewardsToUse, setRewardsToUseRaw] = useState(0);
  const [paymentMethod, setPaymentMethodRaw] = useState<PaymentMethod>('cash');
  const [paymentPaid, setPaymentPaid] = useState(false);

  const mode = resolveStampAccrualMode({
    stampAccrualMode: data.stampAccrualMode,
  });
  const calc = calculateStampCard(data.stampGridRows ?? undefined, data.snapshot.metrics.stampCount, data.snapshot.metrics.stampRewardsRedeemed);
  const capacity = calc?.capacity ?? null;
  const availableRewards = data.availableStampRewards;
  const rewardsTooMany = rewardsToUse > availableRewards;

  const parsedAmount = Number(amount);
  const subtotal = Number.isFinite(parsedAmount) && parsedAmount > 0 ? parsedAmount : 0;

  const reward = useMemo(() => (data.stampReward && rewardsToUse > 0
    ? computeStampRewardDiscount({
      rewardType: data.stampReward.rewardType,
      rewardValue: data.stampReward.rewardValue,
      maxDiscountAmount: data.stampReward.maxDiscountAmount,
      rewardsToUse,
      subtotal,
    })
    : { discount: 0, excessToBalance: 0, perReward: [] as number[] }), [data.stampReward, rewardsToUse, subtotal]);
  const rewardConfigInvalid = data.stampReward !== null && rewardsToUse > 0 && reward === null;
  const discount = reward?.discount ?? 0;
  const excessToBalance = reward?.excessToBalance ?? 0;
  const payable = Math.max(0, Math.round((subtotal - discount) * 100) / 100);

  const paymentLink = useMemo(() => {
    if (paymentMethod !== 'card' || payable <= 0) return null;
    return buildSimulatedPaymentLink({
      currency: data.currency === 'ZAR' ? 'ZAR' : 'TWD',
      amount: payable,
      reference: `${data.passHolderId}-${Math.round(payable * 100)}`,
    });
  }, [paymentMethod, payable, data.currency, data.passHolderId]);

  const setRewardsToUse = useCallback((n: number) => {
    setRewardsToUseRaw(Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), 100) : 0);
  }, []);
  const setPaymentMethod = useCallback((m: PaymentMethod) => {
    setPaymentMethodRaw(m);
    setPaymentPaid(false);
  }, []);

  const grant = canGrantStamp(calc);

  // Why the checkout button is disabled. The button used to silently do
  // nothing; staff need to know WHICH precondition is missing.
  const checkoutBlockedReason: StampCardOperationsState['checkoutBlockedReason'] =
    subtotal <= 0 ? 'noAmount'
    : rewardsTooMany ? 'rewardsTooMany'
    : rewardConfigInvalid ? 'rewardConfigInvalid'
    : paymentMethod === 'card' && !paymentPaid ? 'paymentNotPaid'
    : null;

  const submitCheckout = useCallback(async (): Promise<ScannerSubmitResult> => {
    if (checkoutBlockedReason) return { ok: false, operation: null };
    return onSubmit({ kind: 'stamp_checkout', amount: subtotal, rewardsToUse, paymentMethod });
  }, [checkoutBlockedReason, subtotal, onSubmit, rewardsToUse, paymentMethod]);

  const submitStamp = useCallback(async (): Promise<ScannerSubmitResult> => (grant.allowed
    ? onSubmit({ kind: 'stamp', stamps: 1 })
    : { ok: false, operation: null }), [grant.allowed, onSubmit]);
  const submitUnstamp = useCallback(async (): Promise<ScannerSubmitResult> => (data.snapshot.metrics.stampCount > 0
    ? onSubmit({ kind: 'unstamp', stamps: 1 })
    : { ok: false, operation: null }), [data.snapshot.metrics.stampCount, onSubmit]);

  const submitRefund = useCallback(async (method: PaymentMethod): Promise<ScannerSubmitResult> => {
    if (subtotal <= 0) return { ok: false, operation: null };
    return onSubmit({
      kind: 'stamp_refund',
      amount: subtotal,
      paymentMethod: method,
      stampBalanceToReverse: Math.min(excessToBalance, data.snapshot.metrics.stampBalance),
      rewardsToReverse: Math.min(rewardsToUse, data.snapshot.metrics.stampRewardsRedeemed),
    });
  }, [subtotal, onSubmit, excessToBalance, rewardsToUse, data.snapshot.metrics]);

  return {
    mode,
    capacity,
    availableRewards,
    amount,
    setAmount,
    rewardsToUse,
    setRewardsToUse,
    rewardsTooMany,
    paymentMethod,
    setPaymentMethod,
    discount,
    payable,
    excessToBalance,
    rewardConfigInvalid,
    paymentLink,
    paymentPaid,
    markPaymentPaid: () => setPaymentPaid(true),
    canStamp: grant.allowed,
    stampDisabledReason: grant.allowed ? null : grant.reason as 'invalid_state' | 'no_capacity',
    checkoutBlockedReason,
    submitCheckout,
    submitStamp,
    submitUnstamp,
    submitRefund,
  };
}
