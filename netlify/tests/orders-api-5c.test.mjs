import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import pg from 'pg'
import { createOrdersApi } from '../lib/orders-api.mjs'
import {
  canSetAvailableWithGenericWrite,
  canSetSoldWithGenericWrite,
  productHasPaidOrder,
} from '../lib/product-status.mjs'
import { checkLatePixAvailability } from '../lib/reservation-actions.mjs'

const workerSecret = 'local-only-worker-secret'
const customerData = {
  customerName: 'Private Buyer',
  customerEmail: 'private-buyer@example.invalid',
  customerPhone: '15551234567',
  shippingAddress: { street: 'Private Street', number: '42', city: 'Vitoria', postalCode: '29090-030' },
}

function makeOrder({ id = crypto.randomUUID(), productIds = [crypto.randomUUID()], method = 'card', expiresAt } = {}) {
  return {
    id,
    customerAccessTokenHash: 'a'.repeat(64),
    ...customerData,
    shippingOption: 'PAC',
    shippingAmountCents: 1234,
    bagsSubtotalCents: productIds.length * 5000,
    pixDiscountCents: method === 'pix' ? productIds.length * 500 : 0,
    totalCents: productIds.length * (method === 'pix' ? 4500 : 5000) + 1234,
    paymentMethod: method,
    paymentStatus: { pix: 'aguardando_pix', card: 'aguardando_cartao', card_link: 'aguardando_link_cartao' }[method],
    orderStatus: 'Aguardando pagamento',
    items: productIds.map((productId, index) => ({
      productId,
      name: `Local Bag ${index + 1}`,
      image: '/local-test.jpg',
      unitPriceCents: 5000,
    })),
    reservationExpiresAt: expiresAt ?? new Date(Date.now() + 60 * 60 * 1000).toISOString(),
  }
}

