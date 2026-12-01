import assert from 'node:assert/strict'
import test from 'node:test'
import worker from './worker.mjs'
import { cleanupExpiredReservations } from './reservations.mjs'
import {
  extendCardReservationForSession,
  handleInternalReservationRelease,
  handleLatePixCheck,
  runReservationLifecycle,
} from './lifecycle.mjs'

const now = 1_800_000_000_000
const secret = 'local-lifecycle-secret'

class LifecycleD1 {
  rows = []

  prepare(sql) {
    const db = this
    let values = []
    return {
      bind(...args) { values = args; this.values = args; return this },
      async all() {
        if (sql.includes('SELECT product_id, order_id, order_payment_method')) {
          return { results: db.rows.filter((row) => row.order_id && row.expires_at_ms <= values[0])
            .map(({ product_id, order_id, order_payment_method }) => ({ product_id, order_id, order_payment_method })) }
        }
        if (sql.includes('SELECT product_id FROM bag_reservations')) {
          return { results: db.rows.filter((row) => row.order_id === values[0] && values.slice(1).includes(row.product_id))
            .map(({ product_id }) => ({ product_id })) }
        }
        return { results: [] }
      },
      async run() {
        if (sql.includes('DELETE FROM bag_reservations') && sql.includes('order_id = ?')) {
          const [orderId, ...ids] = values
          const before = db.rows.length
          db.rows = db.rows.filter((row) => row.order_id !== orderId || !ids.includes(row.product_id))
          return { meta: { changes: before - db.rows.length } }
        }
        if (sql.includes('DELETE FROM bag_reservations') && sql.includes('order_id IS NULL')) {
          const before = db.rows.length
          db.rows = db.rows.filter((row) => row.order_id != null || row.expires_at_ms > values[0])
          return { meta: { changes: before - db.rows.length } }
        }
        if (sql.includes("order_payment_method = 'card'")) {
          let changes = 0
          for (const row of db.rows) {
            if (row.order_id === values[1] && row.order_payment_method === 'card') {
              row.expires_at_ms = Math.max(row.expires_at_ms, values[0])
              changes += 1
            }
          }
          return { meta: { changes } }
        }
        if (sql.includes('SET expires_at_ms = COALESCE(order_previous_expires_at_ms')) {
          let changes = 0
          for (const row of db.rows) {
            if (row.order_id === values[0] && values.slice(1).includes(row.product_id)) {
              row.expires_at_ms = row.order_previous_expires_at_ms ?? row.expires_at_ms
              row.order_id = null
              row.order_payment_method = null
              row.order_previous_expires_at_ms = null
              changes += 1
            }
          }
          return { meta: { changes } }
        }
        return { meta: { changes: 0 } }
      },
    }
  }

  async batch(statements) {
    const before = structuredClone(this.rows)
    try {
      for (const statement of statements) {
        const values = statement.values
        const existing = this.rows.find((row) => row.product_id === values[0])
        if (existing && existing.expires_at_ms > values[6] && existing.order_id !== values[7]) continue
        const row = existing ?? { product_id: values[0] }
        Object.assign(row, {
          customer_id: values[1],
          ip_hash: values[2],
          reserved_at_ms: values[3],
          expires_at_ms: values[4],
          checkout_grace_extended: 0,
          order_id: values[5],
          order_payment_method: 'pix',
          order_previous_expires_at_ms: null,
        })
        if (!existing) this.rows.push(row)
      }
    } catch (error) {
      this.rows = before
      throw error
    }
  }
}

function claimed(productId, orderId, paymentMethod, expiry) {
  return {
    product_id: productId,
    customer_id: 'customer-a',
    ip_hash: 'hashed-ip',
    reserved_at_ms: now - 1000,
    expires_at_ms: expiry,
    checkout_grace_extended: 0,
    order_id: orderId,
    order_payment_method: paymentMethod,
    order_previous_expires_at_ms: now + 12 * 60 * 60 * 1000,
  }
}

function env(db, overrides = {}) {
  return {
    DB: db,
    PAYMENTS_MODE: 'test',
    WORKER_SHARED_SECRET: secret,
    LOCAL_DEV_ORIGIN: 'http://localhost:5173',
    NETLIFY_ORDERS_BASE_URL: 'http://localhost:8888',
    NETLIFY_BASE_URL: 'https://poucas-i-boas.netlify.app',
    MARK_SOLD_MODE: 'dry-run',
    ...overrides,
  }
}

