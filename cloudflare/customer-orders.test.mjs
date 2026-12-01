import assert from 'node:assert/strict'
import test from 'node:test'
import { handleCustomerOrderRequest } from './customer-orders.mjs'
import { handleStripeWebhook } from './stripe-webhook.mjs'
import { hashCustomerAccessToken } from './customer-access.mjs'

const orderId = '11111111-1111-4111-8111-111111111111'
const token = 'a'.repeat(43)
const secret = 'local-worker-secret'
const stripeKey = 'sk_test_mock'
const webhookSecret = 'whsec_local_mock'
const nowSeconds = Math.floor(Date.now() / 1000)

class OrderD1 {
  reservations = [{ product_id: 'bag-a', customer_id: 'browser-1', order_id: orderId, cancelled_order_id: null, expires_at_ms: 50 }]
  events = new Map()

  prepare(sql) {
    const db = this
    let values = []
    return {
      bind(...args) { values = args; return this },
      async first() {
        if (sql.includes('INSERT INTO stripe_webhook_events')) {
          const [eventId, type, leaseToken, leaseUntil, created, updated, reclaimNow] = values
          const existing = db.events.get(eventId)
          if (existing && (existing.status === 'processed' || existing.lease_until_ms > reclaimNow)) return null
          db.events.set(eventId, { status: 'processing', lease_token: leaseToken, lease_until_ms: leaseUntil })
          return { event_id: eventId, lease_token: leaseToken, event_type: type, created, updated }
        }
        return null
      },
      async run() {
        if (sql.includes('SET expires_at_ms = COALESCE')) {
          const [cancelledOrder, order, id] = values
          const row = db.reservations.find((item) => item.order_id === order && item.product_id === id)
          if (!row) return { meta: { changes: 0 } }
          row.order_id = null
          row.cancelled_order_id = cancelledOrder
          row.expires_at_ms = 12 * 60 * 60 * 1000
          return { meta: { changes: 1 } }
        }
        if (sql.includes('DELETE FROM bag_reservations')) {
          const [order, cancelledOrder, ...ids] = values
          const before = db.reservations.length
          db.reservations = db.reservations.filter((row) => !(
            (row.order_id === order || row.cancelled_order_id === cancelledOrder) && ids.includes(row.product_id)
          ))
          return { meta: { changes: before - db.reservations.length } }
        }
        if (sql.includes('SET status = \'processed\'')) {
          const [updated, eventId, tokenValue] = values
          const row = db.events.get(eventId)
          if (!row || row.lease_token !== tokenValue) return { meta: { changes: 0 } }
          row.status = 'processed'
          row.lease_until_ms = 0
          row.updated_at_ms = updated
          return { meta: { changes: 1 } }
        }
        if (sql.includes('DELETE FROM stripe_webhook_events')) {
          db.events.delete(values[0])
          return { meta: { changes: 1 } }
        }
        return { meta: { changes: 0 } }
      },
    }
  }
}

function makeOrder(overrides = {}) {
  return {
    id: orderId,
    orderNumber: 'PB-0001',
    paymentMethod: 'card',
    paymentStatus: 'aguardando_cartao',
    orderStatus: 'Aguardando pagamento',
    customerAccessTokenHash: overrides.customerAccessTokenHash,
    customerEmail: 'private@example.invalid',
    customerPhone: '5527999999999',
    shippingAddress: { street: 'Private street' },
    totalCents: 12345,
    bagsSubtotalCents: 11000,
    shippingAmountCents: 2345,
    pixDiscountCents: 0,
    items: [{ productId: 'bag-a', name: 'Bolsa teste', unitPriceCents: 11000 }],
    stripeSessionId: 'cs_test_local_mock',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    paymentExpiresAt: '2026-01-01T02:00:00.000Z',
    reservationExpiresAt: '2026-01-01T02:05:00.000Z',
    ...overrides,
  }
}