function request(path, method, body, secret = workerSecret) {
  return new Request(`https://local.test${path}`, {
    method,
    headers: {
      ...(secret ? { 'X-Worker-Secret': secret } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })
}

async function responseBody(response) {
  return response.json()
}

async function localPool(t) {
  let state
  try {
    state = JSON.parse(await readFile(path.resolve('.netlify/state.json'), 'utf8'))
  } catch {
    t.skip('Local Netlify database state is unavailable.')
    return null
  }
  const connectionString = process.env.NETLIFY_DB_URL ?? state.dbConnectionString
  let databaseUrl
  try {
    databaseUrl = new URL(connectionString)
  } catch {
    t.skip('Local Netlify database connection is unavailable.')
    return null
  }
  if (!['localhost', '127.0.0.1', '::1'].includes(databaseUrl.hostname)) {
    t.skip('Safety check: refusing tests unless the database host is localhost.')
    return null
  }
  const pool = new pg.Pool({ connectionString })
  try {
    await pool.query('SELECT 1')
  } catch {
    await pool.end()
    t.skip('The localhost database is not running.')
    return null
  }
  return pool
}

async function addProducts(pool, productIds) {
  for (const [index, id] of productIds.entries()) {
    await pool.query(`
      INSERT INTO products (id, name, price, image_path, image_alt)
      VALUES ($1, $2, 50, '/local-test.jpg', $2)
    `, [id, `5C Local Bag ${index + 1}`])
  }
}

async function cleanup(pool, orderIds, productIds) {
  await pool.query('DELETE FROM orders WHERE id = ANY($1::text[])', [orderIds])
  await pool.query('DELETE FROM products WHERE id = ANY($1::text[])', [productIds])
  await pool.end()
}

test('Worker internal API rejects a missing or wrong shared secret', async () => {
  const api = createOrdersApi({ pool: {}, workerSecret })
  const missing = await api.internal(request('/api/internal/orders', 'POST', { action: 'create', order: {} }, null))
  const wrong = await api.internal(request('/api/internal/orders', 'POST', { action: 'create', order: {} }, 'wrong-secret'))
  assert.equal(missing.status, 401)
  assert.equal(wrong.status, 401)
  assert.deepEqual(await responseBody(missing), { error: 'Não autorizado.' })
  assert.deepEqual(await responseBody(wrong), { error: 'Não autorizado.' })
})

test('dashboard order endpoints reject unauthenticated and non-admin users', async () => {
  const unauthenticated = createOrdersApi({ pool: {}, getUser: async () => null })
  const nonAdmin = createOrdersApi({ pool: {}, getUser: async () => ({ roles: ['customer'] }) })
  assert.equal((await unauthenticated.dashboard(request('/api/admin/orders', 'GET'))).status, 401)
  assert.equal((await nonAdmin.dashboard(request('/api/admin/orders', 'GET'))).status, 403)
  assert.equal((await nonAdmin.markSold(request('/api/admin/products/mark-sold', 'POST', { productId: 'x' }))).status, 403)
})

test('generic product writes cannot transition a bag to sold', () => {
  assert.equal(canSetSoldWithGenericWrite('POST', 'sold', null), false)
  assert.equal(canSetSoldWithGenericWrite('PUT', 'sold', 'available'), false)
  assert.equal(canSetSoldWithGenericWrite('PUT', 'sold', 'sold'), true)
  assert.equal(canSetSoldWithGenericWrite('PUT', 'available', 'sold'), true)
})

test('Worker create and payment transitions are idempotent and keep customer data out of Worker responses', async (t) => {
  const pool = await localPool(t)
  if (!pool) return
  const orderId = crypto.randomUUID()
  const productId = crypto.randomUUID()
  try {
    await addProducts(pool, [productId])
    const api = createOrdersApi({ pool, workerSecret, getUser: async () => ({ roles: ['admin'] }) })
    const order = makeOrder({ id: orderId, productIds: [productId] })
    const first = await api.internal(request('/api/internal/orders', 'POST', { action: 'create', order }))
    const firstBody = await responseBody(first)
    assert.equal(first.status, 201)
    assert.match(firstBody.order.orderNumber, /^PB-\d{4,}$/)
    assert.equal(JSON.stringify(firstBody).includes(customerData.customerEmail), false)
    assert.equal(JSON.stringify(firstBody).includes('Private Street'), false)

    const duplicate = await api.internal(request('/api/internal/orders', 'POST', { action: 'create', order }))
    const duplicateBody = await responseBody(duplicate)
    assert.equal(duplicate.status, 200)
    assert.equal(duplicateBody.idempotent, true)
    assert.equal(duplicateBody.order.orderNumber, firstBody.order.orderNumber)

    const paid = () => api.internal(request('/api/internal/orders', 'PATCH', { action: 'mark_paid', orderId }))
    const paidFirst = await paid()
    const paidAgain = await paid()
    assert.equal(paidFirst.status, 200)
    const paidAgainBody = await responseBody(paidAgain)
    assert.deepEqual(paidAgainBody.reservationAction, { type: 'release', productIds: [productId], orderId })
    assert.equal(paidAgainBody.idempotent, true)
    const { rows: saved } = await pool.query('SELECT payment_status, order_status FROM orders WHERE id = $1', [orderId])
    assert.deepEqual(saved[0], { payment_status: 'pago', order_status: 'Em preparação' })
    const { rows: bag } = await pool.query('SELECT status FROM products WHERE id = $1', [productId])
    assert.equal(bag[0].status, 'sold')

    const adminApi = createOrdersApi({ pool, getUser: async () => ({ roles: ['admin'] }) })
    const list = await adminApi.dashboard(request('/api/admin/orders', 'GET'))
    const listedOrder = (await responseBody(list)).orders.find((entry) => entry.id === orderId)
    assert.equal(list.status, 200)
    assert.equal(listedOrder.customerEmail, customerData.customerEmail)
    assert.equal(listedOrder.shippingAddress.street, 'Private Street')
    const updateFulfillment = () => adminApi.dashboard(request('/api/admin/orders', 'PATCH', {
      action: 'fulfillment',
      orderId,
      orderStatus: 'Enviado',
    }))
    assert.equal((await responseBody(await updateFulfillment())).idempotent, false)
    assert.equal((await responseBody(await updateFulfillment())).idempotent, true)
  } finally {
    await cleanup(pool, [orderId], [productId])
  }
})

test('Worker cancellation and expiry repeat safely without returning customer fields', async (t) => {
  const pool = await localPool(t)
  if (!pool) return
  const orderIds = [crypto.randomUUID(), crypto.randomUUID()]
  try {
    const api = createOrdersApi({ pool, workerSecret })
    for (const [index, action] of ['cancel', 'expire'].entries()) {
      const order = makeOrder({ id: orderIds[index], method: index ? 'pix' : 'card' })
      assert.equal((await api.internal(request('/api/internal/orders', 'POST', { action: 'create', order }))).status, 201)
      const mutate = () => api.internal(request('/api/internal/orders', 'PATCH', { action, orderId: order.id }))
      const first = await mutate()
      const second = await mutate()
      assert.equal(first.status, 200)
      const secondBody = await responseBody(second)
      assert.equal(secondBody.idempotent, true)
      assert.equal(JSON.stringify(secondBody).includes(customerData.customerEmail), false)
      assert.deepEqual(secondBody.reservationAction, action === 'cancel'
        ? { type: 'keep', orderId: order.id, productIds: order.items.map((item) => item.productId) }
        : { type: 'release', productIds: order.items.map((item) => item.productId), orderId: order.id })
      if (action === 'cancel') {
        const expiredEvent = await api.internal(request('/api/internal/orders', 'PATCH', {
          action: 'expire',
          orderId: order.id,
        }))
        assert.equal(expiredEvent.status, 200)
        assert.equal((await responseBody(expiredEvent)).idempotent, true)
      }
    }
  } finally {
    await cleanup(pool, orderIds, [])
  }
})

test('internal Stripe read is private, saves the session id idempotently, and paid webhook wins over cancel', async (t) => {
  const pool = await localPool(t)
  if (!pool) return
  const orderId = crypto.randomUUID()
  const productIds = [crypto.randomUUID()]
  try {
    await addProducts(pool, productIds)
    const api = createOrdersApi({ pool, workerSecret })
    const order = makeOrder({ id: orderId, productIds, method: 'card' })
    assert.equal((await api.internal(request('/api/internal/orders', 'POST', { action: 'create', order }))).status, 201)

    const read = await api.internal(request(`/api/internal/orders?orderId=${orderId}`, 'GET'))
    const saved = (await responseBody(read)).order
    assert.equal(read.status, 200)
    assert.equal(saved.paymentMethod, 'card')
    assert.equal(saved.totalCents, order.totalCents)
    assert.equal(saved.items[0].unitPriceCents, order.items[0].unitPriceCents)
    assert.equal(saved.customerEmail, customerData.customerEmail)
    assert.equal('customerName' in saved, false)
    assert.equal('customerPhone' in saved, false)
    assert.equal('shippingAddress' in saved, false)

    const session = {
      action: 'checkout_session',
      orderId,
      stripeSessionId: 'cs_test_local_mock',
      paymentExpiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      reservationExpiresAt: new Date(Date.now() + 65 * 60 * 1000).toISOString(),
    }
    const firstSave = await api.internal(request('/api/internal/orders', 'PATCH', session))
    const repeatedSave = await api.internal(request('/api/internal/orders', 'PATCH', session))
    assert.equal(firstSave.status, 200)
    assert.equal((await responseBody(firstSave)).idempotent, false)
    assert.equal((await responseBody(repeatedSave)).idempotent, true)

    const cancelled = await api.internal(request('/api/internal/orders', 'PATCH', { action: 'cancel', orderId }))
    assert.equal((await responseBody(cancelled)).reservationAction.type, 'keep')
    const paid = await api.internal(request('/api/internal/orders', 'PATCH', { action: 'mark_paid', orderId }))
    assert.equal(paid.status, 200)
    const paidBody = await responseBody(paid)
    assert.equal(paidBody.order.paymentStatus, 'pago')
    assert.equal(paidBody.order.orderStatus, 'Em preparação')
    const { rows } = await pool.query('SELECT status FROM products WHERE id = $1', [productIds[0]])
    assert.equal(rows[0].status, 'sold')
  } finally {
    await cleanup(pool, [orderId], productIds)
  }
})

test('mark sold confirms an open Pix order and requests idempotent reservation release', async (t) => {
  const pool = await localPool(t)
  if (!pool) return
  const productIds = [crypto.randomUUID(), crypto.randomUUID()]
  const orderId = crypto.randomUUID()
  try {
    await addProducts(pool, productIds)
    const api = createOrdersApi({ pool, workerSecret, getUser: async () => ({ roles: ['admin'] }) })
    const order = makeOrder({ id: orderId, productIds, method: 'pix' })
    const created = await api.internal(request('/api/internal/orders', 'POST', { action: 'create', order }))
    assert.equal(created.status, 201)
    const { rows: savedOrder } = await pool.query('SELECT items FROM orders WHERE id = $1', [orderId])
    assert.equal(savedOrder[0].items.length, 2)
    const first = await api.markSold(request('/api/admin/products/mark-sold', 'POST', { productId: productIds[0] }))
    const second = await api.markSold(request('/api/admin/products/mark-sold', 'POST', { productId: productIds[0] }))
    assert.equal(first.status, 200)
    assert.deepEqual((await responseBody(first)).reservationAction, { type: 'release', productIds, orderId })
    assert.deepEqual((await responseBody(second)).reservationAction, { type: 'release', productIds, orderId })
    const { rows } = await pool.query('SELECT payment_status, order_status FROM orders WHERE id = $1', [orderId])
    assert.deepEqual(rows[0], { payment_status: 'pago', order_status: 'Em preparação' })
  } finally {
    await cleanup(pool, [orderId], productIds)
  }
})

test('mark sold blocks an open card order and works when no order is open', async (t) => {
  const pool = await localPool(t)
  if (!pool) return
  const productIds = [crypto.randomUUID(), crypto.randomUUID()]
  const orderId = crypto.randomUUID()
  try {
    await addProducts(pool, productIds)
    const api = createOrdersApi({ pool, workerSecret, getUser: async () => ({ roles: ['admin'] }) })
    const order = makeOrder({ id: orderId, productIds: [productIds[0]], method: 'card' })
    const created = await api.internal(request('/api/internal/orders', 'POST', { action: 'create', order }))
    assert.equal(created.status, 201)
    const blocked = await api.markSold(request('/api/admin/products/mark-sold', 'POST', { productId: productIds[0] }))
    assert.equal(blocked.status, 409)
    assert.deepEqual(await responseBody(blocked), { error: 'Pagamento por cartão em andamento' })
    const { rows: stillAvailable } = await pool.query('SELECT status FROM products WHERE id = $1', [productIds[0]])
    assert.equal(stillAvailable[0].status, 'available')

    const noOrder = await api.markSold(request('/api/admin/products/mark-sold', 'POST', { productId: productIds[1] }))
    assert.equal(noOrder.status, 200)
    assert.deepEqual((await responseBody(noOrder)).reservationAction, { type: 'release', productIds: [productIds[1]] })
  } finally {
    await cleanup(pool, [orderId], productIds)
  }
})

test('late Pix confirmation succeeds only when the Worker availability hook permits it', async (t) => {
  const pool = await localPool(t)
  if (!pool) return
  const productIds = [crypto.randomUUID(), crypto.randomUUID()]
  const orderIds = [crypto.randomUUID(), crypto.randomUUID()]
  try {
    await addProducts(pool, productIds)
    const availableApi = createOrdersApi({
      pool,
      workerSecret,
      getUser: async () => ({ roles: ['admin'] }),
      checkLatePixAvailability: async () => true,
    })
    const blockedApi = createOrdersApi({
      pool,
      workerSecret,
      getUser: async () => ({ roles: ['admin'] }),
      checkLatePixAvailability: async () => false,
    })
    for (const [index, api] of [availableApi, blockedApi].entries()) {
      const order = makeOrder({
        id: orderIds[index],
        productIds: [productIds[index]],
        method: 'pix',
        expiresAt: new Date(Date.now() - 1000).toISOString(),
      })
      const created = await api.internal(request('/api/internal/orders', 'POST', { action: 'create', order }))
      assert.equal(created.status, 201)
      if (index === 0) {
        const expired = await api.internal(request('/api/internal/orders', 'PATCH', {
          action: 'expire',
          orderId: orderIds[index],
        }))
        assert.equal(expired.status, 200)
      }
    }
    const allowed = await availableApi.dashboard(request('/api/admin/orders', 'POST', { action: 'confirm_pix', orderId: orderIds[0] }))
    const denied = await blockedApi.dashboard(request('/api/admin/orders', 'POST', { action: 'confirm_pix', orderId: orderIds[1] }))
    assert.equal(allowed.status, 200)
    const allowedBody = await responseBody(allowed)
    assert.equal(allowedBody.order.paymentStatus, 'pago')
    assert.equal(allowedBody.order.orderStatus, 'Em preparação')
    assert.deepEqual(allowedBody.reservationAction, { type: 'release', productIds: [productIds[0]], orderId: orderIds[0] })
    assert.equal(denied.status, 409)
    assert.deepEqual(await responseBody(denied), { error: 'Bolsa não está mais disponível – devolva o Pix ao cliente' })
    const { rows } = await pool.query('SELECT payment_status FROM orders WHERE id = $1', [orderIds[1]])
    assert.equal(rows[0].payment_status, 'aguardando_pix')
  } finally {
    await cleanup(pool, orderIds, productIds)
  }
})

// ---- 5H Part 1: server rules for the dashboard ----

const adminUser = async () => ({ roles: ['admin'] })

function dashboardAction(api, body) {
  return api.dashboard(request('/api/admin/orders', 'PATCH', body))
}

async function createOrder(api, order) {
  const created = await api.internal(request('/api/internal/orders', 'POST', { action: 'create', order }))
  assert.equal(created.status, 201)
}

async function savedStatuses(pool, orderId) {
  const { rows } = await pool.query('SELECT payment_status, order_status FROM orders WHERE id = $1', [orderId])
  return rows[0]
}

test('5H: a sold bag can go back to available only when it has no paid order', () => {
  assert.equal(canSetAvailableWithGenericWrite('available', 'sold', true), false)
  assert.equal(canSetAvailableWithGenericWrite('available', 'sold', false), true)
  assert.equal(canSetAvailableWithGenericWrite('available', 'available', true), true)
  assert.equal(canSetAvailableWithGenericWrite('sold', 'sold', true), true)
})

test('5H: the dashboard orders function wires the late Pix availability check', async () => {
  const source = await readFile(path.resolve('netlify/functions/admin-orders.mjs'), 'utf8')
  assert.match(source, /checkLatePixAvailability:\s*\(input\)\s*=>\s*checkLatePixAvailability\(input\)/)
})

test('5H: late Pix availability helper calls only the local Worker hook and fails closed', async () => {
  const env = { CONTEXT: 'dev', RESERVATION_WORKER_URL: 'http://localhost:8787', WORKER_SHARED_SECRET: workerSecret }
  const calls = []
  const fakeFetch = (available, ok = true) => async (url, init) => {
    calls.push({ url: String(url), init })
    return Response.json({ available }, { status: ok ? 200 : 503 })
  }
  const input = { orderId: 'order-1', productIds: ['bag-1'] }
  assert.equal(await checkLatePixAvailability(input, { env, fetchImpl: fakeFetch(true) }), true)
  assert.equal(await checkLatePixAvailability(input, { env, fetchImpl: fakeFetch(false) }), false)
  assert.equal(calls[0].url, 'http://localhost:8787/api/internal/reservations/late-pix-check')
  assert.equal(calls[0].init.headers['X-Worker-Secret'], workerSecret)
  assert.deepEqual(JSON.parse(calls[0].init.body), input)
  await assert.rejects(checkLatePixAvailability(input, { env, fetchImpl: fakeFetch(true, false) }))
  await assert.rejects(checkLatePixAvailability(input, { env: { ...env, WORKER_SHARED_SECRET: '' }, fetchImpl: fakeFetch(true) }))
  await assert.rejects(checkLatePixAvailability(input, {
    env: { ...env, RESERVATION_WORKER_URL: 'https://example.invalid' },
    fetchImpl: fakeFetch(true),
  }))
  assert.equal(calls.length, 3)
})

test('5H: late Pix confirmation is refused when the bag was sold, and fails closed when the Worker is down', async (t) => {
  const pool = await localPool(t)
  if (!pool) return
  const productIds = [crypto.randomUUID(), crypto.randomUUID()]
  const orderIds = [crypto.randomUUID(), crypto.randomUUID()]
  let hookCalls = 0
  try {
    await addProducts(pool, productIds)
    const past = new Date(Date.now() - 1000).toISOString()
    const soldApi = createOrdersApi({
      pool, workerSecret, getUser: adminUser,
      checkLatePixAvailability: async () => { hookCalls += 1; return true },
    })
    const downApi = createOrdersApi({
      pool, workerSecret, getUser: adminUser,
      checkLatePixAvailability: async () => { throw new Error('Worker down') },
    })
    await createOrder(soldApi, makeOrder({ id: orderIds[0], productIds: [productIds[0]], method: 'pix', expiresAt: past }))
    await createOrder(soldApi, makeOrder({ id: orderIds[1], productIds: [productIds[1]], method: 'pix', expiresAt: past }))
    await pool.query("UPDATE products SET status = 'sold' WHERE id = $1", [productIds[0]])

    const sold = await dashboardAction(soldApi, { action: 'confirm_pix', orderId: orderIds[0] })
    assert.equal(sold.status, 409)
    assert.deepEqual(await responseBody(sold), { error: 'Bolsa não está mais disponível – devolva o Pix ao cliente' })
    assert.equal(hookCalls, 0)

    const down = await dashboardAction(downApi, { action: 'confirm_pix', orderId: orderIds[1] })
    assert.equal(down.status, 503)
    for (const orderId of orderIds) {
      assert.deepEqual(await savedStatuses(pool, orderId), { payment_status: 'aguardando_pix', order_status: 'Aguardando pagamento' })
    }
  } finally {
    await cleanup(pool, orderIds, productIds)
  }
})

test('5H: seller cancels a Pix order (hold released) but cannot cancel an open card order', async (t) => {
  const pool = await localPool(t)
  if (!pool) return
  const productIds = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()]
  const [pixId, cardId, cardClosedId] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()]
  try {
    await addProducts(pool, productIds)
    const api = createOrdersApi({ pool, workerSecret, getUser: adminUser })
    await createOrder(api, makeOrder({ id: pixId, productIds: [productIds[0]], method: 'pix' }))
    await createOrder(api, makeOrder({ id: cardId, productIds: [productIds[1]], method: 'card' }))
    await createOrder(api, makeOrder({ id: cardClosedId, productIds: [productIds[2]], method: 'card' }))

    const pixCancel = await dashboardAction(api, { action: 'cancel', orderId: pixId })
    const pixBody = await responseBody(pixCancel)
    assert.equal(pixCancel.status, 200)
    assert.equal(pixBody.idempotent, false)
    assert.deepEqual(pixBody.reservationAction, { type: 'release', productIds: [productIds[0]], orderId: pixId })
    assert.deepEqual(await savedStatuses(pool, pixId), { payment_status: 'cancelado', order_status: 'Cancelado' })
    const pixAgain = await responseBody(await dashboardAction(api, { action: 'cancel', orderId: pixId }))
    assert.equal(pixAgain.idempotent, true)

    const cardCancel = await dashboardAction(api, { action: 'cancel', orderId: cardId })
    assert.equal(cardCancel.status, 409)
    assert.deepEqual(await responseBody(cardCancel), { error: 'Pagamento por cartão em andamento' })
    assert.deepEqual(await savedStatuses(pool, cardId), { payment_status: 'aguardando_cartao', order_status: 'Aguardando pagamento' })

    // Customer already left Stripe (cancel return): repeat is safe and keeps her normal reservation.
    await api.internal(request('/api/internal/orders', 'PATCH', { action: 'cancel', orderId: cardClosedId }))
    const closedCancel = await responseBody(await dashboardAction(api, { action: 'cancel', orderId: cardClosedId }))
    assert.equal(closedCancel.idempotent, true)
    assert.equal(closedCancel.reservationAction, null)

    // Refused confirmations: a card order and a cancelled Pix order.
    assert.equal((await dashboardAction(api, { action: 'confirm_pix', orderId: cardId })).status, 409)
    assert.equal((await dashboardAction(api, { action: 'confirm_pix', orderId: pixId })).status, 409)
  } finally {
    await cleanup(pool, [pixId, cardId, cardClosedId], productIds)
  }
})

