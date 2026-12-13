import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const sharedRoot = path.resolve(__dirname, '../../packages/shared')
const rootNodeModules = path.resolve(__dirname, '../../node_modules')

// More specific alias MUST come before generic ones — Vite matches array form
// by declaration order; the first match wins (prefix matching).
const alias = [
  { find: 'zustand', replacement: path.resolve(rootNodeModules, 'zustand') },
  { find: /^@saome\/shared\/schemas\/auth$/, replacement: path.resolve(sharedRoot, 'schemas/auth.ts') },
  { find: /^@saome\/shared\/schemas\/member$/, replacement: path.resolve(sharedRoot, 'schemas/member.ts') },
  { find: /^@saome\/shared\/schemas\/order$/, replacement: path.resolve(sharedRoot, 'schemas/order.ts') },
  { find: /^@saome\/shared\/schemas\/pass$/, replacement: path.resolve(sharedRoot, 'schemas/pass.ts') },
  { find: /^@saome\/shared\/schemas\/cardBuilder$/, replacement: path.resolve(sharedRoot, 'schemas/cardBuilder.ts') },
  { find: /^@saome\/shared\/schemas\/card$/, replacement: path.resolve(sharedRoot, 'schemas/card/index.ts') },
  // 2026-10-14 — Option B: stamp card image composition. Required by
  // uploadStampCardImage.ts and the Step 8 publish hook (Decision
  // 2026-10-14). Must come BEFORE generic `@saome/shared/schemas` per
  // Rule 016 § Vite 8.x alias 順序.
  { find: /^@saome\/shared\/schemas\/stampCard$/, replacement: path.resolve(sharedRoot, 'schemas/stampCard.ts') },
  { find: /^@saome\/shared\/schemas\/scanner$/, replacement: path.resolve(sharedRoot, 'schemas/scanner.ts') },
  { find: /^@saome\/shared\/logic\/scannerActions$/, replacement: path.resolve(sharedRoot, 'logic/scannerActions.ts') },
  { find: /^@saome\/shared\/logic\/stampReward$/, replacement: path.resolve(sharedRoot, 'logic/stampReward.ts') },
  { find: /^@saome\/shared\/logic\/stampCard$/, replacement: path.resolve(sharedRoot, 'logic/stampCard.ts') },
  { find: /^@saome\/shared\/logic\/paymentSimulation$/, replacement: path.resolve(sharedRoot, 'logic/paymentSimulation.ts') },
  { find: /^@saome\/shared\/schemas$/, replacement: path.resolve(sharedRoot, 'schemas/index.ts') },
  { find: /^@saome\/shared\/logic\/member$/, replacement: path.resolve(sharedRoot, 'logic/member.ts') },
  { find: /^@saome\/shared\/logic\/order$/, replacement: path.resolve(sharedRoot, 'logic/order.ts') },
  { find: /^@saome\/shared\/logic\/pass$/, replacement: path.resolve(sharedRoot, 'logic/pass.ts') },
  { find: /^@saome\/shared\/logic\/tableCard$/, replacement: path.resolve(sharedRoot, 'logic/tableCard.ts') },
  { find: /^@saome\/shared\/logic\/imageCrop$/, replacement: path.resolve(sharedRoot, 'logic/imageCrop.ts') },
  { find: /^@saome\/shared\/logic\/color$/, replacement: path.resolve(sharedRoot, 'logic/color.ts') },
  { find: /^@saome\/shared\/logic\/links$/, replacement: path.resolve(sharedRoot, 'logic/links.ts') },
  { find: /^@saome\/shared\/logic\/cardSettings$/, replacement: path.resolve(sharedRoot, 'logic/cardSettings.ts') },
  { find: /^@saome\/shared\/logic$/, replacement: path.resolve(sharedRoot, 'logic/index.ts') },
  { find: /^@saome\/shared\/logic\/cardSettings$/, replacement: path.resolve(sharedRoot, 'logic/cardSettings.ts') },
  { find: /^@saome\/shared\/logic\/locations$/, replacement: path.resolve(sharedRoot, 'logic/locations.ts') },
  // 2026-10-13 — stamp card image composition (Phase 2). Must come BEFORE
  // generic `@saome/shared/logic` per Rule 016 § Vite 8.x alias 順序.
  { find: /^@saome\/shared\/logic\/stampCardImage$/, replacement: path.resolve(sharedRoot, 'logic/stampCardImage.ts') },
  { find: /^@saome\/shared\/logic\/stamp-card$/, replacement: path.resolve(sharedRoot, 'logic/stamp-card.ts') },
  // 2026-10-23 — gift-card purchase math (points → amount + fences).
  // Shared with the backend register path so the price preview and the
  // charge can never disagree. Must come BEFORE generic
  // `@saome/shared/logic` per Rule 016 § Vite 8.x alias 順序.
  { find: /^@saome\/shared\/logic\/giftCardPurchase$/, replacement: path.resolve(sharedRoot, 'logic/giftCardPurchase.ts') },
  // 2026-10-23 — money formatting for the gift-card purchase section
  // (rate unit, amount fences, derived price, CTA). ONE formatter so
  // these figures cannot drift into different formats. Must come
  // BEFORE generic `@saome/shared/logic` per Rule 016 § Vite 8.x alias 順序.
  { find: /^@saome\/shared\/logic\/currency$/, replacement: path.resolve(sharedRoot, 'logic/currency.ts') },
  { find: /^@saome\/shared\/logic$/, replacement: path.resolve(sharedRoot, 'logic/index.ts') },
  // 2026-10-24 - Pass runtime value domain (event ledger / snapshot /
  // formatter). Must come BEFORE generic `@saome/shared/logic` and
  // `@saome/shared/schemas` per Rule 016 § Vite 8.x alias 順序.
  { find: /^@saome\/shared\/logic\/passValueCalculator$/, replacement: path.resolve(sharedRoot, 'logic/passValueCalculator.ts') },
  { find: /^@saome\/shared\/logic\/passFieldFormatter$/, replacement: path.resolve(sharedRoot, 'logic/passFieldFormatter.ts') },
  { find: /^@saome\/shared\/logic\/passExpiry$/, replacement: path.resolve(sharedRoot, 'logic/passExpiry.ts') },
  // 2026-10-27 - Discount tier resolution + amount formatting (shared
  // between the Wallet payload and the editor preview). Must come
  // BEFORE generic `@saome/shared/logic` per Rule 016 § Vite 8.x alias
  // ordering.
  { find: /^@saome\/shared\/logic\/spendTier$/, replacement: path.resolve(sharedRoot, 'logic/spendTier.ts') },
  // 2026-10-27 - Visit count "number + unit" formatter (shared
  // between the Wallet payload and the editor preview). Must come
  // BEFORE generic `@saome/shared/logic` per Rule 016 § Vite 8.x alias
  // ordering.
  { find: /^@saome\/shared\/logic\/visitCount$/, replacement: path.resolve(sharedRoot, 'logic/visitCount.ts') },
  // 2026-11-07 - Multipass tier resolution + the three multipass
  // face-field formatters (shared between the Wallet payload and the
  // editor preview). Must come BEFORE generic `@saome/shared/logic`
  // per Rule 016 § Vite 8.x alias ordering.
  { find: /^@saome\/shared\/logic\/multipassTier$/, replacement: path.resolve(sharedRoot, 'logic/multipassTier.ts') },
  { find: /^@saome\/shared\/schemas\/passValues$/, replacement: path.resolve(sharedRoot, 'schemas/passValues.ts') },
  { find: /^@saome\/shared\/types\/member$/, replacement: path.resolve(sharedRoot, 'types/member.ts') },
  { find: /^@saome\/shared\/types\/order$/, replacement: path.resolve(sharedRoot, 'types/order.ts') },
  { find: /^@saome\/shared\/types\/pass$/, replacement: path.resolve(sharedRoot, 'types/pass.ts') },
  { find: /^@saome\/shared\/types\/imageCrop$/, replacement: path.resolve(sharedRoot, 'types/imageCrop.ts') },
  { find: /^@saome\/shared\/types\/passHolder$/, replacement: path.resolve(sharedRoot, 'types/passHolder.ts') },
  { find: /^@saome\/shared\/types$/, replacement: path.resolve(sharedRoot, 'types/index.ts') },
  { find: /^@saome\/shared\/constants\/role$/, replacement: path.resolve(sharedRoot, 'constants/role.ts') },
  { find: /^@saome\/shared\/constants\/card-images$/, replacement: path.resolve(sharedRoot, 'constants/card-images.ts') },
  { find: /^@saome\/shared\/constants\/card-fields$/, replacement: path.resolve(sharedRoot, 'constants/card-fields.ts') },
  { find: /^@saome\/shared\/constants\/color-presets$/, replacement: path.resolve(sharedRoot, 'constants/color-presets.ts') },
  { find: /^@saome\/shared\/constants\/crop-interaction$/, replacement: path.resolve(sharedRoot, 'constants/crop-interaction.ts') },
  { find: /^@saome\/shared\/constants\/card-back-fields$/, replacement: path.resolve(sharedRoot, 'constants/card-back-fields.ts') },
  { find: /^@saome\/shared\/constants\/r2$/, replacement: path.resolve(sharedRoot, 'constants/r2.ts') },
  { find: /^@saome\/shared\/constants\/balancePreview$/, replacement: path.resolve(sharedRoot, 'constants/balancePreview.ts') },
  { find: /^@saome\/shared\/constants\/cashbackPreviewAmounts$/, replacement: path.resolve(sharedRoot, 'constants/cashbackPreviewAmounts.ts') },
  { find: /^@saome\/shared\/constants\/discountPreviewAmounts$/, replacement: path.resolve(sharedRoot, 'constants/discountPreviewAmounts.ts') },
  { find: /^@saome\/shared\/constants\/couponPreviewAmounts$/, replacement: path.resolve(sharedRoot, 'constants/couponPreviewAmounts.ts') },
  { find: /^@saome\/shared\/constants\/gift-card$/, replacement: path.resolve(sharedRoot, 'constants/gift-card.ts') },
  // 2026-10-24 — header slot single source (cardType → kind → key/testId).
  // Must come BEFORE generic `@saome/shared/constants` per Rule 016 §
  // Vite 8.x alias 順序.
  { find: /^@saome\/shared\/constants\/headerSlots$/, replacement: path.resolve(sharedRoot, 'constants/headerSlots.ts') },
  // 2026-10-27 - Visit count demo value (editor + template library
  // preview). Must come BEFORE generic `@saome/shared/constants` per
  // Rule 016 § Vite 8.x alias 順序.
  { find: /^@saome\/shared\/constants\/visitCountPreview$/, replacement: path.resolve(sharedRoot, 'constants/visitCountPreview.ts') },
  { find: /^@saome\/shared\/constants\/table-card$/, replacement: path.resolve(sharedRoot, 'constants/table-card.ts') },
  { find: /^@saome\/shared\/constants\/membership-card$/, replacement: path.resolve(sharedRoot, 'constants/membership-card.ts') },
  { find: /^@saome\/shared\/constants\/coupon-card$/, replacement: path.resolve(sharedRoot, 'constants/coupon-card.ts') },
  // 2026-10-13 — stamp card image composition (Phase 2). Must come BEFORE
  // generic `@saome/shared/constants` per Rule 016 § Vite 8.x alias 順序.
  { find: /^@saome\/shared\/constants\/stampCard$/, replacement: path.resolve(sharedRoot, 'constants/stampCard.ts') },
  { find: /^@saome\/shared\/constants\/stamp-card$/, replacement: path.resolve(sharedRoot, 'constants/stamp-card.ts') },
  { find: /^@saome\/shared\/constants$/, replacement: path.resolve(sharedRoot, 'constants/index.ts') },
  { find: /^@saome\/shared\/i18n\/detectLanguage$/, replacement: path.resolve(sharedRoot, 'i18n/detectLanguage.ts') },
  { find: /^@saome\/shared\/i18n\/zh-TW$/, replacement: path.resolve(sharedRoot, 'i18n/zh-TW.ts') },
  { find: /^@saome\/shared\/i18n\/en$/, replacement: path.resolve(sharedRoot, 'i18n/en.ts') },
  { find: /^@saome\/shared\/i18n$/, replacement: path.resolve(sharedRoot, 'i18n/index.ts') },
  { find: /^@saome\/shared\/bdd$/, replacement: path.resolve(sharedRoot, 'bdd/index.ts') },
  { find: '@saome/shared', replacement: path.resolve(sharedRoot, 'index.ts') },
  { find: '@', replacement: path.resolve(__dirname, './src') },
];

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias,
  },
  server: {
    proxy: {
      '/api': {
        // Bug-7 fix dev mode: proxy same-origin /api to production backend.
        // Cookies will be set as same-origin by the browser, sidestepping the
        // `SameSite=Lax` cross-site rejection. Production frontend deploys
        // don't use this proxy and hit the backend directly.
        target: 'http://127.0.0.1:8789',
        changeOrigin: true,
      },
    },
  },
})