function internalOrderApi(state) {
  return async (input, options = {}) => {
    const url = new URL(String(input))
    if (url.pathname === '/api/internal/orders' && options.method === 'GET') {
      assert.equal(options.headers['X-Worker-Secret'], secret)
      return state.order ? Response.json({ order: { ...state.order } }) : Response.json({ error: 'missing' }, { status: 404 })
    }
    if (url.pathname === '/api/internal/orders' && options.method === 'PATCH') {
      assert.equal(options.headers['X-Worker-Secret'], secret)
      const body = JSON.parse(options.body)
      if (body.action === 'cancel' && state.order.paymentStatus === 'aguardando_cartao') {
        state.order.paymentStatus = 'cancelado'
        state.order.orderStatus = 'Cancelado'
      }
      if (body.action === 'mark_paid') {
        state.order.paymentStatus = 'pago'
        state.order.orderStatus = 'Em preparação'
      }
      if (body.action === 'expire') state.order.paymentStatus = 'expirado'
      return Response.json({ order: { ...state.order }, reservationAction: { type: 'keep' } })
    }
    if (url.hostname === 'api.stripe.com' && url.pathname.startsWith('/v1/checkout/sessions/') && !url.pathname.endsWith('/expire')) {
      return Response.json({ id: state.order.stripeSessionId, ...state.stripeSession })
    }
    if (url.hostname === 'api.stripe.com' && url.pathname.endsWith('/expire')) {
      state.expireCalls += 1
      state.stripeSession = { id: state.order.stripeSessionId, status: 'expired', payment_status: 'unpaid' }
      return Response.json(state.stripeSession)
    }
    throw new Error(`Unexpected mocked request ${url}`)
  }
}

function env(db) {
  return {
    DB: db,
    PAYMENTS_MODE: 'test',
    NETLIFY_ORDERS_BASE_URL: 'http://localhost:8888',
    LOCAL_DEV_ORIGIN: 'http://localhost:5173',
    MARK_SOLD_MODE: 'dry-run',
    WORKER_SHARED_SECRET: secret,
    STRIPE_SECRET_KEY: stripeKey,
    STRIPE_WEBHOOK_SECRET: webhookSecret,
  }
}

function orderRequest(action, auth = `Bearer ${token}`) {
  return new Request(`https://worker.example/api/orders/${orderId}/${action}`, {
    method: action === 'cancel' ? 'POST' : 'GET',
    headers: auth ? { Authorization: auth, Origin: 'http://localhost:5173' } : { Origin: 'http://localhost:5173' },
  })
}

async function signEvent(body) {
  const timestamp = nowSeconds
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(webhookSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const signatureBytes = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${timestamp}.${body}`))
  const signature = Array.from(new Uint8Array(signatureBytes), (value) => value.toString(16).padStart(2, '0')).join('')
  return `t=${timestamp},v1=${signature}`
}

test('customer status is token protected, private, and returns the same 404 for missing/wrong tokens', async () => {
  const db = new OrderD1()
  const order = makeOrder({ customerAccessTokenHash: await hashCustomerAccessToken(token) })
  const state = { order, stripeSession: { status: 'open', payment_status: 'unpaid' }, expireCalls: 0 }
  const fetchImpl = internalOrderApi(state)
  const good = await handleCustomerOrderRequest(orderRequest('status'), env(db), 'http://localhost:5173', new URL(`https://worker.example/api/orders/${orderId}/status`), { fetchImpl })
  const result = await good.json()
  assert.equal(good.status, 200)
  assert.equal(good.headers.get('Referrer-Policy'), 'no-referrer')
  assert.deepEqual(Object.keys(result.order).sort(), [
    'bagsSubtotalCents', 'createdAt', 'items', 'orderId', 'orderNumber', 'orderStatus', 'paymentExpiresAt',
    'paymentMethod', 'paymentStatus', 'pixDiscountCents', 'reservationExpiresAt', 'shippingAmountCents', 'totalCents', 'updatedAt',
  ].sort())
  assert.equal(JSON.stringify(result).includes('private@example.invalid'), false)
  assert.equal(JSON.stringify(result).includes('Private street'), false)
  const wrongRequest = orderRequest('status', `Bearer ${'b'.repeat(43)}`)
  const wrong = await handleCustomerOrderRequest(wrongRequest, env(db), 'http://localhost:5173', new URL(`https://worker.example/api/orders/${orderId}/status`), { fetchImpl })
  const missing = await handleCustomerOrderRequest(orderRequest('status', ''), env(db), 'http://localhost:5173', new URL(`https://worker.example/api/orders/${orderId}/status`), { fetchImpl })
  assert.equal(wrong.status, 404)
  assert.equal(missing.status, wrong.status)
  assert.deepEqual(await missing.json(), await wrong.json())
})