test('5H: fulfillment changes follow the payment rules', async (t) => {
  const pool = await localPool(t)
  if (!pool) return
  const productIds = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()]
  const [unpaidId, paidId, cancelledId, expiredId] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()]
  try {
    await addProducts(pool, productIds)
    const api = createOrdersApi({ pool, workerSecret, getUser: adminUser })
    await createOrder(api, makeOrder({ id: unpaidId, productIds: [productIds[0]], method: 'pix' }))
    await createOrder(api, makeOrder({ id: paidId, productIds: [productIds[1]], method: 'pix' }))
    await createOrder(api, makeOrder({ id: cancelledId, productIds: [productIds[2]], method: 'pix' }))
    await createOrder(api, makeOrder({ id: expiredId, method: 'pix' }))
    assert.equal((await dashboardAction(api, { action: 'confirm_pix', orderId: paidId })).status, 200)
    assert.equal((await dashboardAction(api, { action: 'cancel', orderId: cancelledId })).status, 200)
    await api.internal(request('/api/internal/orders', 'PATCH', { action: 'expire', orderId: expiredId }))

    const change = async (orderId, orderStatus) => {
      const response = await dashboardAction(api, { action: 'fulfillment', orderId, orderStatus })
      return { status: response.status, body: await responseBody(response) }
    }

    // Allowed: paid order moves between Em preparação, Enviado and Entregue (also back, to fix mistakes).
    for (const status of ['Enviado', 'Entregue', 'Enviado', 'Em preparação']) {
      const result = await change(paidId, status)
      assert.equal(result.status, 200)
      assert.equal(result.body.order.orderStatus, status)
      assert.equal(result.body.idempotent, false)
    }
    assert.equal((await change(paidId, 'Em preparação')).body.idempotent, true)

    // Refused.
    const refusals = [
      [unpaidId, 'Enviado', 'Confirme o pagamento antes de mudar o status do pedido.'],
      [unpaidId, 'Em preparação', 'Confirme o pagamento antes de mudar o status do pedido.'],
      [unpaidId, 'Cancelado', 'Para cancelar, use o botão Cancelar pedido.'],
      [paidId, 'Cancelado', 'Para cancelar, use o botão Cancelar pedido.'],
      [paidId, 'Aguardando pagamento', 'O status "Aguardando pagamento" muda sozinho e não pode ser escolhido.'],
      [cancelledId, 'Em preparação', 'Pedido cancelado ou expirado não pode ser alterado.'],
      [expiredId, 'Enviado', 'Pedido cancelado ou expirado não pode ser alterado.'],
    ]
    for (const [orderId, status, error] of refusals) {
      const result = await change(orderId, status)
      assert.equal(result.status, 409, `${status} should be refused`)
      assert.deepEqual(result.body, { error })
    }
    assert.equal((await change(paidId, 'Perdido')).status, 400)
    assert.deepEqual(await savedStatuses(pool, unpaidId), { payment_status: 'aguardando_pix', order_status: 'Aguardando pagamento' })
    assert.deepEqual(await savedStatuses(pool, cancelledId), { payment_status: 'cancelado', order_status: 'Cancelado' })
  } finally {
    await cleanup(pool, [unpaidId, paidId, cancelledId, expiredId], productIds)
  }
})

