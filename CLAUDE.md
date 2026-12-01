# Project rules (poucas-i-boas)
- Read docs/task5-progress.md at the start of every session.
- Owner is a beginner: explain in simple English, short answers, before/after visuals.
- Never ask her to paste secrets (Stripe, Frenet, WORKER_SHARED_SECRET) or screenshots
  of them. She types secrets into .dev.vars / wrangler herself.
- ALLOWED without asking: reading files, editing files in this project, running tests,
  localhost, --local, Netlify Dev on localhost:8889, local npm install of packages she
  approved. The local DB host must be localhost.
- STOP AND ASK before: any deploy (npm run worker:deploy, Netlify), wrangler --remote,
  git push, production DB/migrations, real Stripe network calls, new npm packages.
- Never commit. She commits herself in GitHub Desktop. Never push.
- Netlify free plan: only ONE Netlify push, at the very end of Task 5.
- Never deploy before all local tests pass.
- Stripe is fully mocked in tests. No real network in tests.
- Release order (Task 5I, updated 2026-12-01 after 5K; Stripe card is OFF):
  1) All local tests pass.
  2) Secrets/vars: NEW production WORKER_SHARED_SECRET in the Worker AND in Netlify
     (Functions scope). Netlify has RESERVATION_WORKER_URL (https Worker URL).
     LOCAL_DEV_ADMIN is NOT set in Netlify. Worker: LOCAL_DEV_ORIGIN and
     NETLIFY_ORDERS_BASE_URL NOT set; MARK_SOLD_MODE never "dry-run". No Stripe secrets.
  3) D1 0003 -> 0004 -> 0005 --remote (additive; the old Worker keeps working).
  4) Worker deploy with "PAYMENTS_MODE": "off" in wrangler.jsonc vars (keep_vars is
     false, so a dashboard-only var is deleted on deploy). Check the old live site
     still works. Note: in "off" the cron does nothing (no hold expiry).
  5) The single Netlify push. It applies the 3 pending Netlify DB migrations itself,
     just before publishing: 20261129090000_create_orders_and_payment_settings,
     20261129190000_add_customer_order_access_token_hash,
     20261201090000_add_card_link_payment. Do NOT apply them by hand. Watch the deploy
     log; stop if a migration fails. Then fill the live Configurações: Pix key,
     recipient, city, WhatsApp, card minimum (0).
  6) Worker deploy with "PAYMENTS_MODE": "test" (cron on: Pix and card link holds
     expire). Production test: one Pix order, one card link order, one cancel, one
     expired hold. Test mode is NOT a sandbox: orders, the Pix key and customers are
     real and the store is public, so keep the production test short and switch to
     live right after.
  7) Francita sets her PagBank/Ton links to max 3 installments, store pays the fee.
     Then Worker deploy with "PAYMENTS_MODE": "live".
  Never "test" or "live" before the Netlify push. No mode makes Stripe calls while
  STRIPE_CARD_ENABLED is false.
