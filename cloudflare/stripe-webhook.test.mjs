import assert from 'node:assert/strict'
import test from 'node:test'
import { handleStripeWebhook, reconcileCardOrderWithStripe } from './stripe-webhook.mjs'

const orderId = '11111111-1111-4111-8111-111111111111'
const eventSecret = 'whsec_local_mock'
const stripeKey = 'sk_test_local_mock'
const nowSeconds = 1_800_000_000

class MemoryWebhookD1 {
  events = new Map()
  reservations = [{ order_id: orderId, product_id: 'bag-webhook' }]

  prepare(sql) {
    const db = this
    let values = []
    return {
      bind(...args) { values = args; return this },
      async first() {
        if (sql.includes('INSERT INTO stripe_webhook_events')) {
          const [eventId, eventType, token, leaseUntil, now, createdAt, currentNow] = values
          const existing = db.events.get(eventId)
          if (existing && (existing.status === 'processed' || existing.lease_until_ms > currentNow)) return null
          db.events.set(eventId, {
            event_id: eventId,
            event_type: eventType,
            status: 'processing',
            lease_token: token,
            lease_until_ms: leaseUntil,
            created_at_ms: createdAt,
            updated_at_ms: now,
          })
          return { event_id: eventId, lease_token: token }
        }
        return null
      },
      async run() {
        if (sql.includes("SET status = 'processed'")) {
          const [now, eventId, token] = values
          const row = db.events.get(eventId)
          if (!row || row.lease_token !== token || row.status !== 'processing') return { meta: { changes: 0 } }
          row.status = 'processed'
          row.lease_until_ms = 0
          row.updated_at_ms = now
          return { meta: { changes: 1 } }
        }
        if (sql.includes("DELETE FROM stripe_webhook_events")) {
          const [eventId, token] = values
          const row = db.events.get(eventId)
          if (row?.lease_token === token && row.status === 'processing') db.events.delete(eventId)
          return { meta: { changes: 1 } }
        }
        if (sql.includes('DELETE FROM bag_reservations') && sql.includes('order_id = ?')) {
          const [id, ...productIds] = values
          const before = db.reservations.length
          db.reservations = db.reservations.filter((row) => row.order_id !== id || !productIds.includes(row.product_id))
          return { meta: { changes: before - db.reservations.length } }
        }
        return { meta: { changes: 0 } }
      },
    }
  }
}

function env(db, overrides = {}) {
  return {
    DB: db,
    PAYMENTS_MODE: 'test',
    STRIPE_SECRET_KEY: stripeKey,
    STRIPE_WEBHOOK_SECRET: eventSecret,
    WORKER_SHARED_SECRET: 'worker-local-mock',
    LOCAL_DEV_ORIGIN: 'http://localhost:5173',
    NETLIFY_ORDERS_BASE_URL: 'http://localhost:8888',
    ...overrides,
  }
}

function event(type, session = {}) {
  return {
    id: 'evt_local_mock_1',
    type,
    data: {
      object: {
        id: 'cs_test_mock',
        client_reference_id: orderId,
        metadata: { order_id: orderId },
        amount_total: 2599,
        currency: 'brl',
        payment_status: type === 'checkout.session.completed' ? 'paid' : 'unpaid',
        status: type === 'checkout.session.expired' ? 'expired' : 'complete',
        ...session,
      },
    },
  }
}

async function signatureFor(rawBody, timestamp, secret = eventSecret) {
  const encoder = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(`${timestamp}.${rawBody}`))
  const hex = Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, '0')).join('')
  return `t=${timestamp},v1=${hex}`
}

function mockedFetch({ order = {}, session = {}, onInternal, onStripe } = {}) {
  return async (input, options = {}) => {
    const url = new URL(String(input))
    if (url.hostname === 'localhost' && url.pathname === '/api/internal/orders') {
      const body = options.body ? JSON.parse(options.body) : null
      onInternal?.(url, options, body)
      if (options.method === 'GET') {
        return Response.json({ order: {
          id: orderId,
          orderNumber: 'PB-0001',
          paymentMethod: 'card',
          paymentStatus: 'aguardando_cartao',
          totalCents: 2599,
          items: [{ productId: 'bag-webhook', name: 'Stored bag', unitPriceCents: 2000 }],
          stripeSessionId: 'cs_test_mock',
          ...order,
        } })
      }
      return Response.json({ order: { id: orderId, paymentStatus: body.action === 'mark_paid' ? 'pago' : 'expirado' } })
    }
    if (url.hostname === 'api.stripe.com') {
      onStripe?.(url, options)
      return Response.json({
        id: 'cs_test_mock',
        status: session.status ?? 'open',
        payment_status: session.payment_status ?? 'unpaid',
        amount_total: session.amount_total ?? 2599,
        currency: session.currency ?? 'brl',
        client_reference_id: orderId,
        metadata: { order_id: orderId },
      })
    }
    throw new Error(`Unexpected mocked request: ${url.hostname}${url.pathname}`)
  }
}