test('5H: paid-order lookup used by the product PUT guard', async (t) => {
  const pool = await localPool(t)
  if (!pool) return
  const productIds = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()]
  const [paidId, cancelledId] = [crypto.randomUUID(), crypto.randomUUID()]
  try {
    await addProducts(pool, productIds)
    const api = createOrdersApi({ pool, workerSecret, getUser: adminUser })
    await createOrder(api, makeOrder({ id: paidId, productIds: [productIds[0]], method: 'pix' }))
    await createOrder(api, makeOrder({ id: cancelledId, productIds: [productIds[1]], method: 'pix' }))
    assert.equal((await dashboardAction(api, { action: 'confirm_pix', orderId: paidId })).status, 200)
    assert.equal((await dashboardAction(api, { action: 'cancel', orderId: cancelledId })).status, 200)

    assert.equal(await productHasPaidOrder(pool, productIds[0]), true)
    assert.equal(await productHasPaidOrder(pool, productIds[1]), false)
    assert.equal(await productHasPaidOrder(pool, productIds[2]), false)
  } finally {
    await cleanup(pool, [paidId, cancelledId], productIds)
  }
})

test('unexpected database errors never expose or log customer data', async () => {
  const logEntries = []
  const privateSentinel = 'private-buyer@example.invalid Private Street'
  const api = createOrdersApi({
    pool: { query: async () => { throw new Error(`DB rejected ${privateSentinel}`) } },
    getUser: async () => ({ roles: ['admin'] }),
    logger: { error: (...args) => logEntries.push(args.join(' ')) },
  })
  const response = await api.dashboard(request('/api/admin/orders', 'GET'))
  const bodyText = JSON.stringify(await responseBody(response))
  assert.equal(response.status, 500)
  assert.equal(bodyText.includes(privateSentinel), false)
  assert.equal(logEntries.join(' ').includes(privateSentinel), false)
  assert.deepEqual(logEntries, ['Orders API operation failed'])
})