test('Pix status returns public Pix instructions for any device, without customer fields', async () => {
  const db = new OrderD1()
  const order = makeOrder({
    customerAccessTokenHash: await hashCustomerAccessToken(token),
    paymentMethod: 'pix',
    paymentStatus: 'aguardando_pix',
    stripeSessionId: null,
    bagsSubtotalCents: 11000,
    pixDiscountCents: 1100,
    shippingAmountCents: 2345,
    totalCents: 12245,
  })
  const state = { order, stripeSession: null, expireCalls: 0 }
  const orderApi = internalOrderApi(state)
  const fetchImpl = async (input, options = {}) => {
    const url = new URL(String(input))
    if (url.pathname === '/api/settings') {
      return Response.json({ pixKey: 'pix@example.invalid', pixRecipient: 'Francita', pixCity: 'Vitória', sellerWhatsapp: '+55 (27) 90000-0000' })
    }
    return orderApi(input, options)
  }
  const pixEnv = { ...env(db), NETLIFY_BASE_URL: 'http://localhost:8888' }
  const statusUrl = new URL(`https://worker.example/api/orders/${orderId}/status`)
  const result = await (await handleCustomerOrderRequest(orderRequest('status'), pixEnv, 'http://localhost:5173', statusUrl, { fetchImpl })).json()

  assert.equal(result.order.pix.amountCents, 12245)
  assert.match(result.order.pix.brCode, /5406122\.45/)
  assert.match(result.order.pix.brCode, /0506PB0001/)
  assert.equal(result.order.pix.sellerWhatsapp, '5527900000000')
  assert.match(decodeURIComponent(result.order.pix.whatsappUrl), /Pedido PB-0001\nBolsa\(s\): Bolsa teste\nTotal: R\$\s122,45\nSegue o comprovante\./)
  const text = JSON.stringify(result)
  for (const secretValue of ['private@example.invalid', '5527999999999', 'Private street', 'customerAccessTokenHash']) {
    assert.equal(text.includes(secretValue), false)
  }

  state.order.paymentStatus = 'pago'
  const paid = await (await handleCustomerOrderRequest(orderRequest('status'), pixEnv, 'http://localhost:5173', statusUrl, { fetchImpl })).json()
  assert.equal('pix' in paid.order, false)
})

test('card cancel expires once, is idempotent, and restores the normal reservation window', async () => {
  const db = new OrderD1()
  const order = makeOrder({ customerAccessTokenHash: await hashCustomerAccessToken(token) })
  const state = { order, stripeSession: { status: 'open', payment_status: 'unpaid' }, expireCalls: 0 }
  const fetchImpl = internalOrderApi(state)
  const url = new URL(`https://worker.example/api/orders/${orderId}/cancel`)
  const first = await handleCustomerOrderRequest(orderRequest('cancel'), env(db), 'http://localhost:5173', url, { fetchImpl })
  const second = await handleCustomerOrderRequest(orderRequest('cancel'), env(db), 'http://localhost:5173', url, { fetchImpl })
  assert.deepEqual(await first.json(), { paymentStatus: 'cancelado', canceled: true })
  assert.deepEqual(await second.json(), { paymentStatus: 'cancelado', canceled: true })
  assert.equal(state.expireCalls, 1)
  assert.equal(db.reservations[0].order_id, null)
  assert.equal(db.reservations[0].cancelled_order_id, orderId)
  assert.equal(db.reservations[0].expires_at_ms, 12 * 60 * 60 * 1000)
})

test('card cancel never cancels a complete paid session and reports webhook confirmation state', async () => {
  const db = new OrderD1()
  const order = makeOrder({ customerAccessTokenHash: await hashCustomerAccessToken(token) })
  const state = { order, stripeSession: { status: 'complete', payment_status: 'paid' }, expireCalls: 0 }
  const result = await handleCustomerOrderRequest(orderRequest('cancel'), env(db), undefined,
    new URL(`https://worker.example/api/orders/${orderId}/cancel`), { fetchImpl: internalOrderApi(state) })
  assert.deepEqual(await result.json(), { paymentStatus: 'confirmando_pagamento', paid: false })
  assert.equal(state.order.paymentStatus, 'aguardando_cartao')
  assert.equal(state.expireCalls, 0)
})

