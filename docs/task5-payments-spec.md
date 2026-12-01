# Task 5 — Payments specification

Status: payments specification and sub-task implementation record. No deployment or production data changes are performed here.

> **Update 2026-12-01 (5K done):** the card option is now the **manual card link** ("Cartão em até 3x sem juros"): the seller sends a PagBank/Ton payment link on WhatsApp and confirms the payment in the admin. Payment methods offered: `pix` and `card_link`. **Stripe card (`card`) is switched off** (`STRIPE_CARD_ENABLED = false` in `cloudflare/orders.mjs`; the Worker refuses `card`). The Stripe code and its tests stay for later. Mercado Pago (5J) is on hold. Details: `docs/task5k-manual-card-link-plan.md`. The Stripe text below describes the original 5F design and is kept for reference.

## Decisions and inspected current behavior

- Payment methods (current, 5K): **Pix manual** and **Cartão em até 3x sem juros** by manual payment link (`card_link`, PagBank/Ton link sent on WhatsApp, 24h hold, seller confirms like Pix, no Pix discount). Original design (now off): **Cartão** through Stripe Checkout in BRL, cards only. The checkout PayPal placeholder was removed.
- All monetary values are integer centavos in the browser/server contract, database, and Stripe API. Conversion from catalog prices (currently represented as decimal reais in `/api/products`) happens at the server boundary; never trust a client-supplied price.
- Pix discount is 10% of bag subtotal only. Shipping remains at full price. The server computes both.
- The Pix key and merchant name come from `store_settings.pix_key` and `store_settings.pix_recipient`, which are already editable in the owner dashboard. Add `pix_city` to this settings record and dashboard. Do not add `PIX_KEY`, `PIX_MERCHANT_NAME`, or `PIX_CITY` environment variables.
- Human-readable order numbers are sequential `PB-0001`, `PB-0002`, etc. Allocate atomically in the Netlify Database; a database sequence/counter is preferable to counting existing rows, which races under concurrent checkout.
- Payment statuses: `aguardando_pix`, `aguardando_link_cartao` (5K card link), `aguardando_cartao` (Stripe, off), `pago`, `expirado`, `cancelado`.
- Order fulfillment statuses persist the existing UI values: `Aguardando pagamento`, `Em preparação`, `Enviado`, `Entregue`, `Cancelado`.
- An individually unique bag can be attached to only one open order at a time; the active D1 reservation is the concurrency gate. Order creation must validate and claim all bags before persisting the order, and release/roll back claims if creation fails.
- “Marcar vendida” and Editar → Vendida use a server-side coordinated operation: an open Pix order is confirmed as `pago` and its reservation released; an open card order blocks the operation with **“Pagamento por cartão em andamento”**; no open order preserves current behavior. Do not allow a generic product PUT to bypass these rules.
- Pix customer notification is via the customer's WhatsApp message to the seller. Card link: the seller sees the order in Pedidos and sends the link with "Abrir WhatsApp da cliente"; the customer can ask for it with the WhatsApp button on her order page. (Original Stripe design: Stripe email notifications.)
- `seller_whatsapp` is stored in `store_settings` and edited in dashboard Configurações alongside `pix_key`; it is not an environment variable.
- Worker configuration uses `PAYMENTS_MODE=off | test | live`. In `off`, the site keeps current checkout behavior and new order/payment routes fail closed. The frontend asks the Worker for its active mode. Switching mode is a Worker config change only and requires no Netlify push.
- After the single Netlify push, the live site starts in `PAYMENTS_MODE=test` (Pix and card link work, "MODO TESTE" banner), then `live`. No Stripe keys are needed while Stripe card is off. (Original design: Stripe **TEST** keys first, then live.)
- A Pix order displays a static BR Code QR and “Pix copia e cola” with the exact due amount, Pix key, order number, discounted total and “Pague em até 2 horas”. It keeps its bag reservation for at most 24 hours while awaiting seller confirmation. The WhatsApp message contains order number, bag names, total and “segue o comprovante”.
- Private customer fields (name, email, phone and full shipping address) are stored for every payment method and are only returned to the protected owner dashboard. Never log them or include them in public endpoints, Stripe metadata, error details or analytics.

