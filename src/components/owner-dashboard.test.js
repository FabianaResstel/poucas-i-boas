import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'

// Vite loads the real OwnerDashboard.jsx in Node; nothing listens on a port and nothing is fetched.
let vite
let dashboard

before(async () => {
  vite = await createServer({
    configFile: false,
    logLevel: 'silent',
    appType: 'custom',
    plugins: [react()],
    server: { middlewareMode: true, hmr: false, ws: false },
  })
  dashboard = await vite.ssrLoadModule('/src/components/OwnerDashboard.jsx')
  localAdmin = await vite.ssrLoadModule('/src/components/LocalDevAdmin.jsx')
})

let localAdmin

after(async () => {
  await vite?.close()
})

function html(component, props) {
  return renderToStaticMarkup(createElement(component, props))
}

function makeOrder(overrides = {}) {
  return {
    id: 'order-1',
    orderNumber: 'PB-0007',
    paymentMethod: 'pix',
    paymentStatus: 'aguardando_pix',
    orderStatus: 'Aguardando pagamento',
    customerName: 'Maria Teste',
    customerEmail: 'maria@example.invalid',
    customerPhone: '5527900000000',
    shippingAddress: { street: 'Rua A', number: '20', neighborhood: 'Centro', city: 'Vitória', state: 'ES', postalCode: '29000000' },
    shippingOption: 'pac',
    shippingAmountCents: 2345,
    bagsSubtotalCents: 11000,
    pixDiscountCents: 1100,
    totalCents: 12245,
    items: [{ productId: 'bag-a', name: 'Bolsa Afrodite', unitPriceCents: 11000 }],
    createdAt: '2026-11-29T12:00:00.000Z',
    ...overrides,
  }
}

