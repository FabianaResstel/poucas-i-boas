# Project instructions

## Purpose and stack

Poucas boas bolsas is a Portuguese (Brazil) storefront for Francita's handmade bags, with a public catalog and an `/admin` owner dashboard. It is a Vite single-page app using React 19 and JavaScript ES modules. Netlify Functions provide product, store-settings, and media APIs backed by Netlify Database and Blobs; Netlify Identity protects admin writes. `cloudflare/worker.mjs` provides Frenet shipping quotes and D1-backed, one-of-a-kind bag reservations. The Worker reads catalog/settings through Netlify; D1 stores reservation ownership, expiry, and a hash of the client IP.

## Project conventions

- Keep customer-facing copy in Brazilian Portuguese. Preserve the handmade, personal brand voice.
- Use the existing React component structure under `src/components`, shared catalog/media data under `src/data`, and global styles in `src/style.css`. Owner dashboard styles live in `src/components/owner-dashboard.css`.
- Follow the existing JavaScript/JSX style: functional components, hooks, single-quoted strings, and semicolon-free statements. Keep changes focused and avoid adding dependencies without a clear need.
- Preserve responsive behavior, accessible labels and semantics, and the existing visual identity: floral background, lilac panels, purple/pink accents, rounded cards, and Nunito/Fraunces typography. Do not redesign the storefront unless asked.
- Treat checkout, shipping prices, payment, and sample order data as previews unless code is explicitly connected to a real provider. Never claim a purchase or payment is complete when it is not.
- Keep secrets and provider credentials out of source control. Respect the distinct Netlify and Cloudflare deployment/runtime configuration.

## Workflow

- Inspect relevant code and configuration before editing; do not infer behavior from UI labels alone.
- Make the smallest change that satisfies the request. Do not install packages unless specifically requested.
- Do not modify application files when asked only for documentation. Do not add or run tests unless requested; report any verification actually performed.
- Keep project documentation concise and update it when architecture or implementation status materially changes.
