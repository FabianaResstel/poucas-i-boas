import test from 'node:test'
import assert from 'node:assert/strict'
import { hashClientIp, reserveBag, RESERVATION_LIMIT_MESSAGE, RESERVED_BY_OTHER_MESSAGE, getReservationStatuses, releaseBag, extendCheckoutReservations } from './reservations.mjs'
import { handleReservationRequest } from './worker.mjs'

class MemoryD1 {
  rows = []

  prepare(sql) {
    const db = this
    let values = []
    return {
      bind(...bound) { values = bound; return this },
      async run() {
        if (sql.trimStart().startsWith('DELETE FROM bag_reservations WHERE expires_at_ms')) {
          const before = db.rows.length
          db.rows = db.rows.filter((row) => row.expires_at_ms > values[0] || row.order_id)
          return { meta: { changes: before - db.rows.length } }
        }
        if (sql.includes('WHERE product_id = ? AND customer_id = ?')) {
          const before = db.rows.length
          db.rows = db.rows.filter((row) => !(row.product_id === values[0] && row.customer_id === values[1] && !row.order_id))
          return { meta: { changes: before - db.rows.length } }
        }
        if (sql.trimStart().startsWith('DELETE FROM bag_reservations WHERE product_id = ?')) {
          const before = db.rows.length
          db.rows = db.rows.filter((row) => row.product_id !== values[0])
          return { meta: { changes: before - db.rows.length } }
        }
        return { meta: { changes: 0 } }
      },
      async first() {
        if (sql.includes('SELECT product_id, customer_id, ip_hash, reserved_at_ms')) {
          const row = db.rows.find((item) => item.product_id === values[0])
          return row ? { ...row } : null
        }
        if (sql.includes('SELECT COUNT(*) AS count')) {
          const rows = db.rows.filter((item) => item.expires_at_ms > values[1]
            && (sql.includes('customer_id = ?') ? item.customer_id === values[0] : item.ip_hash === values[0]))
          return { count: rows.length }
        }
        if (sql.trimStart().startsWith('UPDATE bag_reservations')) {
          const [minimumExpiry, productId, customerId, now] = values
          const row = db.rows.find((item) => item.product_id === productId && item.customer_id === customerId
            && item.expires_at_ms > now && item.checkout_grace_extended === 0)
          if (!row) return null
          row.expires_at_ms = Math.max(row.expires_at_ms, minimumExpiry)
          row.checkout_grace_extended = 1
          return { ...row }
        }
        if (sql.trimStart().startsWith('INSERT INTO bag_reservations')) {
          const [productId, customerId, ipHash, now, expiresAt, countCustomer, timeCustomer, maxCustomer, countIp, timeIp, maxIp, replaceBefore] = values
          const customerCount = db.rows.filter((row) => row.customer_id === countCustomer && row.expires_at_ms > timeCustomer).length
          const ipCount = db.rows.filter((row) => row.ip_hash === countIp && row.expires_at_ms > timeIp).length
          if (customerCount >= maxCustomer || ipCount >= maxIp) return null
          const current = db.rows.find((row) => row.product_id === productId)
          if (current && (current.expires_at_ms > replaceBefore || current.order_id)) return null
          const row = { product_id: productId, customer_id: customerId, ip_hash: ipHash, reserved_at_ms: now, expires_at_ms: expiresAt, checkout_grace_extended: 0 }
          db.rows = db.rows.filter((item) => item.product_id !== productId)
          db.rows.push(row)
          return { ...row }
        }
        return null
      },
      async all() {
        if (!sql.includes('SELECT product_id, customer_id, expires_at_ms')) return { results: [] }
        const productIds = values.slice(0, -1)
        const now = values.at(-1)
        return { results: db.rows.filter((row) => productIds.includes(row.product_id) && row.expires_at_ms > now).map((row) => ({
          product_id: row.product_id,
          customer_id: row.customer_id,
          expires_at_ms: row.expires_at_ms,
        })) }
      },
    }
  }
}

const limits = { reservationMinutes: 720, maxPerCustomer: 5, maxPerIp: 10 }

test('caps active reservations at five per browser ID', async () => {
  const db = new MemoryD1()
  for (let index = 0; index < 5; index += 1) {
    const result = await reserveBag(db, { ...limits, productId: `bag-${index}`, customerId: 'customer-a', ipHash: `ip-${index}`, now: 1000 })
    assert.equal(result.kind, 'reserved')
  }
  const result = await reserveBag(db, { ...limits, productId: 'bag-over-limit', customerId: 'customer-a', ipHash: 'ip-new', now: 1000 })
  assert.equal(result.kind, 'limit')
  assert.equal(RESERVATION_LIMIT_MESSAGE, 'Você atingiu o limite de bolsas reservadas. Finalize a compra ou remova uma bolsa do carrinho.')
})

