# Task 5K — Manual card link, "Cartão em até 3x sem juros" (plan)

Created: 2026-12-01. Updated: 2026-12-01 (D1 hold check, late-confirm warning, policy pages, minimum value setting; Francita's answers added). Status: **DONE (2026-12-01)**: 5K-1 to 5K-4, plus fixes 5K-4a and 5K-4b; owner hand check passed. Results in `docs/task5-progress.md`. Nothing deployed yet (that is 5I).

## Decisions

- New payment option: **"Cartão em até 3x sem juros (link enviado pelo WhatsApp)"**.
- **No payment provider in our code.** Francita makes the payment link herself in the PagBank or Ton app, sends it to the customer on WhatsApp, and marks the order as paid in our admin.
- Works like Pix: order is created, bag is held, seller confirms by hand. We reuse the Pix code wherever we can.
- **No 10% discount** (that is Pix only). Customer pays bags + shipping, in up to 3x. The store pays the card fee in PagBank/Ton.
- Mercado Pago (5J) is **ON HOLD**. Stripe code (5F) **stays in the code but switched off** (the Worker refuses `card`).
- Checkout shows two choices: **Pix** and **Cartão em até 3x sem juros**.
- **Minimum order value for 3x is one setting** (default: no minimum). See "Minimum order value".
- Francita's answers (2026-12-01):
  - Reservation: **24 hours**, confirmed.
  - Wording for the link: **"link de pagamento seguro (PagBank ou Ton)"**.
  - Minimum for 3x: **none** (`card_link_min_cents = 0`).
  - Trocas e devoluções: **no refund line** for now.
  - Link expiry: **we do not depend on PagBank/Ton link expiry.** Our 24h reservation is the only deadline.

## Names

| Thing | Value |
|---|---|
| `payment_method` | `card_link` |
| `payment_status` while waiting | `aguardando_link_cartao` |
| Admin label (status) | "Aguardando cartão (link)" |
| Admin label (method) | "Cartão – link" |
| Customer label (status) | "Aguardando pagamento pelo link do cartão" |
| Other statuses | reused as is: `pago`, `expirado`, `cancelado` |
| Order status | reused as is: "Aguardando pagamento" → "Em preparação" → "Enviado" → "Entregue" / "Cancelado" |

## Reservation time

- **Same as Pix: bag held for 24 hours.** Same cron + lazy expiry (Worker), same one-hold-per-bag rule, same "late confirm" (only if the bag is still free).
- Payment window shown to the customer: "Pague em até 24 horas depois de receber o link." (no 2-hour window, because the link is sent by hand and may take a while).
- D1 (Worker): the D1 column `order_payment_method` only allows `card` / `pix` (migration 0003). To avoid a risky D1 table rebuild, the Worker stores the hold for `card_link` orders as **`pix`** ("manual 24h hold"), with a clear code comment. The real method `card_link` lives only in the Netlify order.

### Check: who reads the D1 hold value (`order_payment_method`)?

Every place in `cloudflare/` (tests left out) that **reads** it:

| Place | What it does with the value | Pix-only behavior for `card_link`? |
|---|---|---|
| `lifecycle.mjs:28-36` `expiredOrderGroups` + `orderGroups` (line 19) | Groups expired holds by order and copies the value. | No. Only grouping. |
| `lifecycle.mjs:67` `group.paymentMethod === 'pix'` | Expired hold → sends `expire` to Netlify → releases the bag. | **No.** This is exactly what we want. It only counts it as `expiredPix` (a number returned by the cron, not shown anywhere). |
| `lifecycle.mjs:78` `!== 'card'` | Stripe check, card holds only. | No. Skipped for `pix`, so Stripe is never asked about a `card_link` order. |
| `reservations.mjs:127` `extendCardReservationClaim` | Extends Stripe card holds only (`= 'card'`). | No. Never matches. |
| `reservations.mjs:141` `reservationFromRow` | Copies the value into `orderPaymentMethod`. | No. **Nothing in the project reads `orderPaymentMethod`** (searched the whole repo). |

Places that only **write** it (no behavior): `claimReservationsForOrder` (line 326, writes what the order creation passes), `claimLatePixReservations` (lines 84/92, writes `pix` for a 5-minute late-confirm hold; fine for `card_link` too), `restoreOrderReservations` (line 68) and the release at line 366 (set it back to empty).

**Result: the D1 value never triggers Pix-only behavior.** No D1 code computes a discount, builds a Pix key/QR, or shows text.

### But: Pix-only behavior comes from the order's own method (not D1)

These places decide Pix things from the **order's** `paymentMethod`. Most are safe because they check `=== 'pix'`; four are **not safe** today and the plan fixes them:

| Place | Today | For `card_link` | Plan |
|---|---|---|---|
| `cloudflare/orders.mjs:250` discount | `=== 'pix'` → 10% | 0. Safe. | Keep. Test it. |
| `cloudflare/orders.mjs:273` status | `pix` → `aguardando_pix`, **else `aguardando_cartao`** | Wrong status. **Not safe.** | Explicit map per method: `pix` / `card` / `card_link`. |
| `cloudflare/orders.mjs:276` pay window | not `card` → **2-hour Pix window** | Wrong window. **Not safe.** | `card_link` → 24h. |
| `cloudflare/orders.mjs:441-472` non-card branch | **Always adds `pix: buildPixInstructions(...)`** to the reply | Would send a Pix key + QR code (or crash). **Not safe.** | Separate `card_link` branch. Its reply never has a `pix` field; it has `cardLink: { whatsappUrl }` instead. |
| `cloudflare/orders.mjs:429` `getPixSettings` | `pix` only | Not called. | New small `getStoreWhatsapp` (needs only `sellerWhatsapp`; no Pix key needed). |
| `cloudflare/customer-orders.mjs:125` status endpoint | Pix instructions only when `pix` + `aguardando_pix` | Safe. | Add the `card_link` help link next to it. |
| `netlify/lib/orders-api.mjs:81` | Refuses a discount on non-Pix orders | Safe (good guard). | Keep. Test it. |
| `netlify/lib/orders-api.mjs:84` | `pix` → `aguardando_pix`, **else `aguardando_cartao`** | Would refuse the order. | Explicit map per method. |
| `src/components/CheckoutPage.jsx:389, 429, 435` | Pix discount lines and "Total no Pix" only when `pix` | Safe. | Keep. Test it. |
| `src/components/CustomerOrderPages.jsx:136` | **Always shows "Desconto nas bolsas −R$ 0,00"** | Pix wording on a card order. **Not safe (text).** | Show this line only when `pixDiscountCents > 0`. |
| `src/components/CustomerOrderPages.jsx:140` | `PixInstructions` only when `pix` | Safe. | Keep. Test it. |
| Emails | The project sends **no emails** (searched). | Nothing to check. | — |

**New test (must have):** "card_link order never gets Pix discount or Pix instructions." It checks: Worker reply has `pixDiscountCents: 0` and **no** `pix` field; status endpoint has no `pix` field; Netlify refuses a `card_link` order with a discount; the order page and checkout show no Pix key, no QR, no "Pix copia e cola", no "Desconto nas bolsas", no "Total no Pix".

## Minimum order value for 3x

- **One setting**, `card_link_min_cents`, in the store settings (Netlify DB, same new migration). **Default `0` = no minimum.** Francita chose no minimum, so it starts at `0`.
- Francita can change it in the admin, **Configurações → "Valor mínimo para cartão em 3x"**. No code change, no deploy.
- Read the same way as the Pix settings (`/api/settings`).
- Checkout: if the order total (bags + shipping) is below the minimum, the card option is greyed out with "Cartão em até 3x a partir de R$ X".
- The Worker also checks it (the server decides). Below the minimum → 409 "O cartão em até 3x está disponível a partir de R$ X." If the setting can't be read → the Worker refuses the card option (fails closed). Pix still works.

## Thank-you page (Portuguese)

Shown after "Finalizar pedido" and on `/pedido/...` while the order waits:

> **Pedido PB-0001 recebido!**
>
> Você escolheu **Cartão em até 3x sem juros**.
>
> Em breve vamos enviar o **link de pagamento seguro (PagBank ou Ton)** para o seu WhatsApp **(27) 9XXXX-XXXX**. Você pode parcelar em até 3x sem juros.
>
> **Valor total: R$ 000,00** (bolsas + frete)
>
> Sua bolsa fica reservada por até **24 horas** enquanto você conclui o pagamento.
>
> Depois que o pagamento for aprovado, confirmamos o seu pedido e começamos a preparar o envio.
>
> [Botão] **Não recebeu o link? Fale com a gente no WhatsApp**

WhatsApp button message (to the store number):
"Olá! Fiz o pedido PB-0001 (Bolsa X) e escolhi cartão em até 3x sem juros. Total: R$ 000,00. Pode me enviar o link de pagamento?"

Checkout option description: "Parcele em até 3x sem juros. Enviamos o link de pagamento seguro (PagBank ou Ton) pelo WhatsApp."
Button: "Finalizar pedido" (instead of "Gerar Pix").

## What the admin shows (Pedidos)

For a `card_link` order waiting for payment:

- Chip: **"Aguardando cartão (link)"**.
- **Valor para o link: R$ 000,00** — the full order total incl. shipping (bags R$ X + frete R$ Y), big and easy to copy, with a **"Copiar valor"** button.
- Customer name and **WhatsApp of the customer** (the phone typed at checkout) with a button **"Abrir WhatsApp da cliente"**. Ready message:
  "Olá, [nome]! Aqui está o link de pagamento seguro (PagBank ou Ton) do pedido PB-0001 (R$ 000,00, em até 3x sem juros). **Por favor, faça o pagamento em até 24 horas para garantir a sua bolsa.** [cole o link aqui]"
- Reservation end time ("Reservada até 02/12 14:30").
- **If the reservation has expired** (status `expirado`, or the reservation end time has passed), show a yellow warning above the buttons:
  **"Reserva expirada — confira se a bolsa ainda está disponível antes de enviar o link."**
- Buttons: **"Confirmar pagamento"** (same as Confirmar Pix: order → Pago / Em preparação, bags → sold, hold released) and **"Cancelar pedido"**. Late confirm after 24h works like late Pix (server checks the bag is still free; 409 if not).
- "Precisa de atenção" and the overview count include these orders (new count "Aguardando cartão (link)").
- "Marcar vendida" on a bag with an open `card_link` order confirms that order (same as Pix).

## Files that change

| File | Change |
|---|---|
| `netlify/database/migrations/<new>_add_card_link_payment.sql` | **New Netlify DB migration:** allow `card_link` in `payment_method` and `aguardando_link_cartao` in `payment_status` (drop + re-add the two CHECKs); add `store_settings.card_link_min_cents BIGINT NOT NULL DEFAULT 0 CHECK (>= 0)`. |
| `netlify/lib/orders-api.mjs` | Accept `card_link` + `aguardando_link_cartao` in create (explicit status per method), pending list, transitions. Generalize `confirmPix` to manual methods (`pix`, `card_link`), incl. late confirm. Cancel allowed like Pix. `markSold` treats it like Pix. |
| `netlify/functions/admin-orders.mjs` | New action `confirm_payment` (or reuse `confirm_pix` for both; decide in 5K-1, prefer one shared action). |
| `netlify/functions/settings.mjs`, `netlify/lib/payment-settings.mjs` | Read/save `cardLinkMinCents` (public read, admin write). |
| `cloudflare/orders.mjs` | Accept `card_link`; refuse `card` (Stripe off). Explicit status + 24h window per method. **Own `card_link` branch with no `pix` field.** Minimum-value check. WhatsApp help link (needs only `sellerWhatsapp`). |
| `cloudflare/customer-orders.mjs` | Status endpoint: while waiting, add the WhatsApp help link for `card_link` orders. |
| `cloudflare/lifecycle.mjs` / `reservations.mjs` | No logic change (hold stored as `pix`, checked above). Add a comment where `card_link` is claimed as `pix`. |
| `src/data/pix.js` (or new `src/data/card-link.js`) | WhatsApp message builders: "send me the link" (customer → store) and "here is the link, please pay within 24 hours" (store → customer). |
| `src/components/CheckoutPage.jsx` | Options: Pix + "Cartão em até 3x sem juros". Send `card_link`. No Stripe redirect. Grey out below the minimum. |
| `src/components/CustomerOrderPages.jsx` | New `CardLinkInstructions` (text above); status label; "Desconto nas bolsas" only when there is a discount. |
| `src/data/admin-orders.js` | Labels, `allowedActions` (confirm/cancel for `card_link`), `needsAttention`, `reservationExpired(order, now)`, WhatsApp-to-customer URL helper. |
| `src/components/OwnerDashboard.jsx` | Order card: value-for-link, Copiar valor, Abrir WhatsApp da cliente, expired-reservation warning, Confirmar pagamento; overview count; new setting field in Configurações. |
| `src/content/storeInfo.js` + **the 4 policy pages** | See "Policy pages" below. |
| Docs | `task5-progress.md` (5I checklist line "cardEnabled true only after Stripe is live" → "after 5K hand check"), spec, `CLAUDE.md` release order (add the new Netlify migration in step 3a; Stripe secrets no longer needed). |

### Policy pages (all text in `src/content/storeInfo.js`)

Checked 2026-12-01: **no "Stripe" word and no automatic-card wording** in any of the 4 pages or the footer. Still to update for the manual card link:

| Where | Today | Change |
|---|---|---|
| `storeInfo.cardEnabled` comment | "Keep false until Stripe is live" | "Keep false until the 5K hand check passes." Then set `true`. |
| `storeInfo.payments.card` (footer "Formas de pagamento") | "Cartão de crédito em até 3x" | "Cartão de crédito em até 3x sem juros (link seguro PagBank ou Ton, enviado pelo WhatsApp)" |
| Termos e condições → "Reserva e pagamento" | Only says the order is confirmed after payment | Add: Pix or card in up to 3x sem juros; for card, we send a link de pagamento seguro (PagBank ou Ton) on WhatsApp; the bag is held 24 hours; the order is confirmed after the payment is approved. |
| Trocas e devoluções | No refund wording at all | **No change** (Francita: no refund line for now). |
| Política de privacidade → "Como usamos os seus dados" | "meio de pagamento" | Add: we use your WhatsApp number to send the payment link. |
| Política de envio | "postada em até 24 horas após a confirmação do pagamento" | No change (works for both). |

## Tests to add

Worker (`cloudflare/*.test.mjs`, fake fetch, no network):
- **"card_link order never gets Pix discount or Pix instructions"** (create reply and status endpoint; see the check above).
- `card_link` order: total = bags + shipping, status `aguardando_link_cartao`, 24h hold, 24h pay window, hold stored as `pix`.
- `card` (Stripe) is refused while switched off.
- Works when the Pix key is empty but the store WhatsApp is set; fails closed when the WhatsApp is missing.
- Minimum value: `0` → always allowed; total below minimum → 409; settings unreadable → card refused, Pix still works.
- Customer status endpoint returns the WhatsApp help link only while waiting.
- Lifecycle: expired `card_link` hold → `expire` sent → bag released; Stripe lookup never called.

Netlify DB (`netlify/tests/`, Netlify Dev running):
- Create `card_link` order; refuse a `card_link` order with a Pix discount; refuse a `card_link` order with status `aguardando_cartao`.
- Confirm payment → `pago` / "Em preparação", bags sold, release action.
- Late confirm: OK if bag free, 409 if sold, 503 if Worker down.
- Cancel → `cancelado`; cancel of a paid order refused.
- Mark-sold on a bag with an open `card_link` order confirms it.
- Migration: old `pix`/`card` rows still valid; `card_link_min_cents` defaults to 0 and refuses negatives.

Front end (React SSR + helpers):
- Checkout shows exactly Pix + Cartão em até 3x; no Stripe text; card greyed out below the minimum.
- Thank-you page text, total, customer WhatsApp number, help button link; no Pix key, QR, "Desconto nas bolsas".
- Admin: buttons per state (waiting, expired, paid, cancelled), value-for-link, customer WhatsApp URL and message contains "Por favor, faça o pagamento em até 24 horas para garantir a sua bolsa.", expired-reservation warning shown only when expired, attention list/count, minimum-value setting field.
- Footer and policy pages: new card wording (exact footer text above, "PagBank ou Ton"); still no "Stripe"; Trocas e devoluções unchanged.

## Sessions (each ends with `npm test` all green)

- **5K-1:** Netlify DB migration (methods + minimum setting) + `orders-api.mjs` + settings + admin action + DB tests.
- **5K-2:** Worker: order creation (own `card_link` branch), minimum check, customer status endpoint, Stripe `card` refused + Worker tests (incl. the "never Pix" test).
- **5K-3:** Front end: checkout, thank-you/order page, admin dashboard (warning, WhatsApp message, setting), footer + policy texts + React tests.
- **5K-4:** Owner hand check on localhost:8889 (two browsers, confirm, late confirm with warning, cancel, expiry, minimum value), then docs and the `CLAUDE.md` release order.

**About 4 sessions** (maybe 3 if 5K-1 and 5K-2 go fast). Then 5I as planned, with only ONE Netlify push at the end.
