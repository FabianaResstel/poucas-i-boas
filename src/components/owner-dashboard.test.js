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

function cardLinkOrder(overrides = {}) {
  return makeOrder({
    paymentMethod: 'card_link',
    paymentStatus: 'aguardando_link_cartao',
    customerPhone: '(27) 90000-0000',
    pixDiscountCents: 0,
    totalCents: 13345,
    reservationExpiresAt: '2026-12-02T17:30:00.000Z',
    ...overrides,
  })
}

const beforeEnd = Date.parse('2026-12-02T12:00:00.000Z')
const afterEnd = Date.parse('2026-12-02T18:00:00.000Z')

test('5K: card_link waiting shows label, value for the link, copy, customer WhatsApp, reserved-until and Confirmar pagamento', () => {
  const markup = html(dashboard.OrderCard, { order: cardLinkOrder(), now: beforeEnd })
  assert.match(markup, /Forma de pagamento: Cartão – link/)
  assert.match(markup, /Aguardando cartão \(link\)/)
  assert.match(markup, /Valor para o link/)
  assert.match(markup, /R\$\s133,45/)
  assert.match(markup, /bolsas R\$\s110,00 \+ frete R\$\s23,45/)
  assert.match(markup, /Reservada até 02\/12\/2026,? 14:30/)
  assert.deepEqual(buttons(markup), ['Copiar valor', 'Confirmar pagamento', 'Cancelar pedido'])
  const link = /<a[^>]*href="(https:\/\/wa\.me\/5527900000000\?text=[^"]+)"[^>]*>Abrir WhatsApp da cliente<\/a>/.exec(markup)
  assert.ok(link, 'Abrir WhatsApp da cliente link')
  const message = decodeURIComponent(link[1].replace(/&amp;/g, '&').split('text=')[1])
  assert.ok(message.includes('Por favor, faça o pagamento em até 24 horas para garantir a sua bolsa.'))
  assert.match(message, /PB-0007/)
  assert.doesNotMatch(markup, /Reserva expirada/)
  assert.doesNotMatch(markup, /Desconto Pix|Confirmar Pix/)
})

test('5K: yellow "Reserva expirada" warning only when the card_link reservation is over', () => {
  const warning = /Reserva expirada — confira se a bolsa ainda está disponível antes de enviar o link\./
  const pastEnd = html(dashboard.OrderCard, { order: cardLinkOrder(), now: afterEnd })
  assert.match(pastEnd, warning)
  assert.ok(pastEnd.indexOf('Reserva expirada') < pastEnd.indexOf('Confirmar pagamento'), 'warning above the buttons')

  const expired = html(dashboard.OrderCard, { order: cardLinkOrder({ paymentStatus: 'expirado', orderStatus: 'Cancelado' }), now: beforeEnd })
  assert.match(expired, warning)
  assert.deepEqual(buttons(expired), ['Copiar valor', 'Confirmar pagamento (atrasado)'])

  const paid = html(dashboard.OrderCard, { order: cardLinkOrder({ paymentStatus: 'pago', orderStatus: 'Em preparação' }), now: afterEnd })
  assert.doesNotMatch(paid, /Reserva expirada|Valor para o link|Abrir WhatsApp da cliente/)
  assert.deepEqual(buttons(paid), [])

  const cancelled = html(dashboard.OrderCard, { order: cardLinkOrder({ paymentStatus: 'cancelado', orderStatus: 'Cancelado' }), now: afterEnd })
  assert.doesNotMatch(cancelled, /Reserva expirada|Valor para o link/)
  assert.deepEqual(buttons(cancelled), [])

  // Pix orders never get the card link warning.
  assert.doesNotMatch(html(dashboard.OrderCard, { order: makeOrder({ paymentStatus: 'expirado', orderStatus: 'Cancelado' }), now: afterEnd }), /Reserva expirada/)
})

test('5K: Precisa de atenção lists card_link orders waiting for the link', () => {
  const markup = html(dashboard.AttentionList, { orders: [cardLinkOrder({ orderNumber: 'PB-0010' })], onOpenOrders: () => {} })
  assert.match(markup, /PB-0010 · Aguardando cartão \(link\)/)
  assert.doesNotMatch(markup, /Nenhum pedido para revisar/)
})

test('5K: Configurações has the "Valor mínimo para cartão em 3x" field', () => {
  const markup = html(dashboard.CardLinkMinSetting, { value: '150.00', onChange: () => {} })
  assert.match(markup, /Valor mínimo para cartão em 3x/)
  assert.match(markup, /<input type="number" min="0" step="0.01" value="150.00"\/>/)
  assert.match(markup, /0 = sem valor mínimo/)
})