test('caps active reservations at ten per hashed client IP across browser IDs', async () => {
  const db = new MemoryD1()
  for (let index = 0; index < 10; index += 1) {
    const result = await reserveBag(db, { ...limits, maxPerCustomer: 20, productId: `bag-${index}`, customerId: `customer-${index}`, ipHash: 'same-hash', now: 1000 })
    assert.equal(result.kind, 'reserved')
  }
  const result = await reserveBag(db, { ...limits, maxPerCustomer: 20, productId: 'bag-over-limit', customerId: 'customer-new', ipHash: 'same-hash', now: 1000 })
  assert.equal(result.kind, 'limit')
})

test('stores a SHA-256 IP hash instead of the raw address', async () => {
  const address = '203.0.113.25'
  const hash = await hashClientIp(address)
  assert.notEqual(hash, address)
  assert.match(hash, /^[0-9a-f]{64}$/)
})

test('only one of two browsers can reserve a bag and the loser gets HTTP 409 with the exact message', async () => {
  const db = new MemoryD1()
  const env = { DB: db, RESERVATION_MINUTES: '720', MAX_RESERVATIONS_PER_CUSTOMER: '5', MAX_RESERVATIONS_PER_IP: '10', NETLIFY_BASE_URL: 'https://store.example' }
  const customerA = '11111111-1111-4111-8111-111111111111'
  const customerB = '22222222-2222-4222-8222-222222222222'
  const makeRequest = (customerId) => new Request('https://worker.example/api/reservations', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Customer-ID': customerId, 'CF-Connecting-IP': customerId },
    body: JSON.stringify({ productId: 'bag-unique', quantity: 1 }),
  })
  const fetchProducts = async () => Response.json([{ id: 'bag-unique', status: 'available' }])
  const first = await handleReservationRequest(makeRequest(customerA), env, undefined, new URL('https://worker.example/api/reservations'), fetchProducts)
  const second = await handleReservationRequest(makeRequest(customerB), env, undefined, new URL('https://worker.example/api/reservations'), fetchProducts)
  assert.equal(first.status, 201)
  assert.equal(second.status, 409)
  assert.deepEqual(await second.json(), { error: RESERVED_BY_OTHER_MESSAGE })
})

test('reserving twice for the same browser does not extend the original expiry', async () => {
  const db = new MemoryD1()
  const first = await reserveBag(db, { ...limits, productId: 'bag-a', customerId: 'customer-a', ipHash: 'ip-a', now: 1000 })
  const second = await reserveBag(db, { ...limits, productId: 'bag-a', customerId: 'customer-a', ipHash: 'ip-a', now: 5000 })
  assert.equal(second.kind, 'reserved')
  assert.equal(second.existing, true)
  assert.equal(second.reservation.expiresAt, first.reservation.expiresAt)
})

test('an expired reservation can be reclaimed by another browser', async () => {
  const db = new MemoryD1()
  await reserveBag(db, { ...limits, productId: 'bag-a', customerId: 'customer-a', ipHash: 'ip-a', now: 1000 })
  const reclaimed = await reserveBag(db, { ...limits, productId: 'bag-a', customerId: 'customer-b', ipHash: 'ip-b', now: 1000 + 720 * 60 * 1000 })
  assert.equal(reclaimed.kind, 'reserved')
  assert.equal(reclaimed.reservation.customerId, 'customer-b')
})

test('expired payment claims stay blocked until the payment lifecycle releases them', async () => {
  const db = new MemoryD1()
  db.rows = [{
    product_id: 'bag-claimed', customer_id: 'customer-a', ip_hash: 'old-hash',
    reserved_at_ms: 1000, expires_at_ms: 1500, checkout_grace_extended: 0,
    order_id: 'pending-card', order_payment_method: 'card', order_previous_expires_at_ms: 5000,
  }]
  const result = await reserveBag(db, {
    ...limits,
    productId: 'bag-claimed', customerId: 'customer-b', ipHash: 'new-hash', now: 2000,
  })
  assert.equal(result.kind, 'conflict')
  assert.equal(db.rows[0].order_id, 'pending-card')
})

test('release deletes only the owner reservation and is idempotent', async () => {
  const db = new MemoryD1()
  await reserveBag(db, { ...limits, productId: 'bag-a', customerId: 'customer-a', ipHash: 'ip-a', now: 1000 })
  assert.equal(await releaseBag(db, 'bag-a', 'customer-b', 2000), false)
  assert.equal(db.rows.length, 1)
  assert.equal(await releaseBag(db, 'bag-a', 'customer-a', 2000), true)
  assert.equal(await releaseBag(db, 'bag-a', 'customer-a', 2000), false)
})