The existing dashboard Pedidos section in `src/components/OwnerDashboard.jsx` starts from `useState([])`, fetches no orders, and has no order endpoint or persistence. Its present display template expects `id`, `customer`, `payment`, `shipping`, `total`, `paymentStatus`, `orderStatus`, `productImage` and `product`; the order-status selector only updates React state. There is no current order table or order data model. The status labels above are therefore a compatibility target for the fulfillment UI, not existing persisted behavior.

Products are stored in Netlify Database `products`; `status` currently allows only `available` and `sold`. `netlify/functions/products.mjs` serves `GET /api/products` and admin-protected POST/PUT writes. Dashboard `markSold()` sends the entire product as PUT. Edit also exposes `available`/`sold`. Neither existing path coordinates reservations or orders, so both UI actions must route through the new guarded sale operation.

## Settings visibility and Worker access

`netlify/functions/settings.mjs` currently allows unauthenticated `GET /api/settings`. It returns the store configuration, including `pixKey`, `pixRecipient`, origin CEP and parcel dimensions. Only `PUT /api/settings` is admin-protected by Netlify Identity. This means the current settings GET is public; it is not suitable for any secret or private customer data. The Pix key, merchant name and city are intentionally public payment instructions, but should still be returned to a customer only when needed for a Pix order once the Pix flow is connected.

The Worker can fetch `GET https://<store-host>/api/settings` server-to-server, using `NETLIFY_BASE_URL` as it already does for products. The fetch should request no-store data, validate required fields, and use only `pixKey`, `pixRecipient` and `pixCity` for Pix payload generation. Never put customer details into settings. If the public settings endpoint is later narrowed, provide a dedicated public-safe Pix config endpoint; do not put a Netlify database credential in the Worker.

For private order persistence, expose narrowly scoped Netlify internal functions called by the Worker with a shared secret header (secret name only: `WORKER_SHARED_SECRET`). Dashboard read/update functions remain Netlify Identity admin-protected. Compare secrets in constant time where practical; reject missing/invalid values. The shared secret and Stripe secrets stay server-side in their respective runtimes.

## Storage and API responsibilities

- Netlify Database is the canonical orders store, close to products and existing dashboard-authenticated functions. Add an orders migration under `netlify/database/migrations/` using the established timestamp filename convention (the current products/settings migration uses a timestamp name). Store the sequential order counter, order snapshot and private customer data, cents-valued amounts, payment/fulfillment statuses, Stripe session/payment identifiers, creation/update timestamps, and relevant expiry timestamps. Store bag line snapshots with product ID, name, image reference and unit price in cents. Ensure the open-order uniqueness invariant is enforced transactionally or with an explicit claim structure.
- Cloudflare D1 remains the reservation store. Existing D1 migrations are `0001_create_bag_reservations.sql` and `0002_add_checkout_grace_extension.sql`; the next D1 migration is **`0003`**. Use it only for reservation/order linkage or state required for reliable expiry and reconciliation; avoid duplicating the whole customer order in D1.
- Worker `POST /api/orders`: validate reservation ownership using the existing `/api/reservations/validate` rules, fetch current products and recalculate Frenet shipping server-side, compute cents and Pix discount, then create the canonical order. Pix order retention is bounded at 24h. For card, create Stripe Checkout Session and attach order ID/number plus a non-sensitive summary in metadata; extend reservations through Stripe session expiry. Return a Checkout URL or Pix instructions, not private order data beyond what the customer needs.
- Worker `POST /api/stripe/webhook`: verify the signature against the raw body and `STRIPE_WEBHOOK_SECRET`. Handle `checkout.session.completed` and `checkout.session.expired`. On completion, confirm session/payment state, idempotently mark order paid, mark bags sold, and release reservations. On expiry, idempotently mark the order expired and release reservations. If an internal persistence step fails, return a retryable error and preserve enough state for Stripe's retry.
- Owner endpoints: return order/customer data only after Netlify Identity admin check; persist fulfillment status; expose Pix confirm/cancel actions. Confirmation marks payment `pago`, fulfillment `Em preparação`, and releases reservations. Cancellation marks payment/order canceled and releases reservations. Ensure repeated actions are safe.
- Status synchronization must avoid logging customer request bodies. Error logging may record route, opaque order ID and status/code only.

