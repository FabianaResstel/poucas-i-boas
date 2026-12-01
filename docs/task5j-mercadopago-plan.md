ON HOLD — replaced by task 5K (manual card link).

# Task 5J — Mercado Pago card payments (plan)

Created: 2026-11-30. Status: planned, nothing built yet.

## Decisions

- Card provider changes from Stripe to **Mercado Pago Checkout Pro** (Stripe has no installments for Brazil).
- Card: **up to 3x sem juros** (the store pays the installment fee; the customer pays the same total).
- **Pix stays exactly as it is** (our own Pix flow, not Mercado Pago Pix).
- **Remove the Stripe code** (git history keeps it).
- 5I is on hold until 5J passes its local hand check. Still only ONE Netlify push, at the very end.
- Local webhook test: **Cloudflare `cloudflared` quick tunnel, only in 5J-6.** Not installed yet; ask the owner before installing it.
- Secrets go only in `.dev.vars` and Cloudflare secrets, typed by the owner. Never in chat or in files in git.

## Biggest difference from Stripe

Stripe sent an "expired" event. Mercado Pago does not, so our cron must ask Mercado Pago about card orders itself. Mercado Pago also has no `stripe listen` tool, so local webhooks need a tunnel.

## 1. What must change

| Place | Change |
|---|---|
| `cloudflare/stripe.mjs` | Replace with new `cloudflare/mercadopago.mjs`: create a Checkout Pro "preference" (card only, all other payment types excluded, max 3 installments, prices in reais not centavos, order id as `external_reference`, expiry time, back URLs, webhook URL); get a payment; search payments by order id; expire/cancel a preference; check configuration. |
| `cloudflare/stripe-webhook.mjs` | Replace with `mercadopago-webhook.mjs`: verify the `x-signature` header, then fetch the payment from Mercado Pago (the message only carries an id). Check order id, total and BRL. Approved → paid. Rejected/cancelled → nothing yet (the customer can retry). New `reconcileCardOrder` for the cron: approved → paid; nothing approved after expiry → expire and release the bag; `in_process` → keep the hold. |
| `cloudflare/orders.mjs` | Create the card order with the new provider. Store the Mercado Pago ids instead of `stripeSessionId`. Drop the Stripe expiry-match check. |
| `cloudflare/customer-orders.mjs` | Customer "cancel": search payments for the order. Approved → "confirmando"; otherwise cancel and give the bag back to her normal reservation. |
| `cloudflare/lifecycle.mjs` | Use the new card check. |
| `cloudflare/worker.mjs` | New route `/api/mercadopago/webhook`. Remove the Stripe route. |
| D1 migrations | New `0006` for a webhook-events table. Do not edit `0004`. |
| Netlify DB + `netlify/lib/orders-api.mjs` | New migration with provider-neutral columns (`card_provider`, `provider_checkout_id`, `provider_payment_id`). Rename the `stripeSessionId` checks. Keep "paid beats cancel". |
| `src/App.jsx`, `public/_redirects` | Mercado Pago returns to success / failure / pending pages and adds its own query parameters. Read `order_id` safely; add a "pending" page. |
| `CheckoutPage.jsx`, `CustomerOrderPages.jsx` | Texts: "Mercado Pago, em até 3x sem juros" instead of Stripe. |
| Tests | Rewrite the Stripe tests for Mercado Pago, fully mocked, no network. Update the orders-api tests. |
| Docs | Spec, progress doc, `.dev.vars.example`, and the release order in `CLAUDE.md` (new migrations, new secret names). |

## 2. Keep or remove Stripe?

Remove it. It is not live anywhere, keeping it doubles code and tests, and git history keeps a copy.

## 3. Tasks (each ends with all tests passing)

- **5J-1:** `mercadopago.mjs`: create preference (card only, max 3x), get/search payment, webhook signature check. Tests with a fake `fetch`.
  - **Safety check (proposed): a LIVE token must never work when `PAYMENTS_MODE` is `test`** (test and live tokens can look the same). Proposal, fail closed:
    1. Before creating a card checkout in `test` mode, ask Mercado Pago who owns the token (`GET /users/me`, result cached for a short time). Refuse unless the account is a **test user**. In `live` mode, refuse if it **is** a test user.
    2. On every payment we read (webhook, cron, cancel), check the payment's `live_mode` flag: must be `false` in `test` mode and `true` in `live` mode. Otherwise ignore the payment and log a short safe message.
    3. Optional extra lock: a non-secret var `MERCADOPAGO_EXPECTED_USER_ID` (the seller account id); refuse if the token belongs to another account.
    - In 5J-1, confirm the exact field names (test-user marker, `live_mode`) in the Mercado Pago docs before coding. Tests cover: test token in test mode OK, live token in test mode refused, test token in live mode refused, lookup failure refused.
- **5J-2:** Webhook route, D1 `0006`, and the card check for the cron. Tests: approved, rejected, `in_process`, bad signature, duplicate delivery, retries.
- **5J-3:** Netlify DB migration and orders-api field changes. DB tests with Netlify Dev running.
- **5J-4:** Worker order creation and customer cancel/return switched to Mercado Pago. Remove the Stripe files and tests.
- **5J-5:** Front end: return pages (including "pending") and texts. React tests.
- **5J-6:** Owner's hand check on localhost with Mercado Pago test accounts: approved card in 3x, rejected card, cancel, expiry. Webhooks through a `cloudflared` quick tunnel (ask before installing). Then docs, `.dev.vars.example`, and the `CLAUDE.md` release order.

## 4. Env var names (never values)

- `MERCADOPAGO_ACCESS_TOKEN` — Worker secret
- `MERCADOPAGO_WEBHOOK_SECRET` — Worker secret
- `MERCADOPAGO_EXPECTED_USER_ID` — optional, plain var (see 5J-1 safety check)
- `PAYMENTS_MODE` — unchanged (`off` / `test` / `live`)
- `WORKER_SHARED_SECRET`, `RESERVATION_WORKER_URL` — unchanged
- Removed: `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`
- Max installments (3) stays in code, not an env var.

## 5. Mercado Pago panel checklist (owner does these)

Panel only:
- [ ] Create the developer app (product: Checkout Pro).
- [ ] Create test accounts: one **seller** and one **buyer**.
- [ ] Copy the **test seller's test credentials** into `.dev.vars` yourself.
- [ ] Webhooks: event "Pagamentos" + URL (the tunnel URL in 5J-6). Copy the webhook **secret signature** into `.dev.vars`.
- [ ] **3x sem juros**: in the seller account's installments/fees settings, turn on "parcelamento sem juros" (store pays) up to 3x. Also on the **test seller**, or the test will show interest.

Code only: card-only checkout, max 3 installments, totals check, expiry, return pages, webhook handling, live/test safety check.

Both: the webhook URL can be sent with each checkout from code, but the secret signature only comes from the panel.

## 6. Time estimate

About **6–8 sessions**: one per task, plus 1–2 for local webhook issues. Then 5I as planned.
