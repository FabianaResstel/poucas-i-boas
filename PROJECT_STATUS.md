# Project status

Last inspected: 2026-11-26.

## Structure

- `src/App.jsx`, `src/main.jsx`, `src/style.css`: React storefront entry, page state, and global design.
- `src/components/`: catalog, product/cart dialogs, about, checkout, and owner login/dashboard UI; `owner-dashboard.css` styles the admin area.
- `src/data/`: static product catalog and local product media mapping; product and settings APIs can replace catalog/settings with saved data.
- `public/images/`: brand, background, product, and about-page media.
- `netlify/functions/`: `/api/products`, `/api/settings`, and media upload/read routes. Database migration is in `netlify/database/migrations/`.
- `cloudflare/worker.mjs` and `cloudflare/migrations/`: separate Melhor Envio OAuth worker and D1 migration; `wrangler.jsonc` configures it.

## Implemented

- Public shop and about pages, product detail/gallery, cart, and a checkout preview.
- Owner login/invite flow via Netlify Identity and `/admin` dashboard sections for overview, products, orders, and settings.
- Product and store-settings read/write APIs with admin checks; product media upload/read uses Netlify Blobs.
- Melhor Envio Sandbox OAuth connect/callback flow stores authorization data in Cloudflare D1. The Worker now has shared token exchange/storage helpers and a reusable access-token renewal helper with refresh-token rotation, a D1 refresh lease, and a brief failure cooldown; migrations `0002_create_oauth_refresh_locks.sql` and `0003_add_oauth_refresh_cooldown.sql` must be applied remotely before renewal can run. No shipping quote route is implemented yet.

## Current state and decisions

- Product and settings data have static client defaults and are replaced when their Netlify API calls succeed.
- Checkout validates CEP format locally and shows shipping options, but prices and delivery dates are placeholders. Card, PayPal, and Pix selections are previews; the checkout explicitly processes no payment and creates no real order. Dashboard order content is sample/empty state.
- The owner dashboard can initiate Melhor Envio Sandbox authorization. The Cloudflare worker currently handles OAuth only; no quote or label purchase flow is implemented. Sandbox authorization does not buy labels or connect a production account.
- Keep the customer experience in Brazilian Portuguese and preserve the established handmade brand design. See `AGENTS.md` for ongoing contribution instructions.

## Next pending task

Connect checkout to real fulfillment and payment/order handling. The immediate implementation gap is a server-side Melhor Envio shipping quote flow, starting in Sandbox and using the existing origin/parcel settings and OAuth connection. Keep prices, order creation, and payment clearly marked as previews until their respective integrations are implemented.