### 5C API contract

- `POST /api/internal/orders` accepts `X-Worker-Secret` and `{ action: 'create', order }`. `PATCH` at the same path accepts `{ action: 'mark_paid' | 'cancel' | 'expire' | 'payment_status', orderId, paymentStatus? }`. Missing/incorrect shared secrets are rejected using a constant-time comparison. Internal responses contain only opaque order/product IDs, PB number, cents, and statuses; never customer fields.
- `GET /api/admin/orders` requires Netlify Identity role `admin` and is the only order-list response allowed to include customer data. `POST`/`PATCH` supports `{ action: 'fulfillment' | 'confirm_pix' | 'cancel', orderId, orderStatus? }`.
- `POST /api/admin/products/mark-sold` requires admin and `{ productId }`. Generic `/api/products` POST/PUT cannot set a product to `sold`; use this guarded operation.
- State changes return an idempotency indicator and `reservationAction`. `release` returns product IDs for the dashboard/Worker integration to forward to the Worker; a Stripe return cancellation returns `keep`, preserving the normal reservation window. Netlify does not bind to D1 directly.
- Late Pix confirmation checks current Netlify product status and calls the Worker-only reservation availability hook at `POST ${RESERVATION_WORKER_URL}/api/internal/reservations/late-pix-check`, authenticated with `X-Worker-Secret`, sending only order ID and product IDs. The future Worker implementation must atomically establish that the product remains available and no other customer holds its reservation; missing service configuration or service errors fail closed. A false availability result returns exactly **“Bolsa não está mais disponível – devolva o Pix ao cliente”**. Confirmation sets payment to `pago`, fulfillment to `Em preparação`, marks bags sold and returns the release action.
- Internal and dashboard handlers catch unexpected failures and return fixed generic errors. Logs contain only fixed operation labels, never request bodies, SQL error details, or customer data.

## Checkout and customer pages

`CheckoutPage.jsx` will show only Cartão and Pix, customer name/email/phone, full shipping address, validated shipping option and server-priced summary. The client asks the Worker for active `PAYMENTS_MODE`. In `off`, current checkout behavior remains and new order/payment routes fail closed; `test` and `live` enable their corresponding Stripe key. Changing mode needs no Netlify push. The client sends product IDs and chosen shipping service, not authoritative amounts. Cards go to Stripe Checkout; Pix goes to its instruction page. The Pix QR is generated from a valid BR Code payload, including `pix_city`; QR is only a visual encoding of the copy-and-paste string, not a bank-generated charge or proof of payment.

Add card success and cancel pages. Success copy must say payment confirmation is being checked and must not claim paid solely because the browser returned. The webhook is authoritative. On Stripe cancel return, the Worker expires that Checkout Session through the Stripe API and marks the order `cancelado`, but keeps the customer's reservation under normal 12-hour rules so she can retry by card or choose Pix immediately. If the session already completed, cancellation must not undo payment. Pix page includes the specified QR/copy string, key, PB number, discounted total, 2-hour payment prompt and WhatsApp deep link with an encoded prefilled message. The number comes from editable `store_settings.seller_whatsapp`.

Late Pix confirmation after the 24-hour hold is allowed only if the bag is still available and is not reserved by another customer. Otherwise block confirmation with **“Bolsa não está mais disponível – devolva o Pix ao cliente”**. Pix confirmation sets fulfillment status to **“Em preparação”** and releases the reservation.

Connect the existing Pedidos page to the protected owner API. Display orders and item snapshots, payment/fulfillment statuses, totals, shipping and customer contact/address in this protected view. Persist fulfillment selector changes. Add Pix confirm/cancel actions. Dashboard overview attention counts derive from persisted order statuses.

## Local safety and local verification

The current `vite.config.js` proxies `GET /api/products` to `https://poucas-i-boas.netlify.app`; local product POST/PUT are blocked by middleware. Local work must preserve that read-only boundary. Do not allow a local admin click to reach live product/order mutations. Add a dev-safe `MARK_SOLD_MODE=dry-run` for Worker sale mutations and isolated local order APIs/storage. Local Stripe must use test credentials and webhook signing secret. Point Wrangler local dev to its local D1 database; never use `--remote` during test runs.