test('reservation status shows self/other ownership and expiry only to the owner', async () => {
  const db = new MemoryD1()
  db.rows.push(
    { product_id: 'mine', customer_id: 'customer-a', ip_hash: 'hash-a', reserved_at_ms: 1000, expires_at_ms: 5000 },
    { product_id: 'theirs', customer_id: 'customer-b', ip_hash: 'hash-b', reserved_at_ms: 1000, expires_at_ms: 6000 },
  )
  const result = await getReservationStatuses(db, ['mine', 'theirs'], 'customer-a', 2000)
  assert.deepEqual(result, [
    { productId: 'mine', owner: 'self', expiresAt: 5000 },
    { productId: 'theirs', owner: 'other' },
  ])
})

test('rejects a sold or unavailable bag before creating a reservation', async () => {
  const db = new MemoryD1()
  const response = await handleReservationRequest(new Request('https://worker.example/api/reservations', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Customer-ID': '11111111-1111-4111-8111-111111111111', 'CF-Connecting-IP': '192.0.2.1' },
    body: JSON.stringify({ productId: 'bag-sold', quantity: 1 }),
  }), {
    DB: db,
    NETLIFY_BASE_URL: 'https://store.example',
    RESERVATION_MINUTES: '720',
    MAX_RESERVATIONS_PER_CUSTOMER: '5',
    MAX_RESERVATIONS_PER_IP: '10',
  }, undefined, new URL('https://worker.example/api/reservations'), async () => Response.json([{ id: 'bag-sold', status: 'sold' }]))
  assert.equal(response.status, 409)
  assert.deepEqual(await response.json(), { error: 'Uma ou mais bolsas não estão disponíveis no momento.' })
  assert.equal(db.rows.length, 0)
})

test('checkout grace extends a reservation once, never shortens it, and keeps other browsers blocked', async () => {
  const db = new MemoryD1()
  const now = 1000
  const original = await reserveBag(db, { ...limits, reservationMinutes: 2, productId: 'bag-a', customerId: 'customer-a', ipHash: 'hash-a', now })
  const item = [{ productId: 'bag-a', quantity: 1 }]
  const extended = await extendCheckoutReservations(db, item, 'customer-a', now + 60 * 1000, 30)
  assert.equal(extended[0].expiresAt, now + 31 * 60 * 1000)
  const reentered = await extendCheckoutReservations(db, item, 'customer-a', now + 2 * 60 * 1000, 30)
  assert.equal(reentered[0].expiresAt, extended[0].expiresAt)
  assert.ok(extended[0].expiresAt >= original.reservation.expiresAt)
  const blocked = await reserveBag(db, { ...limits, productId: 'bag-a', customerId: 'customer-b', ipHash: 'hash-b', now: now + 2 * 60 * 1000 })
  assert.equal(blocked.kind, 'conflict')
})

test('checkout grace never shortens an expiry that already exceeds the grace window', async () => {
  const db = new MemoryD1()
  const now = 1000
  const original = await reserveBag(db, { ...limits, reservationMinutes: 90, productId: 'bag-a', customerId: 'customer-a', ipHash: 'hash-a', now })
  const extended = await extendCheckoutReservations(db, [{ productId: 'bag-a', quantity: 1 }], 'customer-a', now + 60 * 1000, 30)
  assert.equal(extended[0].expiresAt, original.reservation.expiresAt)
  assert.equal(db.rows[0].checkout_grace_extended, 1)
})

test('checkout endpoint applies the configured server-side grace period', async () => {
  const db = new MemoryD1()
  const customerId = '11111111-1111-4111-8111-111111111111'
  await reserveBag(db, { ...limits, reservationMinutes: 2, productId: 'bag-a', customerId, ipHash: 'hash-a', now: Date.now() })
  const response = await handleReservationRequest(new Request('https://worker.example/api/reservations/checkout', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Customer-ID': customerId },
    body: JSON.stringify({ items: [{ productId: 'bag-a', quantity: 1 }] }),
  }), { DB: db, NETLIFY_BASE_URL: 'https://store.example', CHECKOUT_GRACE_MINUTES: '3' }, undefined,
  new URL('https://worker.example/api/reservations/checkout'), async () => Response.json([{ id: 'bag-a', status: 'available' }]))
  const result = await response.json()
  assert.equal(response.status, 200)
  assert.equal(result.reservations[0].expiresAt >= result.serverNow + 3 * 60 * 1000, true)
})