test('Stripe webhook paid after cancel wins and releases only the canceled order reservation', async () => {
  const db = new OrderD1()
  const order = makeOrder({ customerAccessTokenHash: await hashCustomerAccessToken(token) })
  const state = { order, stripeSession: { status: 'open', payment_status: 'unpaid' }, expireCalls: 0 }
  const fetchImpl = internalOrderApi(state)
  const canceled = await handleCustomerOrderRequest(orderRequest('cancel'), env(db), undefined,
    new URL(`https://worker.example/api/orders/${orderId}/cancel`), { fetchImpl })
  assert.equal((await canceled.json()).paymentStatus, 'cancelado')
  const eventBody = JSON.stringify({
    id: 'evt_after_cancel',
    type: 'checkout.session.completed',
    data: { object: {
      id: order.stripeSessionId,
      client_reference_id: order.id,
      metadata: { order_id: order.id },
      payment_status: 'paid',
      amount_total: order.totalCents,
      currency: 'brl',
    } },
  })
  const webhook = await handleStripeWebhook(new Request('https://worker.example/api/stripe/webhook', {
    method: 'POST',
    headers: { 'Stripe-Signature': await signEvent(eventBody) },
    body: eventBody,
  }), env(db), { fetchImpl, nowSeconds })
  assert.equal(webhook.status, 200)
  assert.equal(state.order.paymentStatus, 'pago')
  assert.equal(db.reservations.length, 0)
})

test('cancel arriving after the webhook reports paid without calling Stripe expire', async () => {
  const db = new OrderD1()
  const order = makeOrder({ paymentStatus: 'pago', orderStatus: 'Em preparação', customerAccessTokenHash: await hashCustomerAccessToken(token) })
  const state = { order, stripeSession: { status: 'complete', payment_status: 'paid' }, expireCalls: 0 }
  const result = await handleCustomerOrderRequest(orderRequest('cancel'), env(db), undefined,
    new URL(`https://worker.example/api/orders/${orderId}/cancel`), { fetchImpl: internalOrderApi(state) })
  assert.deepEqual(await result.json(), { paymentStatus: 'pago', paid: true })
  assert.equal(state.expireCalls, 0)
})

test('5K: card_link status has the WhatsApp help link only while waiting, and never Pix data', async () => {
  const db = new OrderD1()
  const order = makeOrder({
    customerAccessTokenHash: await hashCustomerAccessToken(token),
    paymentMethod: 'card_link',
    paymentStatus: 'aguardando_link_cartao',
    stripeSessionId: null,
    bagsSubtotalCents: 11000,
    pixDiscountCents: 0,
    shippingAmountCents: 2345,
    totalCents: 13345,
  })
  const state = { order, stripeSession: null, expireCalls: 0 }
  const orderApi = internalOrderApi(state)
  let storeSettings = { pixKey: '', pixRecipient: '', pixCity: '', sellerWhatsapp: '+55 (27) 90000-0000', cardLinkMinCents: 0 }
  const fetchImpl = async (input, options = {}) => {
    const url = new URL(String(input))
    if (url.hostname === 'api.stripe.com') throw new Error('Stripe must not be called')
    if (url.pathname === '/api/settings') return Response.json(storeSettings)
    return orderApi(input, options)
  }
  const statusUrl = new URL(`https://worker.example/api/orders/${orderId}/status`)
  const status = async () => (await handleCustomerOrderRequest(orderRequest('status'), env(db), 'http://localhost:5173', statusUrl, { fetchImpl })).json()

  const waiting = await status()
  assert.equal(waiting.order.paymentStatus, 'aguardando_link_cartao')
  assert.equal(waiting.order.pixDiscountCents, 0)
  assert.equal('pix' in waiting.order, false)
  assert.equal(decodeURIComponent(waiting.order.cardLink.whatsappUrl),
    'https://wa.me/5527900000000?text=Olá! Fiz o pedido PB-0001 (Bolsa teste) e escolhi cartão em até 3x sem juros. Total: R$\u00a0133,45. Pode me enviar o link de pagamento?')
  const text = JSON.stringify(waiting)
  for (const privateValue of ['private@example.invalid', '5527999999999', 'Private street', 'customerAccessTokenHash', 'BR.GOV.BCB.PIX']) {
    assert.equal(text.includes(privateValue), false)
  }

  // WhatsApp missing in the settings: the order still loads, without the help link.
  storeSettings = { ...storeSettings, sellerWhatsapp: '' }
  const noWhatsapp = await status()
  assert.equal(noWhatsapp.order.cardLink, null)
  assert.equal('pix' in noWhatsapp.order, false)

  for (const closed of ['pago', 'expirado', 'cancelado']) {
    state.order.paymentStatus = closed
    const result = await status()
    assert.equal('cardLink' in result.order, false)
    assert.equal('pix' in result.order, false)
  }
})
