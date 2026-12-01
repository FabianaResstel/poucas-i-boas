import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'
import { buildPixInstructions } from '../data/pix.js'

// Vite (already a project dependency) loads the real .jsx pages in Node; nothing listens on a port.
let vite
let checkout
let customerPages

before(async () => {
  vite = await createServer({
    configFile: false,
    logLevel: 'silent',
    appType: 'custom',
    plugins: [react()],
    server: { middlewareMode: true, hmr: false, ws: false },
  })
  checkout = await vite.ssrLoadModule('/src/components/CheckoutPage.jsx')
  customerPages = await vite.ssrLoadModule('/src/components/CustomerOrderPages.jsx')
})

after(async () => {
  await vite?.close()
})

function html(component, props) {
  return renderToStaticMarkup(createElement(component, props))
}

test('5K: checkout payment choice offers exactly Pix and Cartão em até 3x sem juros (no Stripe)', () => {
  const markup = html(checkout.PaymentMethodChoice, { paymentsMode: 'test', paymentMethod: 'pix', onSelect: () => {} })
  const inputs = markup.match(/<input[^>]*>/g) ?? []
  const choices = inputs.map((input) => /value="([^"]+)"/.exec(input)?.[1])
  assert.deepEqual(choices, ['pix', 'card_link'])
  assert.match(markup, /<strong>Pix<\/strong>/)
  assert.match(markup, /<strong>Cartão em até 3x sem juros<\/strong>/)
  assert.match(markup, /Parcele em até 3x sem juros\. Enviamos o link de pagamento seguro \(PagBank ou Ton\) pelo WhatsApp\./)
  assert.deepEqual(inputs.map((input) => /\bchecked=""/.test(input)), [true, false])
  assert.ok(inputs.every((input) => !/disabled/.test(input)))
  assert.doesNotMatch(markup, /paypal|stripe/i)
})

test('5K: card option is greyed out only when the total is below the minimum', () => {
  const choice = (props) => html(checkout.PaymentMethodChoice, { paymentsMode: 'live', paymentMethod: 'card_link', onSelect: () => {}, ...props })
  const cardInput = (markup) => /<input[^>]*value="card_link"[^>]*>/.exec(markup)[0]

  const below = choice({ orderTotalCents: 9999, cardLinkMinCents: 15000 })
  assert.match(cardInput(below), /disabled=""/)
  assert.doesNotMatch(cardInput(below), /checked=""/)
  assert.match(below, /Cartão em até 3x a partir de R\$\s150,00/)
  assert.match(below, /payment-method is-disabled/)

  for (const props of [
    { orderTotalCents: 15000, cardLinkMinCents: 15000 }, // equal: allowed
    { orderTotalCents: 100, cardLinkMinCents: 0 }, // 0 = no minimum
    { orderTotalCents: 100, cardLinkMinCents: null }, // minimum not loaded: the Worker decides
    { orderTotalCents: null, cardLinkMinCents: 15000 }, // no shipping yet: total unknown
  ]) {
    const markup = choice(props)
    assert.doesNotMatch(cardInput(markup), /disabled/, JSON.stringify(props))
    assert.doesNotMatch(markup, /a partir de/)
  }
})

test('5K: checkout button says "Finalizar pedido" for the card link and "Gerar Pix" for Pix', () => {
  assert.equal(checkout.checkoutButtonLabel('card_link'), 'Finalizar pedido')
  assert.equal(checkout.checkoutButtonLabel('pix'), 'Gerar Pix')
  assert.equal(checkout.checkoutButtonLabel(null), 'Escolha como pagar')
  assert.equal(checkout.checkoutButtonLabel('card_link', true), 'Preparando seu pedido…')
})

function cardLinkOrder(overrides = {}) {
  return {
    orderNumber: 'PB-0001',
    paymentMethod: 'card_link',
    paymentStatus: 'aguardando_link_cartao',
    items: [{ name: 'Bolsa teste', unitPriceCents: 11000 }],
    bagsSubtotalCents: 11000,
    pixDiscountCents: 0,
    shippingAmountCents: 2345,
    totalCents: 13345,
    cardLink: { whatsappUrl: 'https://wa.me/5527900000000?text=Ol%C3%A1!%20Fiz%20o%20pedido%20PB-0001' },
    ...overrides,
  }
}

test('5K-4b: "Dados para entrega" shows the frete CEP as text and a locked state filled from it', () => {
  const sp = html(checkout.DeliveryCepState, { quotedCep: '01310100' })
  assert.match(sp, /CEP: <strong>01310-100<\/strong>/)
  const stateInput = /<input[^>]*>/.exec(sp)[0]
  assert.match(stateInput, /value="SP"/)
  assert.match(stateInput, /readOnly=""|readonly=""/i)
  // No CEP input inside this block: the CEP is only text here.
  assert.equal((sp.match(/<input/g) ?? []).length, 1)

  const es = html(checkout.DeliveryCepState, { quotedCep: '29090030' })
  assert.match(es, /CEP: <strong>29090-030<\/strong>/)
  assert.match(es, /value="ES"/)
})

