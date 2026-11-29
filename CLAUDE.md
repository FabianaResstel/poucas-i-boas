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
- Release order (Task 5I): 1) all local tests pass; 2) NEW production
  WORKER_SHARED_SECRET in Worker + Netlify (Functions scope), Stripe secrets in Worker;
  3a) Netlify DB migration 20261129190000_add_customer_order_access_token_hash;
  3b) D1 0003 -> 0004 -> 0005 --remote; 4) Worker deploy with PAYMENTS_MODE=off, check
  the old live site still works; 5) single Netlify push; 6) production test in "test"
  mode; 7) switch to "live".
