import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  allowedActions,
  cancelOrder,
  confirmPix,
  formatAddress,
  formatCents,
  loadOrders,
  markProductSold,
  needsAttention,
  productSavePlan,
  setFulfillment,
} from './admin-orders.js'

// Fake fetch: records every call and answers with the given status/body. No network.
function fakeFetch(status, body) {
  const calls = []
  const impl = async (url, options = {}) => {
    calls.push({ url, options, body: options.body ? JSON.parse(options.body) : undefined })
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => {
        if (body === undefined) throw new Error('no json')
        return body
      },
    }
  }
  return { impl, calls }
}

const order = (paymentMethod, paymentStatus, orderStatus) => ({ id: 'o1', paymentMethod, paymentStatus, orderStatus })

test('allowedActions: Pix waiting for payment gets Confirmar Pix and Cancelar, dropdown locked', () => {
  const actions = allowedActions(order('pix', 'aguardando_pix', 'Aguardando pagamento'))
  assert.equal(actions.confirmPix, true)
  assert.equal(actions.cancel, true)
  assert.equal(actions.latePix, false)
  assert.equal(actions.canChangeFulfillment, false)
  assert.deepEqual(actions.fulfillmentChoices, ['Aguardando pagamento'])
})

test('allowedActions: card waiting gets no buttons and a locked dropdown', () => {
  const actions = allowedActions(order('card', 'aguardando_cartao', 'Aguardando pagamento'))
  assert.equal(actions.confirmPix, false)
  assert.equal(actions.cancel, false)
  assert.equal(actions.canChangeFulfillment, false)
  assert.deepEqual(actions.fulfillmentChoices, ['Aguardando pagamento'])
})

test('allowedActions: paid order may move between preparation, sent and delivered only', () => {
  for (const method of ['pix', 'card']) {
    const actions = allowedActions(order(method, 'pago', 'Em preparação'))
    assert.equal(actions.confirmPix, false)
    assert.equal(actions.cancel, false)
    assert.equal(actions.canChangeFulfillment, true)
    assert.deepEqual(actions.fulfillmentChoices, ['Em preparação', 'Enviado', 'Entregue'])
    assert.ok(!actions.fulfillmentChoices.includes('Cancelado'))
    assert.ok(!actions.fulfillmentChoices.includes('Aguardando pagamento'))
  }
  // Moving back is allowed too: the current status is kept first, all three stay.
  assert.deepEqual(allowedActions(order('pix', 'pago', 'Entregue')).fulfillmentChoices,
    ['Entregue', 'Em preparação', 'Enviado'])
})

test('allowedActions: cancelled orders get nothing; expired Pix only gets the late confirm', () => {
  for (const method of ['pix', 'card']) {
    const actions = allowedActions(order(method, 'cancelado', 'Cancelado'))
    assert.equal(actions.confirmPix, false)
    assert.equal(actions.cancel, false)
    assert.equal(actions.canChangeFulfillment, false)
    assert.deepEqual(actions.fulfillmentChoices, ['Cancelado'])
  }
  const expiredPix = allowedActions(order('pix', 'expirado', 'Cancelado'))
  assert.equal(expiredPix.confirmPix, true)
  assert.equal(expiredPix.latePix, true)
  assert.equal(expiredPix.cancel, false)
  const expiredCard = allowedActions(order('card', 'expirado', 'Cancelado'))
  assert.equal(expiredCard.confirmPix, false)
  assert.equal(expiredCard.cancel, false)
})

test('needsAttention counts only real aguardando_pix orders', () => {
  const orders = [
    order('pix', 'aguardando_pix', 'Aguardando pagamento'),
    order('card', 'aguardando_cartao', 'Aguardando pagamento'),
    order('pix', 'pago', 'Em preparação'),
    { paymentStatus: 'Aguardando confirmação' },
  ]
  assert.equal(needsAttention(orders).length, 1)
  assert.deepEqual(needsAttention(undefined), [])
})

test('formatCents and formatAddress', () => {
  assert.match(formatCents(12245), /R\$\s122,45/)
  assert.match(formatCents(0), /R\$\s0,00/)
  assert.equal(
    formatAddress({ street: 'Rua A', number: '20', complement: 'Ap 3', neighborhood: 'Centro', city: 'Vitória', state: 'ES', postalCode: '29000000' }),
    'Rua A, 20 – Ap 3 · Centro · Vitória/ES · CEP 29000000',
  )
  assert.equal(formatAddress(null), '')
})