// ---- 5K: manual card link ("Cartão em até 3x sem juros"), confirmed by hand like Pix ----

test('5K: card_link create is refused with a Pix discount or a wrong waiting status (no database needed)', async () => {
  const api = createOrdersApi({ pool: {}, workerSecret })
  const base = makeOrder({ method: 'card_link' })
  assert.equal(base.paymentStatus, 'aguardando_link_cartao')
  assert.equal(base.pixDiscountCents, 0)
  const withDiscount = { ...base, pixDiscountCents: 500, totalCents: base.totalCents - 500 }
  const cardStatus = { ...base, paymentStatus: 'aguardando_cartao' }
  const pixStatus = { ...base, paymentStatus: 'aguardando_pix' }
  const linkStatusOnPix = { ...makeOrder({ method: 'pix' }), paymentStatus: 'aguardando_link_cartao' }
  for (const order of [withDiscount, cardStatus, pixStatus, linkStatusOnPix]) {
    const response = await api.internal(request('/api/internal/orders', 'POST', { action: 'create', order }))
    assert.equal(response.status, 400)
    assert.deepEqual(await responseBody(response), { error: 'Dados do pedido inválidos.' })
  }
})

test('5K: card_link order is created, confirmed (pago / Em preparação, bags sold, hold released)', async (t) => {
  const pool = await localPool(t)
  if (!pool) return
  const productIds = [crypto.randomUUID(), crypto.randomUUID()]
  const orderId = crypto.randomUUID()
  try {
    await addProducts(pool, productIds)
    const api = createOrdersApi({ pool, workerSecret, getUser: adminUser })
    const order = makeOrder({ id: orderId, productIds, method: 'card_link' })
    await createOrder(api, order)
    const { rows } = await pool.query(
      'SELECT payment_method, payment_status, pix_discount_cents, total_cents FROM orders WHERE id = $1',
      [orderId],
    )
    assert.deepEqual(
      { ...rows[0], pix_discount_cents: Number(rows[0].pix_discount_cents), total_cents: Number(rows[0].total_cents) },
      { payment_method: 'card_link', payment_status: 'aguardando_link_cartao', pix_discount_cents: 0, total_cents: 10000 + 1234 },
    )
    const listed = (await responseBody(await api.dashboard(request('/api/admin/orders', 'GET'))))
      .orders.find((entry) => entry.id === orderId)
    assert.equal(listed.paymentMethod, 'card_link')
    assert.equal(listed.paymentStatus, 'aguardando_link_cartao')

    const confirmed = await dashboardAction(api, { action: 'confirm_payment', orderId })
    assert.equal(confirmed.status, 200)
    const body = await responseBody(confirmed)
    assert.equal(body.order.paymentStatus, 'pago')
    assert.equal(body.order.orderStatus, 'Em preparação')
    assert.equal(body.idempotent, false)
    assert.deepEqual(body.reservationAction, { type: 'release', productIds, orderId })
    const { rows: bags } = await pool.query('SELECT status FROM products WHERE id = ANY($1::text[])', [productIds])
    assert.deepEqual(bags.map((bag) => bag.status), ['sold', 'sold'])

    const again = await responseBody(await dashboardAction(api, { action: 'confirm_payment', orderId }))
    assert.equal(again.idempotent, true)
  } finally {
    await cleanup(pool, [orderId], productIds)
  }
})

