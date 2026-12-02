# Task 5 progress

> **Current state (2026-12-01): 5K (manual card link, "Cartão em até 3x sem juros") is DONE** (5K-1 to 5K-4, 5K-4a, 5K-4b). **5J Mercado Pago is ON HOLD. Stripe card is OFF** (code kept, Worker refuses `card`). **Next step: 5I** (release readiness and the single Netlify push).

Last updated: 2026-12-01. Full spec: `docs/task5-payments-spec.md`.

## Where we stopped (2026-12-01)

- 5K hand check on `http://localhost:8889`: **DONE, PASSED** (results below). `cardEnabled` is now `true` (footer shows the card text).
- Nothing committed, pushed or deployed. Next: owner commits in GitHub Desktop, then 5I. The `CLAUDE.md` release order is updated for 5K.
- How to restart for a local hand check (two PowerShell windows):
  - `$env:LOCAL_DEV_ADMIN='true'; netlify dev --port 8889 --offline`
  - `npm run worker:dev`

## 5K-4 hand check results (2026-12-01): PASSED

- Minimum setting: R$ 5.000 greys out the card in the checkout; 0 = normal.
- Card link order **PB-1255**: thank-you page OK, no Pix data, no customer phone shown.
- Second browser sees the bag as **"Reservada"**.
- Admin card: "Valor para o link", "Copiar valor", "Abrir WhatsApp da cliente", "Reservada até …" (this last one was missing; bug fixed in 5K-4a).
- Confirmar pagamento on the card link order → **Pago**, bag sold.
- Pix **PB-1297**: Confirmar Pix (now the `confirm_payment` action) → **Pago**.
- Cancel **PB-1298** → bag free again.
- **PB-1299** expired in the local DBs: yellow warning shown, the cron sent `expire`, bag released; late confirm → **Pago**.
- Termos and Privacidade texts OK.
- Re-check after the 5K-4b fixes (CEP/state, navbar on order pages, WhatsApp button first): OK.
- Learned: with `PAYMENTS_MODE=off` the cron does nothing at all (no expiry). See the release order in `CLAUDE.md`.

## Hand check results (2026-11-29 / 2026-11-30): PASSED

- Local login ("Entrar como administradora local (teste)") with the "MODO LOCAL" banner.
- Visão geral: "Aguardando Pix" = 1, PB-0628 listed in "Precisa de atenção".
- Confirmar Pix on PB-0628: **Pago / Em preparação**, Bolsa Afrodite marked **sold** (checked in the local DB).
- PB-0628 dropdown → "Enviado" survives a page reload.
- Gap 4: Bolsa Afrodite → Editar → "Disponível" → Salvar is blocked with the "pedido pago" message.
- Two-browser test (real local Pix checkout, Worker running):
  - Customer A got the Pix QR: **PB-0775, Aguardando Pix**.
  - Customer B sees Bolsa Anfitrite as **"Reservada"** and cannot add it to the cart.
  - Admin shows "Aguardando Pix" = 1.
  - This answers the open question: during a waiting Pix order, a second customer cannot buy the bag (Worker 24h Pix hold, one hold per bag).
