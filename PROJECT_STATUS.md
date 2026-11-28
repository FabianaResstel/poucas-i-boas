# Project status

Last inspected: 2026-11-28.

## Structure

- `src/App.jsx`, `src/main.jsx`, `src/style.css`: React storefront entry, page state, and global design.
- `src/components/`: catalog, product/cart dialogs, about, checkout, and owner login/dashboard UI; `owner-dashboard.css` styles the admin area.
- `src/data/`: static product catalog and local product media mapping; product and settings APIs can replace catalog/settings with saved data.
- `public/images/`: brand, background, product, and about-page media.
- `netlify/functions/`: `/api/products`, `/api/settings`, and media upload/read routes. Database migration is in `netlify/database/migrations/`.
- `cloudflare/worker.mjs`, `cloudflare/shipping-quote.mjs`, and `cloudflare/reservations.mjs`: Cloudflare Worker exposes Frenet shipping and D1-backed bag reservation endpoints. `wrangler.jsonc` configures the Worker and D1 binding.

## Implemented

- Public shop and about pages, product detail/gallery, cart, and a checkout preview.
- Owner login/invite flow via Netlify Identity and `/admin` dashboard sections for overview, products, orders, and settings.
- Product and store-settings read/write APIs with admin checks; product media upload/read uses Netlify Blobs.
- Server-side Frenet shipping quotes are available at `/api/shipping/quote`. The Worker loads products and shipping settings through the Netlify API and sends quote requests to Frenet using the configured Frenet token.
- Bag reservations are stored in Cloudflare D1 with a unique product ID, expire after configurable `RESERVATION_MINUTES` (default 720), restore the cart from active Worker reservations, and release when removed. Active reservations are capped at 5 per browser ID and 10 per client IP; only a SHA-256 IP hash is stored. Entering checkout can extend each owned reservation once using `CHECKOUT_GRACE_MINUTES` (default 30), tracked by migration `0002_add_checkout_grace_extension.sql`.

## Current state and decisions

- Product and settings data have static client defaults and are replaced when their Netlify API calls succeed.
- Checkout validates CEP format locally and shows shipping options, but prices and delivery dates are placeholders. Card, PayPal, and Pix selections are previews; the checkout explicitly processes no payment and creates no real order. Dashboard order content is sample/empty state.
- Shipping quote prices are fetched from Frenet; checkout and payment/order handling remain previews. No label purchase flow is implemented.
- Keep the customer experience in Brazilian Portuguese and preserve the established handmade brand design. See `AGENTS.md` for ongoing contribution instructions.

## Next pending task

Create the Cloudflare D1 database, replace the `database_id` placeholder in `wrangler.jsonc`, apply the remote migration, and deploy the Worker before publishing the frontend. Then connect checkout to real fulfillment and payment/order handling. Keep order creation, payment, and label purchases clearly marked as previews until their respective integrations are implemented.