test('5K-4a: GET /api/admin/orders returns reservationExpiresAt and paymentExpiresAt for a card_link order', async (t) => {
  const pool = await localPool(t)
  if (!pool) return
  const productIds = [crypto.randomUUID()]
  const orderId = crypto.randomUUID()
  try {
    await addProducts(pool, productIds)
    const api = createOrdersApi({ pool, workerSecret, getUser: adminUser })
    const reservationExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000)
    reservationExpiresAt.setMilliseconds(0)
    const order = {
      ...makeOrder({ id: orderId, productIds, method: 'card_link', expiresAt: reservationExpiresAt.toISOString() }),
      paymentExpiresAt: reservationExpiresAt.toISOString(),
    }
    await createOrder(api, order)
    const response = await api.dashboard(request('/api/admin/orders', 'GET'))
    assert.equal(response.status, 200)
    const listed = (await responseBody(response)).orders.find((entry) => entry.id === orderId)
    assert.equal(listed.paymentMethod, 'card_link')
    assert.equal(typeof listed.reservationExpiresAt, 'string')
    assert.equal(Date.parse(listed.reservationExpiresAt), reservationExpiresAt.getTime())
    assert.equal(Date.parse(listed.paymentExpiresAt), reservationExpiresAt.getTime())
  } finally {
    await cleanup(pool, [orderId], productIds)
  }
})