- Fix found during the test: the local Worker read the Pix settings from the live site (live settings don't have the new Pix fields yet), so "Gerar Pix" failed with "As instruções do Pix não estão disponíveis agora."
  - `getPixSettings` (`cloudflare/orders.mjs:284`) now reads `NETLIFY_ORDERS_BASE_URL` first, then `NETLIFY_BASE_URL` (same as orders, `orders.mjs:63`). Production is unchanged because `NETLIFY_ORDERS_BASE_URL` is only set in `.dev.vars`.
  - 2 tests added in `cloudflare/orders.test.mjs` (variable set / not set).
  - Note: `NETLIFY_BASE_URL` must stay https (`cloudflare/worker.mjs:88`), so don't override it with `http://localhost:8889` on the command line; that breaks the availability checks.

## Done (5A–5H, local only, nothing deployed)

- **5A–5B:** payments spec; Netlify DB orders migration, atomic PB-0001 numbers, `pix_city` / `seller_whatsapp` settings.
- **5C:** private orders API (Worker secret for internal writes, Netlify Identity admin for dashboard) and guarded mark-sold.
- **5D:** Worker `POST /api/orders`: reservation checks, server prices in centavos, Frenet recalculation, 10% Pix discount on bags only, `PAYMENTS_MODE`.
- **5E:** reservation lifecycle: Pix 24h hold, cron + lazy expiry, card expiry extension, order-scoped release.
- **5F:** Stripe Checkout in test mode (card only, BRL, 2h session), signed webhook, D1 migration 0004.
- **5G:** checkout with Cartão/Pix only, contact and address fields, Pix page (BR Code with own CRC16, QR, WhatsApp), card success/cancel pages, customer access token (hash only, Bearer, safe fields, no-referrer), idempotent card cancel that never cancels a paid session.
  - Fixes after review: order link uses `#pedido=` (not `access_token=`); `_redirects` routes for `/checkout/success`, `/checkout/cancel`, `/pedido/*`; status endpoint returns Pix instructions while waiting for Pix; BR Code reference `PB0001` (screen shows `PB-0001`); popup text "Cartão ou Pix"; React page tests.

## Site footer + policy pages (2026-11-30, front end only): DONE

- New footer `src/components/SiteFooter.jsx`, minimalist (4 columns: brand + WhatsApp/e-mail icons, Institucional, Formas de pagamento, Redes sociais + "Siga no Instagram"; bottom bar with the only address on the page: "Jardim Camburi, Vitória/ES – CEP 29090-030"). No CPF/CNPJ, no street name, no horário.
- 4 policy pages via `src/components/PolicyPage.jsx`: `/politica-de-envio`, `/trocas-e-devolucoes` (trocas por defeito, 7 dias com fotos, controle de qualidade, "Cuidados", CDC line; no "arrependimento"), `/termos-e-condicoes`, `/politica-de-privacidade`. Routes in `App.jsx` (no router package), 4 lines added to `public/_redirects`.
- All store data and texts in `src/content/storeInfo.js`. `cardEnabled: false` shows only Pix (now `true` since 5K-4).
- Checked: free PAC rule matches the checkout (Worker `applyFreePacPromotion`: bags >= `freePacItems`, default 2). That number is editable in the admin; if she changes it, also change the Política de envio text.
- Tests: `src/components/footer-pages.test.js` (10).
- Note: running `npm test` while Netlify Dev is open can make the browser page go blank (Vite cache "504 Outdated Optimize Dep"). Restart Netlify Dev to fix it.

## Current test result

`npm test` (runs test files one at a time), 2026-12-01 after 5K-4 (`cardEnabled` true): **202 tests**. With Netlify Dev: 202 passed, 0 failed, 0 skipped.
(Before: 163 → 165 after 5K-1 → 179 after 5K-1b + 5K-2 → 193 after 5K-3 → 194 after 5K-4a → 202.)
The Netlify DB tests need the local database running: start Netlify Dev first (`netlify dev --port 8889 --offline`), otherwise those tests show as skipped.

## Migrations applied locally

- Netlify DB (localhost): `20261112095000_create_products_and_store_settings`, `20261129090000_create_orders_and_payment_settings`, `20261129190000_add_customer_order_access_token_hash`, `20261201090000_add_card_link_payment` (5K-1).
- **`20261201090000_add_card_link_payment` is applied ONLY to the local database on this computer.** On another computer, run `netlify database migrations apply` once before testing.
- D1 `--local`: `0001` through `0005`.
- Nothing applied remotely or in production.

## 5H — dashboard integration: DONE

### Findings (planning step)

- The dashboard never called an order PUT. The Pedidos list starts empty (`useState([])`, nothing loads it) and the status dropdown only changes React state.
- The only old PUT is `PUT /api/products`, used by `markSold()` and by Editar → Vendida in `saveProduct()` (`src/components/OwnerDashboard.jsx`). The server already refuses setting `sold` that way (409), so **Marcar vendida is broken today** until Part 2.
- `pendingCount` counts the label `'Aguardando confirmação'`, which no real order has.
- Decision: keep `PUT /api/products` (needed to edit name/price/photos) with its restrictions.

### API the dashboard must use (Netlify Identity `admin` role, cookie)

- `GET /api/admin/orders` → `{ orders: [...] }` with `id`, `orderNumber`, `paymentMethod`, `paymentStatus`, `orderStatus`, cents amounts, `shippingOption`, `items`, customer name/email/phone/address, `createdAt`/`updatedAt`.
- `POST`/`PATCH /api/admin/orders` body:
  - `{ action: 'fulfillment', orderId, orderStatus }`
  - `{ action: 'confirm_pix', orderId }` → `pago` + "Em preparação", bags sold, hold released.
  - `{ action: 'cancel', orderId }` → Pix only; `cancelado` + "Cancelado", hold released.
  - Response `{ order, idempotent, reservationAction }` or `{ error }` (400/404/409/500/503). A 503 after a release failure is safe to retry.
- `POST /api/admin/products/mark-sold` with `{ productId }`: open Pix order → confirmed; open card order → 409 "Pagamento por cartão em andamento"; no order → bag sold.

### Rules (server, done in Part 1)

- Pix confirm: allowed while `aguardando_pix`; late (after 24h hold / `expirado`) only if the bag is still `available` and the Worker hook says it is free, otherwise 409 "Bolsa não está mais disponível – devolva o Pix ao cliente". Worker down → 503.
- Pix cancel: allowed unless `pago`; releases the hold; repeat is safe.
- Card orders: the seller cannot confirm or cancel them. Open card order → 409 "Pagamento por cartão em andamento". Already closed card order → idempotent, no release.
  - Checked: abandoned/expired Stripe sessions are handled automatically. Webhook `checkout.session.expired` → order `expirado`/"Cancelado" + bags released. Cron (every 5 min, only when `PAYMENTS_MODE` is not `off`) asks Stripe about expired card holds: paid → mark paid; expired → expire + release; unknown → keeps the hold and retries. Customer "cancel" return → `cancelado`, bag goes back to her normal reservation.
- Fulfillment: "Em preparação" / "Enviado" / "Entregue" only when `pago` (moving between them is allowed, also back). "Aguardando pagamento" never by hand. "Cancelado" only through the cancel action. `cancelado`/`expirado` orders cannot change. Same status again → idempotent 200.
- `PUT /api/products`: cannot set `sold` (use mark-sold); cannot set a sold bag back to `available` when a paid order contains it (409 "Esta bolsa tem um pedido pago. Não é possível voltar para \"Disponível\".").

### Part 1 — server fixes + API tests: DONE

- Gap 1: `admin-orders.mjs` now passes `checkLatePixAvailability` (shared helper moved to `netlify/lib/reservation-actions.mjs`; `internal-orders.mjs` uses the same helper).
- Gap 2: `cancelDashboardOrder` refuses open card orders.
- Gap 3: `changeFulfillment` runs in a transaction with the rules above.
- Gap 4: `products.mjs` PUT guard with `canSetAvailableWithGenericWrite` / `productHasPaidOrder` (`netlify/lib/product-status.mjs`).
- Tests added in `netlify/tests/orders-api-5c.test.mjs` (7 new): available-guard rules, late Pix wiring + helper (local Worker only, fails closed), late Pix refused when sold / 503 when Worker down, Pix cancel vs card cancel refused + refused confirmations, fulfillment allowed/refused table, paid-order lookup.
  - Note: Gap 4 is tested through its helper functions, not through a real HTTP call to `products.mjs` (that module connects to the DB on import). Check it by hand in Part 2 with Netlify Dev.

### Part 2 — dashboard UI + React tests: DONE

- `src/data/admin-orders.js` (no React): `allowedActions`, `needsAttention`, `loadOrders`, `confirmPix`, `cancelOrder`, `setFulfillment`, `markProductSold`, `productSavePlan`, cents/address/label formatting. Request functions take `{ fetchImpl }`.
- `OwnerDashboard.jsx`: orders load together with products/settings (an orders error shows on Pedidos/overview without hiding products). New exported `OrderCard` and `AttentionList`. Confirmar Pix (also "atrasado" for `expirado` Pix) and Cancelar pedido (only `aguardando_pix`) with Portuguese confirm popups; dropdown saves via `fulfillment`, only allowed choices, locked unless `pago`; Marcar vendida → mark-sold; Editar → Vendida → PUT with old status, then mark-sold; "Aguardando Pix" count + "Precisa de atenção" from real `aguardando_pix`; server errors shown in the notice; one request at a time, buttons disabled meanwhile; "exemplo" chip and preview texts removed.
- Tests: `src/data/admin-orders.test.js` (12, fake fetch) and `src/components/owner-dashboard.test.js` (7, SSR).
- Hand check of the Pedidos page and Gap 4 on localhost:8889: owner does it herself (steps given in chat 2026-11-29). Local test order PB-0628 (Bolsa Afrodite) created in the localhost DB for it.
- Local hand-check tools (2026-11-29):
  - Worker CORS: fixed local list `LOCAL_DEV_ORIGINS` (5173, 8889); `npm run worker:dev` now uses `LOCAL_DEV_ORIGIN:http://localhost:8889`.
  - Local test admin: `netlify/lib/local-admin.mjs`, used by all 6 admin functions. Fake admin only when `LOCAL_DEV_ADMIN === 'true'` AND `NETLIFY_DEV === 'true'` AND deploy context `dev` AND request host localhost. Set `LOCAL_DEV_ADMIN` only in the PowerShell window (`$env:LOCAL_DEV_ADMIN='true'`), never in a file. Page button + "MODO LOCAL" banner live in `src/components/LocalDevAdmin.jsx`, only behind `import.meta.env.DEV`; checked that `npm run build` contains none of it.
  - Never use `netlify dev` without `--offline`: it downloads the live site's env var values.

Original plan (kept for reference):

1. New helper `src/data/admin-orders.js` (no React): `allowedActions(order)` (which buttons and which dropdown choices), and `loadOrders`, `confirmPix`, `cancelOrder`, `setFulfillment`, `markProductSold` taking an injectable `fetch`.
2. `OwnerDashboard.jsx`:
   - Load `GET /api/admin/orders` together with products/settings.
   - Each order: PB number, bags (item snapshots), totals from cents, shipping, customer contact/address, payment and order status. Remove the "exemplo" chip.
   - "Confirmar Pix" and "Cancelar pedido" buttons only for Pix orders waiting for payment (or `expirado` Pix for late confirm), with a confirm popup.
   - Dropdown saves via `fulfillment`, shows only allowed choices; disabled for unpaid/cancelled orders.
   - "Marcar vendida" → `POST /api/admin/products/mark-sold`, then reload products/orders.
   - Editar → Vendida: save other fields with PUT (keep the old status), then call mark-sold.
   - "Aguardando Pix" count and "Precisa de atenção" from real `aguardando_pix` orders.
   - Show server errors (Portuguese) in the notice.
3. Tests: React SSR tests (same style as `src/components/payment-pages.test.js`) for buttons per order state (Pix waiting, card waiting, paid, cancelled) and dropdown choices; helper tests with a fake `fetch` (right route/body, error text shown).
4. Run `npm test` (Netlify Dev running), then hand check the dashboard on localhost:8889.

## Next

- 5I: release readiness and the single Netlify push (order in `CLAUDE.md`).
- 5I pre-flight: added PAYMENTS_MODE off to wrangler.jsonc.
- 5I step 3: D1 0003-0005 applied --remote on 2026-12-02; backup + bookmark in Desktop\poucas-backups.
- 5I step 4: Worker deployed with PAYMENTS_MODE off on 2026-12-02; rollback ID saved in Desktop\poucas-backups.
- 5I step 7: Worker deployed with PAYMENTS_MODE test on 2026-12-02.
- 5I step 7 bugs (2026-12-02): (1) "Gerar Pix" failed with "Não foi possível sincronizar o pedido agora" = Netlify answered 401: WORKER_SHARED_SECRET differed between Worker and Netlify. Owner re-set it on both sides (copied with double-click, no extra spaces) and redeployed Netlify; Pix then worked (checked in a bank app). Old Worker rollback IDs have the old secret: don't roll back, redeploy with PAYMENTS_MODE instead. (2) "Cancelar pedido" never freed the bag ("Não foi possível liberar a reserva agora."; D1 kept order_id on bag-18 and bag-12, cron frees them after 24h). Cause: `netlify/lib/reservation-actions.mjs` treated "no CONTEXT" as local, but Netlify Functions get no CONTEXT at runtime, so live release / mark-sold release / late Pix check were never sent to the https Worker. Fixed locally: local only when `NETLIFY_DEV === 'true'` or `CONTEXT === 'dev'`; 5 tests with a live-like env. 207 tests pass, build OK. **Needs one Netlify redeploy (not done).**

## Later (after 5I)

- Notify the owner of every new order (Pix and card link), e.g. by email or Telegram; WhatsApp only if simple and free. **Not started.**

## Later

- **Answered (2026-11-30): while a Pix order is waiting, can a second customer buy the bag?** No. Checked with a real local Pix checkout in two browsers (see "Hand check results"). The product's DB status stays `available` until the Pix is confirmed (by design); the Worker's 24h Pix hold blocks other customers.
- Admin bag form: the "pedido pago" error shows at the top of the page, easy to miss after clicking Salvar at the bottom.
- Dashboard Bolsas list: show "Reservada (Pix)" for bags in an "Aguardando Pix" order (simple fix; today it shows "Disponível").
- Safer fix: a second lock on the Netlify side, refusing a new order if another open order already has the same bag.
- Shop: keep showing the last known cart while the Worker can't be reached (today the cart looks empty after a reload; the hold itself is kept).
- Friendly Portuguese error instead of "Failed to fetch" on order pages.
- Token visible in the address bar.
- Update the spec docs for 5G and 5H (card orders: no seller cancel; fulfillment rules; product PUT guard).
- 5I footer checklist:
  - Footer: replace all [PREENCHER] placeholders before push (all in `src/content/storeInfo.js`; none left on 2026-11-30, check again before push).
  - Footer: `cardEnabled` is `true` (done in 5K-4, after the hand check passed; the card is the manual link, not Stripe).
  - **Before go-live:** Francita sets her PagBank/Ton payment links to **max 3 installments, with the store paying the fee** (no interest for the customer).
- 5I hand checks:
  - Scan a test Pix QR with a bank app (name, city, amount).
  - Open a `/pedido` link on a phone.
  - Real local Stripe TEST flow.
- 5I Worker config (checked 2026-11-29): `wrangler.jsonc` has `keep_vars: false` and no `PAYMENTS_MODE`, `MARK_SOLD_MODE` or `NETLIFY_ORDERS_BASE_URL`. Because of `keep_vars: false`, any plain var set only in the Cloudflare dashboard is removed on deploy (secrets stay).
  - `PAYMENTS_MODE` missing → Worker treats it as `off` (`cloudflare/orders.mjs` `getPaymentsMode`): new order/payment routes fail closed. Proposed: add `"PAYMENTS_MODE": "off"` to `vars`; later `test`, then `live` (each switch = Worker deploy only).
  - `MARK_SOLD_MODE` missing → normal (not dry-run). Danger: `dry-run` also marks the Worker as "local", so production order writes would be refused. Never `dry-run` in production.
  - `MARK_SOLD_MODE=live` checked in code: **"live" is not a named value.** The code only checks `=== 'dry-run'` (`cloudflare/orders.mjs` `isLocalWorkerRuntime`, `sendInternalWrite`). Any other value, including `live`, unset, or a typo, means normal mode. So `live` works, but only because it is "not dry-run". Decision: **leave `MARK_SOLD_MODE` unset in production; it must never be `dry-run`.**
  - `NETLIFY_ORDERS_BASE_URL` missing → falls back to `NETLIFY_BASE_URL` (`https://poucas-i-boas.netlify.app`), which is correct. Proposed: leave it unset in production (only used locally).
  - Check LOCAL_DEV_ADMIN is NOT set in Netlify before the push.
  - Check `NETLIFY_ORDERS_BASE_URL` is NOT set in the Cloudflare dashboard for production.
  - After the push: fill in the real Pix key, recipient, city and WhatsApp in the live Configurações before Pix works.
  - Also check: `LOCAL_DEV_ORIGIN` never set in production; Netlify needs `RESERVATION_WORKER_URL` (https Worker URL) and `WORKER_SHARED_SECRET` (Functions scope).
  - The cron only runs when `PAYMENTS_MODE` is not `off`, so card/Pix holds are only auto-released after switching to `test`/`live`.
- 5I docs: update `PROJECT_STATUS.md` (still describes the pre-Task 5 preview state) and `.dev.vars.example` (only lists `FRENET_TOKEN`; add `WORKER_SHARED_SECRET`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `PAYMENTS_MODE`, `MARK_SOLD_MODE`, `NETLIFY_ORDERS_BASE_URL` with placeholders only, never real values).

## 5K — manual card link ("Cartão em até 3x sem juros")

Plan: `docs/task5k-manual-card-link-plan.md`.

### 5K-1 — Netlify DB migration (2026-12-01): DONE

- New migration `20261201090000_add_card_link_payment`: `payment_method` allows `card_link`; `payment_status` allows `aguardando_link_cartao`; new `store_settings.card_link_min_cents` (BIGINT, default 0, refuses negatives).
- Applied **only to the local database** on this computer. On another computer, run `netlify database migrations apply` once before testing.
- Tests: 165 (163 + migration tests).
- Note: the 5K-1 Netlify **server code** (orders API, admin action, settings) was not in the 5K-1 commit. It was done in session 2 (below, "5K-1b").

### 5K-1b + 5K-2 — Netlify server code + Worker (2026-12-01, session 2): DONE

Netlify server (5K-1b, the missing 5K-1 part):
- `netlify/lib/orders-api.mjs`: accepts `card_link` orders with status `aguardando_link_cartao` (explicit status per method: `pix` / `card` / `card_link`; a Pix discount on a non-Pix order is still refused). `aguardando_link_cartao` counts as "waiting" (pending list, transitions, cancel, expire, mark-sold).
- Seller confirm: new shared action `confirm_payment` for Pix **and** card link (late confirm after 24h too: bag must still be free; 409 if sold, 503 if the Worker is down). `confirm_pix` still works (same code) because the current dashboard uses it; session 3 switches the screen to `confirm_payment`.
- Late card-link message has no Pix wording: "Bolsa não está mais disponível – devolva o pagamento ao cliente".
- Cancel: works for `card_link` like Pix (a paid order cannot be cancelled). Mark-sold on a bag with an open `card_link` order confirms that order. Open Stripe card orders are still refused.
- `netlify/lib/payment-settings.mjs` + `netlify/functions/settings.mjs`: `cardLinkMinCents` (number, centavos) in `GET /api/settings`; admin save accepts it (whole number >= 0). It is **optional on save**: a save without it keeps the stored value (the current Configurações screen doesn't send it yet; session 3 adds the field).
- `netlify/functions/admin-orders.mjs`: comment only.

Worker (5K-2):
- `cloudflare/orders.mjs`: accepts `pix` and `card_link`. **Stripe `card` is refused** (`STRIPE_CARD_ENABLED = false`; the Stripe code stays, its tests still run with the switch on).
- `card_link`: total = bags + shipping (no Pix discount), status `aguardando_link_cartao`, 24h payment window, 24h bag hold. The D1 hold is stored as `pix` ("manual 24h hold", code comment), so the cron/lazy expiry works the same and Stripe is never asked.
- Own `card_link` reply: **never a `pix` field**; it has `cardLink: { whatsappUrl }` ("Não recebeu o link?" button → store WhatsApp with the ready message).
- Store settings for the card link need only the store WhatsApp (no Pix key). WhatsApp missing → card refused (503 "O cartão em até 3x não está disponível agora. Você pode pagar com Pix."). Minimum: total below `cardLinkMinCents` → 409 "O cartão em até 3x está disponível a partir de R$ X."; setting missing/unreadable → card refused, Pix still works.
- `cloudflare/customer-orders.mjs`: status endpoint adds `cardLink: { whatsappUrl }` only while the order is `aguardando_link_cartao` (`null` if the WhatsApp is missing). Never Pix data.
- `cloudflare/lifecycle.mjs`, `cloudflare/reservations.mjs`: comments only.
- New `src/data/card-link.js`: the customer → store "send me the link" WhatsApp message + URL (used by the Worker; the screens use it in session 3).
- Important for the hand check / release: the **live** site's `/api/settings` has no `cardLinkMinCents` until the 5I push, so the Worker refuses the card link against the live settings (fails closed). Locally the Worker reads `NETLIFY_ORDERS_BASE_URL` (localhost), which has it.
- Not done (session 3): checkout, order page, admin screen, footer, policy pages.

Tests added: Netlify 6 (create/refusals, confirm, late confirm, cancel, mark-sold, settings) + Worker 7 (incl. "card_link order never gets Pix discount or Pix instructions", Stripe refused, WhatsApp/minimum, status endpoint, lifecycle) + 1 message builder.

### 5K-3 — screens and texts (2026-12-01, session 3): DONE

Front end only. No Worker or Netlify API change. Nothing committed, pushed or deployed.

- **Checkout** (`CheckoutPage.jsx`): choices are **Pix** and **"Cartão em até 3x sem juros"** (sends `card_link`). The Stripe "Cartão" choice and its redirect are gone. Card description: "Parcele em até 3x sem juros. Enviamos o link de pagamento seguro (PagBank ou Ton) pelo WhatsApp." Button "Finalizar pedido" (Pix keeps "Gerar Pix"). No Pix discount lines for the card. The minimum comes from `GET /api/settings` (`cardLinkMinCents`): total (bags + frete) below it → card greyed out with "Cartão em até 3x a partir de R$ X". If the minimum can't be loaded, or no shipping is chosen yet, the card is not greyed out (the Worker decides). Helper `cardLinkBelowMinimum` in `src/data/checkout.js`.
- **Order page** (`CustomerOrderPages.jsx`): new `CardLinkInstructions` (plan text, "Pague em até 24 horas depois de receber o link.", "Não recebeu o link? Fale com a gente no WhatsApp" button from the Worker's `cardLink.whatsappUrl`; no button if it is missing). Status label "Aguardando pagamento pelo link do cartão". Pix leak fix: "Desconto nas bolsas" only when `pixDiscountCents > 0` (new `OrderSummary`).
  - Owner decision: the customer's phone is **never shown or stored in the browser**. The text always says "para o WhatsApp informado no pedido". Only the Worker reply is saved in the browser (as for Pix).
- **Admin** (`OwnerDashboard.jsx`, `src/data/admin-orders.js`, `owner-dashboard.css`):
  - Labels "Aguardando cartão (link)" and "Cartão – link".
  - Card link order card: "Valor para o link" (total, with bolsas + frete), "Copiar valor" (copies just the number, e.g. `123,45`), "Abrir WhatsApp da cliente" (customer phone, 55 added when missing, message with "Por favor, faça o pagamento em até 24 horas para garantir a sua bolsa."), "Reservada até …", yellow "Reserva expirada — confira se a bolsa ainda está disponível antes de enviar o link." (status `expirado` or end time passed), "Confirmar pagamento" / "Confirmar pagamento (atrasado)", "Cancelar pedido".
  - **All confirms (Pix too) now use the `confirm_payment` action** (`confirmPayment` replaces `confirmPix` in `admin-orders.js`). Pix button text is unchanged.
  - Overview: new count "Aguardando cartão (link)"; "Precisa de atenção" lists these orders.
  - Configurações: new field "Valor mínimo para cartão em 3x (R$)" (0 = no minimum), saved as `cardLinkMinCents`.
- **Messages**: `src/data/card-link.js` now also has the store → customer message (`buildCardLinkSendMessage` / `buildCardLinkSendUrl`). Still one builder file.
- **Texts** (`src/content/storeInfo.js`): footer card text "Cartão de crédito em até 3x sem juros (link seguro PagBank ou Ton, enviado pelo WhatsApp)"; Termos → "Reserva e pagamento" new paragraph (Pix or card 3x, PagBank/Ton link on WhatsApp, 24h hold, confirmed after approval); Privacidade → WhatsApp used to send the link. Trocas e devoluções: **no change, no refund line**. `cardEnabled` stays `false` (comment: "until the 5K hand check passes").
- CSS: greyed-out payment choice and card link box (`src/style.css`).
- Tests: 193 (179 + 14 front end). Without Netlify Dev: 177 passed, 16 skipped, 0 failed. With Netlify Dev (`--offline`, local DB): 193 passed, 0 skipped, 0 failed.
- **5K-4a (2026-12-01): bug fix from the hand check.** Admin card link order PB-1255 showed no "Reservada até …". Cause: `adminOrder(row)` in `netlify/lib/orders-api.mjs` did not return `reservationExpiresAt` / `paymentExpiresAt` (the DB had them). Now it does; no other order logic changed. New Netlify DB test in `orders-api-5c.test.mjs`. Tests: 194 passed, 0 skipped, 0 failed (with Netlify Dev).
- **5K-4b (2026-12-01): three fixes from the 5K hand check (which passed).** Nothing committed, pushed or deployed.
  - Fix 1, state must match the frete CEP (bug: SP CEP 01310100 + state "ES" was accepted, PB-1255/PB-1299 in the local DB).
    - New `src/data/cep-uf.js`: `cepToUf(cep)` from the Correios CEP ranges per state (no network, no package). Owner approved the table on 2026-12-01 (Correios has no table online; source Wikipedia, owner checked a second source). Split states: AM 69000-69299 + 69400-69899 (RR 69300-69399 between), DF 70000-72799 + 73000-73699, GO 72800-72999 + 73700-76799, RO 76800-76999, MT 78000-78999.
    - Checkout "Dados para entrega": "CEP: 01310-100" as text + "Estado (UF)" filled from the CEP, read-only (`DeliveryCepState`). The order sends the CEP the frete was calculated for.
    - Changing the CEP after choosing shipping: already cleared the frete and hid "Dados para entrega" (customer must recalculate). Small fix: a frete calculation still running for the old CEP is now ignored.
    - Worker `buildOrder` (`cloudflare/orders.mjs`): 400 "O estado do endereço não confere com o CEP." if the state is not the CEP's state (checked before any D1 claim or write). Saved state is the CEP's UF; `postalCode` still from `shipping.cep`. City stays typed.
  - Fix 2, navbar on `/pedido/...`: "Loja", logo and "Sobre mim" did nothing because the order route wins over the page choice. New `src/data/navigation.js` (`planHeaderNavigation`), used by `navigateTo` in `App.jsx`: from order/success/cancel/policy pages → URL `/`, route cleared (like "Voltar para a loja"). Checkout has no own URL and already worked.
  - Fix 3, card link page: WhatsApp button is now the main step, right after the total, text "Receber o link de pagamento pelo WhatsApp". Same link/message; shown while `aguardando_link_cartao`. Pix page unchanged.
  - Tests: 202 (194 + 8: CEP helper 3, checkout CEP/state 1, Worker mismatch/correct 2, navbar 2; card link button test updated). With Netlify Dev: 202 passed, 0 skipped, 0 failed.
- **5K-4 (2026-12-01): DONE.** Owner hand check passed (see "5K-4 hand check results" at the top). `cardEnabled: true` in `src/content/storeInfo.js` (test updated: the default footer shows the card text). Docs: 5I checklist, spec (`docs/task5-payments-spec.md`: card = manual link, Stripe off), plan status done. `CLAUDE.md` release order: rewritten for 5K with the owner's OK (Worker "off" → single Netlify push with 3 auto-applied DB migrations → Worker "test" → "live"; no Stripe secrets; test mode is not a sandbox).