function internalOrderFetch(calls, { status = 200 } = {}) {
  return async (input, options = {}) => {
    calls.push({ url: String(input), options })
    return Response.json({ order: { id: JSON.parse(options.body).orderId } }, { status })
  }
}

test('Pix expiry through cron synchronizes order status then releases the claim; repeats are idempotent', async () => {
  const db = new LifecycleD1()
  db.rows = [claimed('bag-a', 'pix-order', 'pix', now - 1)]
  const calls = []
  const configuration = env(db)
  const first = await runReservationLifecycle(configuration, { now, fetchImpl: internalOrderFetch(calls) })
  const second = await runReservationLifecycle(configuration, { now, fetchImpl: internalOrderFetch(calls) })
  assert.deepEqual(first, { skipped: false, expiredPix: 1, reconciledCard: 0 })
  assert.deepEqual(second, { skipped: false, expiredPix: 0, reconciledCard: 0 })
  assert.equal(JSON.parse(calls[0].options.body).action, 'expire')
  assert.equal(db.rows.length, 0)
})

test('PAYMENTS_MODE off makes scheduled lifecycle a no-op', async () => {
  const db = new LifecycleD1()
  db.rows = [claimed('bag-a', 'pix-order', 'pix', now - 1)]
  let calls = 0
  const result = await runReservationLifecycle(env(db, { PAYMENTS_MODE: 'off' }), {
    now,
    fetchImpl: async () => { calls += 1; throw new Error('must not be called') },
  })
  assert.equal(result.skipped, true)
  assert.equal(calls, 0)
  assert.equal(db.rows.length, 1)
})

test('lazy expiry path synchronizes due Pix order and keeps normal unclaimed 12h cleanup', async () => {
  const db = new LifecycleD1()
  db.rows = [
    claimed('bag-pix', 'pix-order', 'pix', now - 1),
    { ...claimed('bag-normal', null, null, now - 1), order_id: null, order_payment_method: null },
    claimed('bag-future', 'future-pix', 'pix', now + 1000),
  ]
  const calls = []
  const result = await runReservationLifecycle(env(db), { now, fetchImpl: internalOrderFetch(calls) })
  await cleanupExpiredReservations(db, now)
  assert.equal(result.expiredPix, 1)
  assert.deepEqual(db.rows.map((row) => row.product_id), ['bag-future'])
  assert.equal(JSON.parse(calls[0].options.body).action, 'expire')
})

test('expired card claim is held when Stripe state is uncertain and released only after reconciliation', async () => {
  const db = new LifecycleD1()
  db.rows = [claimed('bag-card', 'card-order', 'card', now - 1)]
  const calls = []
  await runReservationLifecycle(env(db), {
    now,
    fetchImpl: internalOrderFetch(calls),
    reconcileCardOrder: async () => 'unknown',
  })
  assert.equal(db.rows.length, 1)
  assert.equal(calls.length, 0)
  const result = await runReservationLifecycle(env(db), {
    now,
    fetchImpl: internalOrderFetch(calls),
    reconcileCardOrder: async () => 'expired',
  })
  assert.equal(result.reconciledCard, 1)
  assert.equal(JSON.parse(calls[0].options.body).action, 'expire')
  assert.equal(db.rows.length, 0)
})

test('card session claim extends to expires_at plus five minute grace', async () => {
  const db = new LifecycleD1()
  db.rows = [claimed('bag-card', 'card-order', 'card', now + 1000)]
  const expiresAtSeconds = Math.floor((now + 60 * 60 * 1000) / 1000)
  const changed = await extendCardReservationForSession(db, { orderId: 'card-order', expiresAtSeconds })
  assert.equal(changed, 1)
  assert.equal(db.rows[0].expires_at_ms, expiresAtSeconds * 1000 + 5 * 60 * 1000)
})