test('5K: late card_link confirm works if the bag is free, 409 if sold, 503 if the Worker is down', async (t) => {
  const pool = await localPool(t)
  if (!pool) return
  const productIds = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()]
  const [freeId, soldId, downId] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()]
  try {
    await addProducts(pool, productIds)
    const past = new Date(Date.now() - 1000).toISOString()
    let hookCalls = 0
    const freeApi = createOrdersApi({
      pool, workerSecret, getUser: adminUser,
      checkLatePixAvailability: async () => { hookCalls += 1; return true },
    })
    const downApi = createOrdersApi({
      pool, workerSecret, getUser: adminUser,
      checkLatePixAvailability: async () => { throw new Error('Worker down') },
    })
    for (const [index, id] of [freeId, soldId, downId].entries()) {
      await createOrder(freeApi, makeOrder({ id, productIds: [productIds[index]], method: 'card_link', expiresAt: past }))
    }
    // The first one was already expired by the cron.
    assert.equal((await freeApi.internal(request('/api/internal/orders', 'PATCH', { action: 'expire', orderId: freeId }))).status, 200)
    await pool.query("UPDATE products SET status = 'sold' WHERE id = $1", [productIds[1]])

    const free = await dashboardAction(freeApi, { action: 'confirm_payment', orderId: freeId })
    assert.equal(free.status, 200)
    assert.equal((await responseBody(free)).order.paymentStatus, 'pago')
    assert.equal(hookCalls, 1)

    const sold = await dashboardAction(freeApi, { action: 'confirm_payment', orderId: soldId })
    assert.equal(sold.status, 409)
    const soldBody = await responseBody(sold)
    assert.deepEqual(soldBody, { error: 'Bolsa não está mais disponível – devolva o pagamento ao cliente' })
    assert.equal(JSON.stringify(soldBody).includes('Pix'), false)
    assert.equal(hookCalls, 1)

    const down = await dashboardAction(downApi, { action: 'confirm_payment', orderId: downId })
    assert.equal(down.status, 503)
    for (const orderId of [soldId, downId]) {
      assert.deepEqual(await savedStatuses(pool, orderId), { payment_status: 'aguardando_link_cartao', order_status: 'Aguardando pagamento' })
    }
  } finally {
    await cleanup(pool, [freeId, soldId, downId], productIds)
  }
})

