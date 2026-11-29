import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import pg from 'pg'
import { createOrdersApi } from '../lib/orders-api.mjs'
import { canSetSoldWithGenericWrite } from '../lib/product-status.mjs'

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
    paymentStatus: method === 'pix' ? 'aguardando_pix' : 'aguardando_cartao',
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