test('5K: card link thank-you text, total, "para o WhatsApp informado no pedido" and the help button', () => {
  const order = cardLinkOrder()
  const markup = html(customerPages.CardLinkInstructions, { order })
  assert.match(markup, /Pedido PB-0001 recebido!/)
  assert.match(markup, /Você escolheu <strong>Cartão em até 3x sem juros<\/strong>/)
  assert.match(markup, /link de pagamento seguro \(PagBank ou Ton\)<\/strong> para o WhatsApp informado no pedido/)
  assert.match(markup, /Valor total: R\$\s133,45<\/strong> \(bolsas \+ frete\)/)
  assert.match(markup, /Pague em até 24 horas depois de receber o link\./)
  assert.match(markup, /reservada por até <strong>24 horas<\/strong>/)
  assert.match(markup, /Depois que o pagamento for aprovado, confirmamos o seu pedido/)
  assert.ok(markup.includes(`href="${order.cardLink.whatsappUrl}"`))
  // 5K-4b: new main-step text; the old text is gone; the button comes right after the total.
  assert.match(markup, />Receber o link de pagamento pelo WhatsApp<\/a>/)
  assert.doesNotMatch(markup, /Não recebeu o link/)
  assert.ok(markup.indexOf('Receber o link de pagamento pelo WhatsApp') < markup.indexOf('Pague em até 24 horas'))
  // The customer's own phone is never shown.
  assert.doesNotMatch(markup, /\(27\)\s?9/)

  // No help link from the Worker (store WhatsApp missing): the text still shows, without the button.
  const noHelp = html(customerPages.CardLinkInstructions, { order: cardLinkOrder({ cardLink: null }) })
  assert.match(noHelp, /Pedido PB-0001 recebido!/)
  assert.doesNotMatch(noHelp, /Receber o link de pagamento pelo WhatsApp/)
})

test('5K: card_link order never shows Pix key, QR, "Pix copia e cola", "Desconto nas bolsas" or "Total no Pix"', () => {
  const order = cardLinkOrder()
  const pages = [
    html(customerPages.CardLinkInstructions, { order }),
    html(customerPages.OrderSummary, { order }),
    html(checkout.PaymentMethodChoice, { paymentsMode: 'live', paymentMethod: 'card_link', onSelect: () => {} }),
  ]
  for (const markup of pages) {
    assert.doesNotMatch(markup, /Chave Pix|QR Code|Pix copia e cola|Desconto nas bolsas|Total no Pix|Desconto Pix/)
    assert.doesNotMatch(markup, /<img/)
  }
  // The Pix order summary still shows its discount.
  assert.match(html(customerPages.OrderSummary, { order: { ...order, paymentMethod: 'pix', pixDiscountCents: 1100 } }), /Desconto nas bolsas/)
})

test('PAYMENTS_MODE off hides payment choices; loading state waits for the Worker', () => {
  const off = html(checkout.PaymentMethodChoice, { paymentsMode: 'off', paymentMethod: null, onSelect: () => {} })
  assert.match(off, /Pagamentos indisponíveis no momento\./)
  assert.doesNotMatch(off, /payment-method"/)
  const loading = html(checkout.PaymentMethodChoice, { paymentsMode: null, paymentMethod: null, onSelect: () => {} })
  assert.match(loading, /Verificando formas de pagamento/)
})

test('MODO TESTE banner shows only in test mode', () => {
  assert.match(html(checkout.PaymentsModeBanner, { mode: 'test' }), /MODO TESTE/)
  assert.equal(html(checkout.PaymentsModeBanner, { mode: 'live' }), '')
  assert.equal(html(checkout.PaymentsModeBanner, { mode: 'off' }), '')
  assert.equal(html(checkout.PaymentsModeBanner, { mode: null }), '')
})

test('full checkout page renders without PayPal while the payment mode is loading', () => {
  const product = { id: 'bag-a', name: 'Bolsa teste', price: 110, image: '/bag.jpg', imageAlt: 'Bolsa teste' }
  const markup = html(checkout.default, { items: [{ product, quantity: 1 }], customerId: 'browser-1' })
  assert.match(markup, /Forma de pagamento/)
  assert.match(markup, /Verificando formas de pagamento/)
  assert.doesNotMatch(markup, /paypal/i)
  assert.doesNotMatch(markup, /MODO TESTE/)
})

test('Pix page shows PB-0001, Worker total, key, copy-and-paste code and WhatsApp link', () => {
  const order = {
    orderNumber: 'PB-0001',
    paymentMethod: 'pix',
    paymentStatus: 'aguardando_pix',
    items: [{ name: 'Bolsa teste', unitPriceCents: 11000 }],
    bagsSubtotalCents: 11000,
    pixDiscountCents: 1100,
    shippingAmountCents: 2345,
    totalCents: 12245,
  }
  order.pix = buildPixInstructions({
    settings: { key: 'pix@example.invalid', merchantName: 'Francita', city: 'Vitoria', sellerWhatsapp: '5527900000000' },
    order,
  })
  const markup = html(customerPages.PixInstructions, { order })
  assert.match(markup, /Pague em até 2 horas/)
  assert.match(markup, /Pedido <strong>PB-0001<\/strong>/)
  assert.match(markup, /pix@example\.invalid/)
  assert.match(markup, /R\$\s122,45/)
  assert.ok(markup.includes(order.pix.brCode))
  assert.ok(markup.includes('0506PB0001'))
  assert.ok(markup.includes(`href="${order.pix.whatsappUrl.replace(/&/g, '&amp;')}"`))
  assert.match(markup, /Já paguei: enviar comprovante no WhatsApp/)
})

test('Pix page shows a friendly message when instructions are unavailable', () => {
  const markup = html(customerPages.PixInstructions, { order: null })
  assert.match(markup, /As instruções do Pix não estão disponíveis agora/)
})

test('card success page never says paid before the webhook confirms "pago"', () => {
  for (const order of [null, { paymentStatus: 'aguardando_cartao' }, { paymentStatus: 'expirado' }]) {
    const markup = html(customerPages.PaymentSuccessMessage, { order })
    assert.match(markup, /aguardando a confirmação segura do pagamento/)
    assert.doesNotMatch(markup, /Pagamento confirmado|\bpago\b/i)
  }
  assert.match(html(customerPages.PaymentSuccessMessage, { order: { paymentStatus: 'pago' } }), /Pagamento confirmado/)
})