function buttons(markup) {
  return [...markup.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((match) => match[1])
}

function options(markup) {
  return [...markup.matchAll(/<option[^>]*>([^<]*)<\/option>/g)].map((match) => match[1])
}

function selectTag(markup) {
  return /<select[^>]*>/.exec(markup)?.[0] ?? ''
}

test('Pix waiting: shows PB number, bags, totals from cents, shipping, customer and both buttons', () => {
  const markup = html(dashboard.OrderCard, { order: makeOrder() })
  assert.match(markup, /PB-0007/)
  assert.match(markup, /Maria Teste/)
  assert.match(markup, /Bolsa Afrodite/)
  assert.match(markup, /R\$\s110,00/) // bag price and subtotal
  assert.match(markup, /Desconto Pix/)
  assert.match(markup, /R\$\s11,00/)
  assert.match(markup, /Frete \(PAC\)/)
  assert.match(markup, /R\$\s23,45/)
  assert.match(markup, /R\$\s122,45/) // total
  assert.match(markup, /maria@example\.invalid/)
  assert.match(markup, /5527900000000/)
  assert.match(markup, /Rua A, 20 · Centro · Vitória\/ES · CEP 29000000/)
  assert.match(markup, /Forma de pagamento: Pix/)
  assert.match(markup, /Aguardando Pix/)
  assert.deepEqual(buttons(markup), ['Confirmar Pix', 'Cancelar pedido'])
  assert.deepEqual(options(markup), ['Aguardando pagamento'])
  assert.match(selectTag(markup), /disabled=""/)
  assert.doesNotMatch(markup, /exemplo/i)
})

test('card waiting: no Confirmar/Cancelar buttons, dropdown locked, card note shown', () => {
  const markup = html(dashboard.OrderCard, {
    order: makeOrder({ paymentMethod: 'card', paymentStatus: 'aguardando_cartao', pixDiscountCents: 0, totalCents: 13345 }),
  })
  assert.deepEqual(buttons(markup), [])
  assert.match(markup, /Forma de pagamento: Cartão/)
  assert.match(markup, /Aguardando cartão/)
  assert.doesNotMatch(markup, /Desconto Pix/)
  assert.deepEqual(options(markup), ['Aguardando pagamento'])
  assert.match(selectTag(markup), /disabled=""/)
  assert.match(markup, /Pagamento por cartão em andamento/)
})

test('paid: no buttons, dropdown enabled with only Em preparação / Enviado / Entregue', () => {
  const markup = html(dashboard.OrderCard, { order: makeOrder({ paymentStatus: 'pago', orderStatus: 'Em preparação' }) })
  assert.deepEqual(buttons(markup), [])
  assert.match(markup, />Pago</)
  assert.deepEqual(options(markup), ['Em preparação', 'Enviado', 'Entregue'])
  assert.doesNotMatch(selectTag(markup), /disabled/)
})

test('cancelled: no buttons, dropdown locked on Cancelado', () => {
  const markup = html(dashboard.OrderCard, { order: makeOrder({ paymentStatus: 'cancelado', orderStatus: 'Cancelado' }) })
  assert.deepEqual(buttons(markup), [])
  assert.deepEqual(options(markup), ['Cancelado'])
  assert.match(selectTag(markup), /disabled=""/)
})

test('expired Pix: only the late "Confirmar Pix (atrasado)" button', () => {
  const markup = html(dashboard.OrderCard, { order: makeOrder({ paymentStatus: 'expirado', orderStatus: 'Cancelado' }) })
  assert.deepEqual(buttons(markup), ['Confirmar Pix (atrasado)'])
})

test('busy: buttons and dropdown are disabled while a request runs', () => {
  const markup = html(dashboard.OrderCard, { order: makeOrder(), busy: true })
  const buttonTags = markup.match(/<button[^>]*>/g) ?? []
  assert.equal(buttonTags.length, 2)
  assert.ok(buttonTags.every((tag) => /disabled=""/.test(tag)))
  const paidBusy = html(dashboard.OrderCard, { order: makeOrder({ paymentStatus: 'pago', orderStatus: 'Enviado' }), busy: true })
  assert.match(selectTag(paidBusy), /disabled=""/)
})

test('MODO LOCAL banner shows only when the dashboard is in local mode', () => {
  const local = html(dashboard.default, { onSignOut: () => {}, localMode: true })
  assert.match(local, /MODO LOCAL – administradora de teste/)
  const normal = html(dashboard.default, { onSignOut: () => {} })
  assert.doesNotMatch(normal, /MODO LOCAL/)
})

test('local admin button appears only on a localhost page', () => {
  assert.equal(localAdmin.isLocalPage('localhost'), true)
  assert.equal(localAdmin.isLocalPage('127.0.0.1'), true)
  assert.equal(localAdmin.isLocalPage('poucas-i-boas.netlify.app'), false)
  assert.equal(localAdmin.isLocalPage('localhost.evil.example'), false)
  // No window (not a localhost page): renders nothing.
  assert.equal(html(localAdmin.LocalDevAdminButton, { onEnter: () => {} }), '')
})

test('Precisa de atenção lists real aguardando_pix orders only', () => {
  const orders = [
    makeOrder(),
    makeOrder({ id: 'order-2', orderNumber: 'PB-0008', paymentMethod: 'card', paymentStatus: 'aguardando_cartao' }),
    makeOrder({ id: 'order-3', orderNumber: 'PB-0009', paymentStatus: 'pago', orderStatus: 'Enviado' }),
  ]
  const markup = html(dashboard.AttentionList, { orders, onOpenOrders: () => {} })
  assert.match(markup, /PB-0007 · Aguardando Pix/)
  assert.doesNotMatch(markup, /PB-0008|PB-0009/)
  assert.doesNotMatch(markup, /Nenhum pedido para revisar/)

  const empty = html(dashboard.AttentionList, { orders: [orders[1], orders[2]], onOpenOrders: () => {} })
  assert.match(empty, /Nenhum pedido para revisar/)

  const failed = html(dashboard.AttentionList, { orders: [], ordersError: 'Entre no painel para continuar.', onOpenOrders: () => {} })
  assert.match(failed, /Entre no painel para continuar\./)
})