test('5K: seller cancels a card_link order; a paid card_link order cannot be cancelled', async (t) => {
  const pool = await localPool(t)
  if (!pool) return
  const productIds = [crypto.randomUUID(), crypto.randomUUID()]
  const [openId, paidId] = [crypto.randomUUID(), crypto.randomUUID()]
  try {
    await addProducts(pool, productIds)
    const api = createOrdersApi({ pool, workerSecret, getUser: adminUser })
    await createOrder(api, makeOrder({ id: openId, productIds: [productIds[0]], method: 'card_link' }))
    await createOrder(api, makeOrder({ id: paidId, productIds: [productIds[1]], method: 'card_link' }))

    const cancelled = await dashboardAction(api, { action: 'cancel', orderId: openId })
    assert.equal(cancelled.status, 200)
    assert.deepEqual((await responseBody(cancelled)).reservationAction, { type: 'release', productIds: [productIds[0]], orderId: openId })
    assert.deepEqual(await savedStatuses(pool, openId), { payment_status: 'cancelado', order_status: 'Cancelado' })
    assert.equal((await responseBody(await dashboardAction(api, { action: 'cancel', orderId: openId }))).idempotent, true)
    // A cancelled order cannot be confirmed.
    assert.equal((await dashboardAction(api, { action: 'confirm_payment', orderId: openId })).status, 409)

    assert.equal((await dashboardAction(api, { action: 'confirm_payment', orderId: paidId })).status, 200)
    const paidCancel = await dashboardAction(api, { action: 'cancel', orderId: paidId })
    assert.equal(paidCancel.status, 409)
    assert.deepEqual(await savedStatuses(pool, paidId), { payment_status: 'pago', order_status: 'Em preparação' })
  } finally {
    await cleanup(pool, [openId, paidId], productIds)
  }
})

test('5K: confirm_payment refuses an open Stripe card order; mark-sold confirms an open card_link order', async (t) => {
  const pool = await localPool(t)
  if (!pool) return
  const productIds = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()]
  const [linkId, cardId] = [crypto.randomUUID(), crypto.randomUUID()]
  try {
    await addProducts(pool, productIds)
    const api = createOrdersApi({ pool, workerSecret, getUser: adminUser })
    await createOrder(api, makeOrder({ id: linkId, productIds: [productIds[0], productIds[1]], method: 'card_link' }))
    await createOrder(api, makeOrder({ id: cardId, productIds: [productIds[2]], method: 'card' }))

    assert.equal((await dashboardAction(api, { action: 'confirm_payment', orderId: cardId })).status, 409)
    assert.deepEqual(await savedStatuses(pool, cardId), { payment_status: 'aguardando_cartao', order_status: 'Aguardando pagamento' })

    const sold = await api.markSold(request('/api/admin/products/mark-sold', 'POST', { productId: productIds[0] }))
    assert.equal(sold.status, 200)
    assert.deepEqual((await responseBody(sold)).reservationAction, {
      type: 'release', productIds: [productIds[0], productIds[1]], orderId: linkId,
    })
    assert.deepEqual(await savedStatuses(pool, linkId), { payment_status: 'pago', order_status: 'Em preparação' })
    const { rows } = await pool.query('SELECT status FROM products WHERE id = ANY($1::text[]) ORDER BY id', [[productIds[0], productIds[1]]])
    assert.deepEqual(rows.map((row) => row.status), ['sold', 'sold'])
  } finally {
    await cleanup(pool, [linkId, cardId], productIds)
  }
})
