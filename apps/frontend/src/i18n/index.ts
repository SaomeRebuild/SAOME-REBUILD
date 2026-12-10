import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import { detectDeviceLanguage } from '@saome/shared/i18n/detectLanguage';
import authZhTW from './locales/auth.zh-TW';
import authEn from './locales/auth.en';
import dashboardZhTW from './locales/dashboard.zh-TW';
import dashboardEn from './locales/dashboard.en';
import passNotificationZhTW from './locales/passNotification.zh-TW';
import passNotificationEn from './locales/passNotification.en';
import themeZhTW from './locales/theme.zh-TW';
import themeEn from './locales/theme.en';
import landingZhTW from './locales/landing.zh-TW';
import landingEn from './locales/landing.en';
import legalZhTW from './locales/legal.zh-TW';
import legalEn from './locales/legal.en';
import pricingZhTW from './locales/pricing.zh-TW';
import pricingEn from './locales/pricing.en';
import navZhTW from './locales/nav.zh-TW';
import navEn from './locales/nav.en';
import memberZhTW from './locales/member.zh-TW';
import memberEn from './locales/member.en';
import cardBuilderZhTW from './locales/cardBuilder.zh-TW';
import cardBuilderEn from './locales/cardBuilder.en';
import cardEditorZhTW from './locales/cardEditor.zh-TW';
import cardEditorEn from './locales/cardEditor.en';
import passCardZhTW from './locales/passCard.zh-TW';
import passCardEn from './locales/passCard.en';
import confirmDraftZhTW from './locales/confirmDraft.zh-TW';
import confirmDraftEn from './locales/confirmDraft.en';
import logoUploadZhTW from './locales/logoUpload.zh-TW';
import logoUploadEn from './locales/logoUpload.en';
import iconUploadZhTW from './locales/iconUpload.zh-TW';
import iconUploadEn from './locales/iconUpload.en';
import backgroundUploadZhTW from './locales/backgroundUpload.zh-TW';
import backgroundUploadEn from './locales/backgroundUpload.en';
import colorPickerZhTW from './locales/colorPicker.zh-TW';
import colorPickerEn from './locales/colorPicker.en';
import tableCardZhTW from './locales/tableCard.zh-TW';
import tableCardEn from './locales/tableCard.en';
import passHolderZhTW from './locales/passHolder.zh-TW';
import passHolderEn from './locales/passHolder.en';
// 2026-10-13 — added for the StampCardImageComposer (L2 business component).
// Component-bound namespace shared by CardBuilder Step 3 pre-render and the
// future Scanner-side incremental writes. Per Rule 023 § 元件化原則.
import stampCardZhTW from './locales/stampCard.zh-TW';
import stampCardEn from './locales/stampCard.en';
// 2026-10-11 — added for `common.error.upstreamFailed` (BadGatewayError fallback)
// used by the global `errorHandler` middleware and the Step 8 banner.
import commonZhTW from './locales/common.zh-TW';
import commonEn from './locales/common.en';
import scannerZhTW from './locales/scanner.zh-TW';
import scannerEn from './locales/scanner.en';

const resources = {
  'zh-TW': {
    auth: authZhTW,
    dashboard: dashboardZhTW,
    passNotification: passNotificationZhTW,
    theme: themeZhTW,
    landing: landingZhTW,
    legal: legalZhTW,
    pricing: pricingZhTW,
    nav: navZhTW,
    member: memberZhTW,
    cardBuilder: cardBuilderZhTW,
    cardEditor: cardEditorZhTW,
    passCard: passCardZhTW,
    confirmDraft: confirmDraftZhTW,
    logoUpload: logoUploadZhTW,
    iconUpload: iconUploadZhTW,
    backgroundUpload: backgroundUploadZhTW,
    colorPicker: colorPickerZhTW,
    tableCard: tableCardZhTW,
    passHolder: passHolderZhTW,
    stampCard: stampCardZhTW,
    common: commonZhTW,
    scanner: scannerZhTW,
  },
  en: {
    auth: authEn,
    dashboard: dashboardEn,
    passNotification: passNotificationEn,
    theme: themeEn,
    landing: landingEn,
    legal: legalEn,
    pricing: pricingEn,
    nav: navEn,
    member: memberEn,
    cardBuilder: cardBuilderEn,
    cardEditor: cardEditorEn,
    passCard: passCardEn,
    confirmDraft: confirmDraftEn,
    logoUpload: logoUploadEn,
    iconUpload: iconUploadEn,
    backgroundUpload: backgroundUploadEn,
    colorPicker: colorPickerEn,
    tableCard: tableCardEn,
    passHolder: passHolderEn,
    stampCard: stampCardEn,
    common: commonEn,
    scanner: scannerEn,
  },
};

const LANGUAGE_KEY = 'saome.lang';

/** Read persisted language, mirroring the useTheme pattern. */
function getInitialLanguage(): string {
  try {
    const persisted = localStorage.getItem(LANGUAGE_KEY);
    if (persisted === 'en' || persisted === 'zh-TW') return persisted;
  } catch {
    // SSR or blocked localStorage — fall through
  }
  // Unauthenticated visitor: detect from browser language
  return detectDeviceLanguage();
}

/** Persist + change in one call. Used by all language switchers. */
export function setLanguage(lang: 'en' | 'zh-TW') {
  try {
    localStorage.setItem(LANGUAGE_KEY, lang);
  } catch {
    // SSR or blocked localStorage — ignore
  }
  void i18n.changeLanguage(lang);
}

/**
 * Switch i18n language WITHOUT persisting to localStorage.
 *
 * Used by the public "Get Pass" page (`/pass/:templateId`) to apply the
 * template-defined `language` for the duration of the page view without
 * polluting the visitor's authenticated preferences. When the visitor
 * later logs in to the dashboard, `getInitialLanguage()` will read their
 * saved preference (or browser locale) as usual — the public page's
 * override does NOT stick.
 *
 * Why a separate helper (vs reusing `setLanguage`):
 *   - `setLanguage` writes to localStorage; calling it from a public,
 *     unauthenticated page would lock a visitor into a template's
 *     language for every subsequent session, even after they navigate
 *     to the dashboard.
 *   - `applyPageLanguage` only calls `i18n.changeLanguage()`, which is
 *     in-memory + retained by react-i18next for the current i18n
 *     instance. A page reload reverts to the persisted preference.
 *
 * 2026-10-01 — added with the Q2 (template.language → i18n) fix.
 */
export function applyPageLanguage(lang: 'en' | 'zh-TW') {
  void i18n.changeLanguage(lang);
}

export { LANGUAGE_KEY };

// Do NOT use `void` here — Vite/Rollup tree-shakes unhandled promise rejections
// in production, causing i18n.init() to be silently dropped. Without init,
// all namespaces (dashboard, theme, etc.) return raw keys at render time.
i18n
  .use(initReactI18next)
  .init({
    resources,
    lng: getInitialLanguage(),
    fallbackLng: 'en',
    interpolation: {
      escapeValue: false,
    },
  });

export default i18n;
