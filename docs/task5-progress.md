# Task 5 progress

Last updated: 2026-11-29. Full spec: `docs/task5-payments-spec.md`.

## Done (5A–5G, local only, nothing deployed)

- **5A–5B:** payments spec; Netlify DB orders migration, atomic PB-0001 numbers, `pix_city` / `seller_whatsapp` settings.
- **5C:** private orders API (Worker secret for internal writes, Netlify Identity admin for dashboard) and guarded mark-sold.
- **5D:** Worker `POST /api/orders`: reservation checks, server prices in centavos, Frenet recalculation, 10% Pix discount on bags only, `PAYMENTS_MODE`.
- **5E:** reservation lifecycle: Pix 24h hold, cron + lazy expiry, card expiry extension, order-scoped release.
- **5F:** Stripe Checkout in test mode (card only, BRL, 2h session), signed webhook, D1 migration 0004.
- **5G:** checkout with Cartão/Pix only, contact and address fields, Pix page (BR Code with own CRC16, QR, WhatsApp), card success/cancel pages, customer access token (hash only, Bearer, safe fields, no-referrer), idempotent card cancel that never cancels a paid session.
  - Fixes after review: order link uses `#pedido=` (not `access_token=`); `_redirects` routes for `/checkout/success`, `/checkout/cancel`, `/pedido/*`; status endpoint returns Pix instructions while waiting for Pix; BR Code reference `PB0001` (screen shows `PB-0001`); popup text "Cartão ou Pix"; React page tests.

## Current test result

`npm test` (runs test files one at a time): **114 passed, 0 failed, 0 skipped.**
The Netlify DB tests need the local database running (start Netlify Dev on localhost:8889 first).

## Migrations applied locally

- Netlify DB (localhost): `20261112095000_create_products_and_store_settings`, `20261129090000_create_orders_and_payment_settings`, `20261129190000_add_customer_order_access_token_hash`.
- D1 `--local`: `0001` through `0005`.
- Nothing applied remotely or in production.

## Next

- 5H: dashboard integration (see spec).
- 5I: release readiness and the single Netlify push (order in `CLAUDE.md`).

## Later

- Friendly Portuguese error instead of "Failed to fetch" on order pages.
- Token visible in the address bar.
- Update the spec docs for 5G.
- 5I hand checks:
  - Scan a test Pix QR with a bank app (name, city, amount).
  - Open a `/pedido` link on a phone.
  - Real local Stripe TEST flow.
