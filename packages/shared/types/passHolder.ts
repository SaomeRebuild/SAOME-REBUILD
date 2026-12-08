/**
 * Public wallet-holder registration contract, separate from dashboard members.
 * Holders do not authenticate; contact fields support delivery and display.
 * Persistence targets pass_holders, not platform members.
 */
import type { CardLanguage, CardType, Currency } from '../schemas/card';

/** Public tier projection. Null costs hide unavailable billing periods; both null is invalid. */
export interface PublicMembershipTier {

  name: string;

  rewards: ReadonlyArray<{ label: string; value: string }>;

  monthlyCost: number | null;

  yearlyCost: number | null;

  durationType: 'monthly' | 'yearly';
}

/**
 * Anonymous-safe purchase limits from template settings.
 * unitAmount currency buys unitPoints points; unconfigured templates omit this.
 */
export interface PublicGiftCardConfig {

  unitAmount: number;

  unitPoints: number;

  checkoutMinPoints: number;

  checkoutMaxPoints: number;

  checkoutMinAmount: number;

  checkoutMaxAmount: number;
}

export interface PublicPassTemplate {

  id: string;

  name: string;

  cardType: CardType;

  logoText: string;

  issuerName: string;

  /** Template language controls the public page regardless of browser preference. */
  language: CardLanguage;

  issuerLogo?: string;

  backgroundColor?: string;

  textColor?: string;

  currency?: Currency;

  isPaid?: boolean;

  membershipTiers?: ReadonlyArray<PublicMembershipTier>;

  /** Gift-card purchases are independent of the paid-membership isPaid flag. */
  giftCard?: PublicGiftCardConfig;
}

export interface MembershipTierSnapshot {

  index: number;

  name: string;

  /** Free memberships may have a tier name without a billing period. */
  durationType: 'monthly' | 'yearly' | null;

  paidAmount: number | null;

  currency: Currency;
}

export interface GiftCardSnapshot {

  points: number;

  amount: number;

  currency: Currency;

  unitAmount: number;

  unitPoints: number;

  checkoutMinPoints: number;

  checkoutMaxPoints: number;
}

export type PassHolderPhoneCountryCode = '+886' | '+27';

export interface PassHolderIssuance {
  passIdentifier?: string;

  downloadPage?: string;

  iPhoneUri?: string;

  androidUri?: string;
  barcodeValue?: string | null;

  issuedAt?: string;

  issuanceError?: string;
}

export interface PassHolderPayload {

  name: string;

  phoneCountryCode: PassHolderPhoneCountryCode;

  phoneNumber: string;

  birthday: string;

  email: string;

  selectedTierIndex?: number;

  /** Server derives the authoritative snapshot; clients must not supply prices. */
  membershipTierSnapshot?: MembershipTierSnapshot;

  paymentProvider?: 'payfast' | 'ecpay';

  /** Free registration uses not_required to avoid polluting pending payments. */
  paymentStatus?: 'pending' | 'completed' | 'failed' | 'not_required';

  purchasedPoints?: number;
}

export interface PassHolderService {

  getTemplate(id: string): Promise<PublicPassTemplate>;


  register(
    templateId: string,
    payload: PassHolderPayload,
  ): Promise<{
    ok: true;
    passHolderId: string;
    created: boolean;
    issuance?: PassHolderIssuance;
  }>;
}