Test Netlify functions with an isolated local Netlify Database, not the production branch. Preferred approach is `@netlify/database-dev` (or the current supported Netlify local DB runtime), apply all repository migrations to the disposable local database, and run function/API integration tests against it. Unit tests can mock Identity and DB interfaces for authorization and failure cases, but a mocked DB alone does not prove SQL migrations, constraints, transactions or queries. Run `netlify dev` against the local database to exercise real function routing and auth behavior. Confirm the local Netlify CLI is attached to the intended site but that database operations target the local development DB. Tests must assert the configured URL/database target is local before any write. Never use production migrations as a test step.

Stripe webhook integration runs against `wrangler dev` at `localhost:8787` with local D1 and Stripe test keys. Run `stripe listen --forward-to localhost:8787/api/stripe/webhook`, set the returned signing secret only in local Worker secrets, create a test Checkout Session, and verify `checkout.session.completed`, `checkout.session.expired`, invalid signatures, retries and duplicate delivery. Add regression coverage for the existing 49 tests; the full suite must pass before any production push.

## Migration and release sequence

Netlify Database's built-in migrations are applied automatically during a connected deploy: immediately before a production deploy is published; migration failure blocks publication. Locally, migrations are applied explicitly with `netlify database migrations apply`. This automatic production behavior depends on the site's Netlify Database migration integration and configured migrations directory; verify the deploy is using the native migration lifecycle. Do not separately apply the production Netlify migration manually if using that native lifecycle.

Required release gate: **all local tests pass before any production/remote migration, Worker deploy, or Netlify push**. The current release order lives in `CLAUDE.md` (updated for 5K: no Stripe secrets; D1 0003–0005; three pending Netlify DB migrations applied by the push). The original order was:

1. Apply and verify D1 migration 0003 locally: `npx wrangler d1 migrations apply poucas-i-boas-reservations --local`.
2. Apply D1 migration 0003 remotely: `npx wrangler d1 migrations apply poucas-i-boas-reservations --remote`. This changes the live D1 schema and must happen only after the local test gate.
3. Deploy the backward-compatible Cloudflare Worker: `npm run worker:deploy`. Configure it with `PAYMENTS_MODE=off` so new order/payment routes fail closed until the Netlify functions/schema are ready. Set production secrets (Stripe TEST keys at first, webhook signing secret, shared secret) beforehand/through Cloudflare configuration; `seller_whatsapp` is configured in the owner dashboard.
4. Make the **single and final Netlify push** with the Netlify orders/settings migration and functions. Netlify applies its native migration automatically immediately before publishing; watch deploy output and stop if it fails. Enable/verify the new Worker flows only after this push succeeds, then verify the Stripe test webhook end to end.

Netlify's native migration lifecycle means its production DB migration is not a separate manual pre-deploy command: it runs as part of the final Netlify push, immediately before publication. Thus it is not possible to apply that migration earlier through the native workflow while also reserving the only Netlify push for last. The Worker-first step requires backward compatibility and a closed feature gate until the final push has completed. D1 migration 0003 must also remain compatible with the previously deployed Worker. Do not deploy during 5B–5H.

## Stripe expiry and reservation values

Stripe Checkout Session `expires_at` is a Unix timestamp in seconds and must be between 30 minutes and 24 hours from creation. Use a **2-hour card session** (`CHECKOUT_SESSION_TTL_MINUTES=120`) as the chosen customer checkout window. Extend each reservation to at least `session.expires_at` plus a **5-minute webhook delivery/grace buffer** (`CHECKOUT_RESERVATION_GRACE_MINUTES=5`). A scheduled/lazy cleanup must not release a paid order because the webhook is delayed: after session expiry, reconcile with Stripe before releasing if paid state is uncertain. The existing `CHECKOUT_GRACE_MINUTES=30` is only a current reservation extension setting and is insufficient for a 2-hour session; replace/refactor it for the payment-backed flow. The 24-hour ceiling applies to Pix reservations, not card sessions.