async function webhookRequest(payload, {
  timestamp = nowSeconds,
  signature,
} = {}) {
  const rawBody = JSON.stringify(payload)
  return new Request('https://worker.example/api/stripe/webhook', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Stripe-Signature': signature ?? await signatureFor(rawBody, timestamp),
    },
    body: rawBody,
  })
}

test('valid completed event verifies Web Crypto signature, checks BRL amount, marks paid, releases, and deduplicates', async () => {
  const db = new MemoryWebhookD1()
  const calls = []
  const fetchImpl = mockedFetch({ onInternal: (_url, options, body) => calls.push({ method: options.method, body }) })
  const request = await webhookRequest(event('checkout.session.completed'))
  const first = await handleStripeWebhook(request, env(db), { fetchImpl, nowSeconds })
  const second = await handleStripeWebhook(await webhookRequest(event('checkout.session.completed')), env(db), { fetchImpl, nowSeconds })
  assert.equal(first.status, 200)
  assert.deepEqual(await first.json(), { received: true })
  assert.equal(second.status, 200)
  assert.deepEqual(await second.json(), { received: true, duplicate: true })
  assert.deepEqual(calls.map(({ body }) => body?.action).filter(Boolean), ['mark_paid'])
  assert.equal(db.reservations.length, 0)
  assert.equal(db.events.get('evt_local_mock_1').status, 'processed')
})

test('completed event amount/currency mismatch never marks the order paid and is retryable', async () => {
  const db = new MemoryWebhookD1()
  let markPaidCalls = 0
  const fetchImpl = mockedFetch({ onInternal: (_url, options, body) => { if (body?.action === 'mark_paid') markPaidCalls += 1 } })
  const request = await webhookRequest(event('checkout.session.completed', { amount_total: 2598 }))
  const response = await handleStripeWebhook(request, env(db), { fetchImpl, nowSeconds })
  assert.equal(response.status, 400)
  assert.equal(markPaidCalls, 0)
  assert.equal(db.events.has('evt_local_mock_1'), false)
  assert.equal(db.reservations.length, 1)
})

test('expired event updates the pending order and releases only its reservation', async () => {
  const db = new MemoryWebhookD1()
  let action
  const fetchImpl = mockedFetch({ onInternal: (_url, options, body) => { if (body) action = body.action } })
  const response = await handleStripeWebhook(await webhookRequest(event('checkout.session.expired')), env(db), { fetchImpl, nowSeconds })
  assert.equal(response.status, 200)
  assert.equal(action, 'expire')
  assert.equal(db.reservations.length, 0)
})

test('invalid and stale signatures are rejected before any event or internal request', async () => {
  for (const timestamp of [nowSeconds - 301, nowSeconds]) {
    const db = new MemoryWebhookD1()
    let fetchCount = 0
    const request = await webhookRequest(event('checkout.session.completed'), {
      timestamp,
      ...(timestamp === nowSeconds ? { signature: 't=1800000000,v1=00' } : {}),
    })
    const response = await handleStripeWebhook(request, env(db), {
      fetchImpl: async () => { fetchCount += 1; throw new Error('network must not be called') },
      nowSeconds,
    })
    assert.equal(response.status, 400)
    assert.equal(fetchCount, 0)
    assert.equal(db.events.size, 0)
  }
})

test('PAYMENTS_MODE=off disables webhook processing, and test mode rejects live Stripe keys', async () => {
  const db = new MemoryWebhookD1()
  let fetchCount = 0
  const fetchImpl = async () => { fetchCount += 1; throw new Error('network must not be called') }
  const off = await handleStripeWebhook(new Request('https://worker/api/stripe/webhook', { method: 'POST', body: 'ignored' }),
    env(db, { PAYMENTS_MODE: 'off' }), { fetchImpl, nowSeconds })
  assert.equal(off.status, 200)
  assert.deepEqual(await off.json(), { received: false, disabled: true })
  const invalidKey = await handleStripeWebhook(await webhookRequest(event('checkout.session.completed')),
    env(db, { STRIPE_SECRET_KEY: 'sk_live_mock' }), { fetchImpl, nowSeconds })
  assert.equal(invalidKey.status, 503)
  assert.equal(fetchCount, 0)
  assert.equal(db.events.size, 0)
})

test('Stripe reconciliation returns unknown for open sessions and resolves expired/paid sessions', async () => {
  const envConfig = env(new MemoryWebhookD1())
  const order = { stripeSessionId: 'cs_test_mock', paymentStatus: 'aguardando_cartao' }
  let stripeState = { status: 'open', payment_status: 'unpaid' }
  const fetchImpl = mockedFetch({ order, session: stripeState })
  assert.equal(await reconcileCardOrderWithStripe({ orderId, env: envConfig, fetchImpl }), 'unknown')
  stripeState = { status: 'expired', payment_status: 'unpaid' }
  assert.equal(await reconcileCardOrderWithStripe({ orderId, env: envConfig, fetchImpl: mockedFetch({ order, session: stripeState }) }), 'expired')
  stripeState = { status: 'complete', payment_status: 'paid' }
  assert.equal(await reconcileCardOrderWithStripe({ orderId, env: envConfig, fetchImpl: mockedFetch({ order, session: stripeState }) }), 'paid')
})