test('loadOrders calls GET /api/admin/orders and returns the list', async () => {
  const { impl, calls } = fakeFetch(200, { orders: [{ id: 'o1' }] })
  const orders = await loadOrders({ fetchImpl: impl })
  assert.deepEqual(orders, [{ id: 'o1' }])
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, '/api/admin/orders')
  assert.equal(calls[0].options.method, undefined)
})

test('confirmPix, cancelOrder and setFulfillment POST the right action body', async () => {
  const cases = [
    [(fetchImpl) => confirmPix('o1', { fetchImpl }), { action: 'confirm_pix', orderId: 'o1' }],
    [(fetchImpl) => cancelOrder('o1', { fetchImpl }), { action: 'cancel', orderId: 'o1' }],
    [(fetchImpl) => setFulfillment('o1', 'Enviado', { fetchImpl }), { action: 'fulfillment', orderId: 'o1', orderStatus: 'Enviado' }],
  ]
  for (const [run, expected] of cases) {
    const f = fakeFetch(200, { order: { id: 'o1' }, idempotent: false })
    const result = await run(f.impl)
    assert.deepEqual(result.order, { id: 'o1' })
    assert.equal(f.calls[0].url, '/api/admin/orders')
    assert.equal(f.calls[0].options.method, 'POST')
    assert.equal(f.calls[0].options.headers['Content-Type'], 'application/json')
    assert.deepEqual(f.calls[0].body, expected)
  }
})

test('markProductSold POSTs { productId } to the mark-sold route', async () => {
  const { impl, calls } = fakeFetch(200, { product: { id: 'bag-1', status: 'sold' } })
  await markProductSold('bag-1', { fetchImpl: impl })
  assert.equal(calls[0].url, '/api/admin/products/mark-sold')
  assert.equal(calls[0].options.method, 'POST')
  assert.deepEqual(calls[0].body, { productId: 'bag-1' })
})

test('server error text (Portuguese) is passed to the dashboard', async () => {
  const card = fakeFetch(409, { error: 'Pagamento por cartão em andamento' })
  await assert.rejects(markProductSold('bag-1', { fetchImpl: card.impl }), (error) => {
    assert.equal(error.message, 'Pagamento por cartão em andamento')
    assert.equal(error.status, 409)
    return true
  })
  const late = fakeFetch(409, { error: 'Bolsa não está mais disponível – devolva o Pix ao cliente' })
  await assert.rejects(confirmPix('o1', { fetchImpl: late.impl }), /devolva o Pix ao cliente/)
  const down = fakeFetch(503, { error: 'Não foi possível confirmar a disponibilidade agora.' })
  await assert.rejects(confirmPix('o1', { fetchImpl: down.impl }), /disponibilidade agora/)
})

test('missing error text or no connection gives a Portuguese fallback', async () => {
  const noJson = fakeFetch(500, undefined)
  await assert.rejects(cancelOrder('o1', { fetchImpl: noJson.impl }), /Não foi possível cancelar o pedido/)
  await assert.rejects(loadOrders({ fetchImpl: async () => { throw new TypeError('Failed to fetch') } }),
    /Sem conexão com o servidor/)
})

test('productSavePlan: Editar → Vendida saves with the old status, then mark-sold', () => {
  const bag = { id: 'bag-1', name: 'Bolsa', status: 'sold' }
  assert.deepEqual(productSavePlan(bag, 'available'), { body: { ...bag, status: 'available' }, thenMarkSold: true })
  // New bag saved as Vendida: create as available first.
  assert.deepEqual(productSavePlan(bag, undefined), { body: { ...bag, status: 'available' }, thenMarkSold: true })
  // Already sold, or not asking for sold: one normal save.
  assert.deepEqual(productSavePlan(bag, 'sold'), { body: bag, thenMarkSold: false })
  const available = { ...bag, status: 'available' }
  assert.deepEqual(productSavePlan(available, 'available'), { body: available, thenMarkSold: false })
})