Pix customer instructions say pay within 2 hours, while the bag is held for no more than 24 hours pending seller confirmation. Recommend a **Cloudflare Cron Trigger** for dependable automatic release, with lazy expiry as a secondary safety check on order/reservation reads. Cron should query only expired pending orders, transition them idempotently, and release D1 reservations. Late confirmation is still allowed if the bag remains available and is not reserved by someone else; otherwise block with **“Bolsa não está mais disponível – devolva o Pix ao cliente”**. A cron failure must not leave bags permanently reserved; lazy cleanup covers traffic-triggered recovery.

## New configuration names (no values in source control)

- `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` — Cloudflare Worker secrets; test-mode values first. `PAYMENTS_MODE` is a Worker config value: `off`, `test` or `live`.
- `WORKER_SHARED_SECRET` — matching Worker and Netlify function secret.
- `RESERVATION_WORKER_URL` — Worker base URL used by the Netlify late-Pix availability hook.
- `CHECKOUT_SESSION_TTL_MINUTES` (`120`), `CHECKOUT_RESERVATION_GRACE_MINUTES` (`5`), Pix max-hold policy (`24h`) — Worker configuration.
- `MARK_SOLD_MODE` — local `dry-run`; production mode explicitly set for the deployed Worker.
- `NETLIFY_BASE_URL` — existing Worker setting, used for products/settings and internal functions.
- `store_settings.pix_key`, `store_settings.pix_recipient`, `store_settings.pix_city`, `store_settings.seller_whatsapp` — persisted/editable values, not environment variables.

## Final sub-task sequence (5B onward)

Each sub-task must have a local test boundary; none pushes or deploys production resources.

- **5B — Schema and settings:** add Netlify Database orders migration, atomic PB number allocation, `pix_city` migration/UI; test local migrations, centavos constraints/conversions, and public-safe settings behavior.
- **5C — Private orders API:** implement Worker-authenticated internal writes plus Identity-protected dashboard list/update/confirm/cancel APIs; run Netlify local DB integration tests, authorization tests and privacy checks.
- **5D — Safe Worker order core:** add local D1 0003 and `POST /api/orders` validation, price/freight recomputation, Pix discount and atomic bag claims; test all calculations and `MARK_SOLD_MODE=dry-run` without live writes.
- **5E — Reservation lifecycle:** implement Pix 24h hold, Cron release plus lazy cleanup, card expiry extension, sale confirmation/cancellation and race/idempotency coverage; test using local D1 and simulated time.
- **5F — Stripe test mode:** Checkout Session (card-only, BRL, metadata, 120-minute expiry), signed webhook completed/expired handling and retries; exercise Stripe CLI forwarding locally.
- **5G — Checkout/customer pages:** method choice, remove PayPal, contact/address collection, Pix BR Code/QR/WhatsApp, card success/cancel; test UI and generated values using local API responses.
- **5H — Existing dashboard integration:** load persisted Pedidos, show private customer details only to admin, persist fulfillment statuses, add Pix confirm/cancel, and guard “Marcar vendida” / Editar → Vendida rules; test all three sale cases and existing 49-test regression suite.
- **5I — Release readiness and single push:** run full local suite, local Netlify DB migration and `netlify dev` integration, local D1 suite, and Stripe CLI flow; verify secrets/configuration checklist and compatibility. Only after every local check passes, perform remote release sequence above and the single Netlify push. No deployment before the local gate.

## References

- Current `/api/settings` access and fields: `netlify/functions/settings.mjs`.
- Current product persistence and Identity write guard: `netlify/functions/products.mjs`.
- Current dashboard Pedidos and sale actions: `src/components/OwnerDashboard.jsx`.
- Current D1 migration sequence: `cloudflare/migrations/0001_create_bag_reservations.sql`, `cloudflare/migrations/0002_add_checkout_grace_extension.sql`.
- [Netlify Database local development and migrations](https://docs.netlify.com/build/data-and-storage/netlify-database/local-development/).
- [Netlify Database migration lifecycle](https://docs.netlify.com/build/data-and-storage/netlify-database/migrations/).
- [Stripe Checkout Session create parameters](https://docs.stripe.com/api/checkout/sessions/create) and [Stripe expiration behavior](https://docs.stripe.com/payments/checkout/managing-limited-inventory).
