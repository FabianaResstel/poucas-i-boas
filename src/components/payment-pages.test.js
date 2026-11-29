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

test('checkout payment choice offers only Cartão and Pix', () => {
  const markup = html(checkout.PaymentMethodChoice, { paymentsMode: 'test', paymentMethod: 'pix', onSelect: () => {} })
  const inputs = markup.match(/<input[^>]*>/g) ?? []
  const choices = inputs.map((input) => /value="([^"]+)"/.exec(input)?.[1])
  assert.deepEqual(choices, ['card', 'pix'])
  assert.match(markup, /<strong>Cartão<\/strong>/)
  assert.match(markup, /<strong>Pix<\/strong>/)
  assert.deepEqual(inputs.map((input) => /\bchecked=""/.test(input)), [false, true])
  assert.doesNotMatch(markup, /paypal/i)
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