test('internal release endpoint is secret-protected, order-scoped and idempotent', async () => {
  const db = new LifecycleD1()
  db.rows = [claimed('bag-a', 'order-a', 'pix', now + 1000), claimed('bag-b', 'order-b', 'pix', now + 1000)]
  const unauthorized = await handleInternalReservationRelease(new Request('http://worker/api/internal/reservations/release', {
    method: 'POST', body: JSON.stringify({ orderId: 'order-a', productIds: ['bag-a'] }),
  }), env(db))
  assert.equal(unauthorized.status, 401)
  const request = () => new Request('http://worker/api/internal/reservations/release', {
    method: 'POST',
    headers: { 'X-Worker-Secret': secret, 'Content-Type': 'application/json' },
    body: JSON.stringify({ orderId: 'order-a', productIds: ['bag-a'] }),
  })
  assert.equal((await handleInternalReservationRelease(request(), env(db))).status, 200)
  assert.equal((await handleInternalReservationRelease(request(), env(db))).status, 200)
  assert.deepEqual(db.rows.map((row) => row.product_id), ['bag-b'])
})

test('card cancel keep action detaches the order and restores the normal reservation expiry', async () => {
  const db = new LifecycleD1()
  db.rows = [claimed('bag-card', 'card-order', 'card', now + 3 * 60 * 60 * 1000)]
  const originalExpiry = db.rows[0].order_previous_expires_at_ms
  const request = new Request('http://worker/api/internal/reservations/release', {
    method: 'POST',
    headers: { 'X-Worker-Secret': secret, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'keep', orderId: 'card-order', productIds: ['bag-card'] }),
  })
  const response = await handleInternalReservationRelease(request, env(db))
  assert.equal(response.status, 200)
  assert.equal(db.rows[0].order_id, null)
  assert.equal(db.rows[0].order_payment_method, null)
  assert.equal(db.rows[0].expires_at_ms, originalExpiry)
})

test('late Pix availability atomically claims a free bag and blocks a competing reservation', async () => {
  const db = new LifecycleD1()
  const makeRequest = (orderId) => new Request('http://worker/api/internal/reservations/late-pix-check', {
    method: 'POST',
    headers: { 'X-Worker-Secret': secret, 'Content-Type': 'application/json' },
    body: JSON.stringify({ orderId, productIds: ['bag-a'] }),
  })
  const fetchImpl = async () => Response.json([{ id: 'bag-a', status: 'available' }])
  const first = await handleLatePixCheck(makeRequest('late-order'), env(db), { now, fetchImpl })
  const repeated = await handleLatePixCheck(makeRequest('late-order'), env(db), { now, fetchImpl })
  const competing = await handleLatePixCheck(makeRequest('other-order'), env(db), { now, fetchImpl })
  assert.deepEqual(await first.json(), { available: true })
  assert.deepEqual(await repeated.json(), { available: true })
  assert.deepEqual(await competing.json(), { available: false })
  assert.equal(db.rows[0].order_id, 'late-order')
})

test('scheduled handler invokes the same local lifecycle with the simulated cron timestamp', async () => {
  const db = new LifecycleD1()
  let scheduledTask
  await worker.scheduled({ scheduledTime: now }, env(db), {
    waitUntil(promise) { scheduledTask = promise },
  })
  assert.ok(scheduledTask)
  assert.deepEqual(await scheduledTask, { skipped: false, expiredPix: 0, reconciledCard: 0 })
  assert.equal(db.rows.length, 0)
})

test('5K: expired card_link hold (stored as pix in D1) sends expire, releases the bag and never asks Stripe', async () => {
  const db = new LifecycleD1()
  db.rows = [claimed('bag-link', 'card-link-order', 'pix', now - 1)]
  const calls = []
  const orderFetch = internalOrderFetch(calls)
  const fetchImpl = async (input, options) => {
    if (new URL(String(input)).hostname === 'api.stripe.com') throw new Error('Stripe must not be called')
    return orderFetch(input, options)
  }
  const result = await runReservationLifecycle(env(db, { STRIPE_SECRET_KEY: 'sk_test_mock' }), { now, fetchImpl })
  assert.deepEqual(result, { skipped: false, expiredPix: 1, reconciledCard: 0 })
  assert.equal(calls.length, 1)
  assert.equal(new URL(calls[0].url).pathname, '/api/internal/orders')
  assert.deepEqual(JSON.parse(calls[0].options.body), { action: 'expire', orderId: 'card-link-order' })
  assert.equal(db.rows.length, 0)
})
