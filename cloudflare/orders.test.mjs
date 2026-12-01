import assert from 'node:assert/strict'
import test from 'node:test'
import worker from './worker.mjs'
import { STRIPE_CARD_ENABLED, getPaymentsMode, getPixSettings, handleCreateOrder, sendInternalWrite } from './orders.mjs'

const customerId = '11111111-1111-4111-8111-111111111111'
const customerInfo = {
  customerName: 'Local Buyer',
  customerEmail: 'buyer@example.invalid',
  customerPhone: '5527999999999',
  shippingAddress: {
    street: 'Rua Local',
    number: '20',
    neighborhood: 'Centro',
    city: 'Vitoria',
    state: 'ES',
    postalCode: '29090-030',
  },
}
const products = [
  { id: 'bag-a', name: 'Bolsa A', price: '100.05', weightGrams: 500, image: '/bag-a.jpg', status: 'available' },
  { id: 'bag-b', name: 'Bolsa B', price: '200.10', weightGrams: 700, image: '/bag-b.jpg', status: 'available' },
]
const settings = {
  pixKey: 'francitacollistet@hotmail.com',
  pixRecipient: 'Francita Collistet',
  pixCity: 'Vitoria',
  sellerWhatsapp: '5527999999999',
  originCep: '29090-030',
  boxLength: '30',
  boxWidth: '28',
  boxHeight: '5',
  boxWeight: '35',
  bagsPerBox: '2',
  freePacItems: '3',
  cardLinkMinCents: 0,
}
const now = 1_800_000_000_000

class MemoryOrderD1 {
  rows = []

  prepare(sql) {
    const db = this
    let values = []
    return {
      bind(...bound) { values = bound; return this },
      async first() {
        if (sql.includes('SELECT product_id, customer_id, ip_hash, reserved_at_ms')) {
          const row = db.rows.find((item) => item.product_id === values[0])
          return row ? { ...row } : null
        }
        return null
      },
      async all() {
        if (sql.trimStart().startsWith('SELECT product_id, order_id')) {
          const ids = values
          return { results: db.rows.filter((row) => ids.includes(row.product_id)).map(({ product_id, order_id }) => ({ product_id, order_id: order_id ?? null })) }
        }
        if (sql.trimStart().startsWith('UPDATE bag_reservations') && sql.includes('order_previous_expires_at_ms')) {
          const itemCount = (values.length - 10) / 2
          const ids = values.slice(3, 3 + itemCount)
          const customer = values[3 + itemCount]
          const currentTime = values[4 + itemCount]
          const eligible = db.rows.filter((row) => ids.includes(row.product_id)
            && row.customer_id === customer && row.expires_at_ms > currentTime
            && (!row.order_id || row.order_id === values[0]))
          if (eligible.length !== itemCount || values.at(-1) !== itemCount) return { results: [] }
          for (const row of eligible) {
            if (!row.order_id) {
              row.order_previous_expires_at_ms = row.expires_at_ms
              row.expires_at_ms = values[2]
            }
            row.order_id = values[0]
            row.order_payment_method = values[1]
          }
          return { results: eligible.map(({ product_id }) => ({ product_id })) }
        }
        return { results: [] }
      },
      async run() {
        if (sql.trimStart().startsWith('DELETE FROM bag_reservations WHERE expires_at_ms')) {
          const before = db.rows.length
          db.rows = db.rows.filter((row) => row.expires_at_ms > values[0])
          return { meta: { changes: before - db.rows.length } }
        }
        if (sql.trimStart().startsWith('DELETE FROM bag_reservations WHERE product_id = ?')) {
          const before = db.rows.length
          db.rows = db.rows.filter((row) => row.product_id !== values[0])
          return { meta: { changes: before - db.rows.length } }
        }
        if (sql.includes('SET expires_at_ms = order_previous_expires_at_ms')) {
          let changes = 0
          for (const row of db.rows) {
            if (row.order_id === values[0] && row.customer_id === values[1] && row.order_previous_expires_at_ms != null) {
              row.expires_at_ms = row.order_previous_expires_at_ms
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
}

function reservation(productId, owner = customerId, expiry = now + 60_000) {
  return {
    product_id: productId,
    customer_id: owner,
    ip_hash: 'hashed-local-ip',
    reserved_at_ms: now - 1000,
    expires_at_ms: expiry,
    checkout_grace_extended: 0,
    order_id: null,
    order_payment_method: null,
    order_previous_expires_at_ms: null,
  }
}

function makeEnv({ mode = 'test', db = new MemoryOrderD1(), orderUrl = 'http://localhost:8888', stripeKey = 'sk_test_mock' } = {}) {
  return {
    DB: db,
    PAYMENTS_MODE: mode,
    NETLIFY_BASE_URL: 'https://poucas-i-boas.netlify.app',
    NETLIFY_ORDERS_BASE_URL: orderUrl,
    WORKER_SHARED_SECRET: 'local-test-only-secret',
    STRIPE_SECRET_KEY: stripeKey,
    FRENET_TOKEN: 'frenet-local-token',
    LOCAL_DEV_ORIGIN: 'http://localhost:5173',
    MARK_SOLD_MODE: 'dry-run',
  }
}

function orderRequest({
  method = 'pix',
  items = [{ productId: 'bag-a', quantity: 1 }, { productId: 'bag-b', quantity: 1 }],
  bodyOverrides = {},
} = {}) {
  return new Request('https://worker.example/api/orders', {
    method: 'POST',
    headers: {
      Origin: 'http://localhost:5173',
      'Content-Type': 'application/json',
      'X-Customer-ID': customerId,
    },
    body: JSON.stringify({
      ...customerInfo,
      cep: '29090030',
      items,
      paymentMethod: method,
      shippingOption: 'PAC',
      ...bodyOverrides,
    }),
  })
}

function makeFetch({
  catalog = products,
  onInternalWrite,
  onInternalRead,
  onInternalUpdate,
  onFrenetRequest,
  onStripeRequest,
  storedOrderOverride,
  shippingPrice = '23.40',
  storeSettings = settings,
} = {}) {
  let storedOrder
  return async (input, options = {}) => {
    const url = new URL(String(input))
    if (url.pathname === '/api/products') return Response.json(catalog)
    if (url.pathname === '/api/settings') return Response.json(storeSettings)
    if (url.hostname === 'api.frenet.com.br') {
      const quoteRequest = JSON.parse(options.body)
      onFrenetRequest?.(quoteRequest)
      return Response.json({ ShippingSevicesArray: [
        { Carrier: 'Correios', ServiceDescription: 'PAC', ShippingPrice: shippingPrice, DeliveryTime: '5', Error: false },
        { Carrier: 'Correios', ServiceDescription: 'Sedex', ShippingPrice: '31.25', DeliveryTime: '3', Error: false },
      ] })
    }
    if (url.hostname === 'localhost' && url.port === '8888' && url.pathname === '/api/internal/orders') {
      if (options.method === 'POST') {
        const payload = JSON.parse(options.body)
        storedOrder = payload.order
        onInternalWrite?.(payload, options)
        return Response.json({ order: { id: storedOrder.id, orderNumber: 'PB-0001' } }, { status: 201 })
      }
      if (options.method === 'GET') {
        const savedOrder = {
          ...storedOrder,
          id: storedOrder.id,
          orderNumber: 'PB-0001',
          customerEmail: storedOrder.customerEmail,
          totalCents: storedOrder.totalCents,
          paymentMethod: storedOrder.paymentMethod,
          paymentStatus: storedOrder.paymentStatus,
          stripeSessionId: null,
          ...storedOrderOverride,
        }
        onInternalRead?.(url, savedOrder, options)
        return Response.json({ order: savedOrder })
      }
      if (options.method === 'PATCH') {
        const payload = JSON.parse(options.body)
        onInternalUpdate?.(payload, options)
        return Response.json({ order: { id: payload.orderId ?? storedOrder?.id, paymentStatus: payload.action === 'mark_paid' ? 'pago' : storedOrder?.paymentStatus } })
      }
    }
    if (url.hostname === 'api.stripe.com' && url.pathname === '/v1/checkout/sessions' && options.method === 'POST') {
      const form = new URLSearchParams(options.body)
      onStripeRequest?.(form, options)
      return Response.json({
        id: 'cs_test_mock',
        url: 'https://checkout.stripe.com/c/pay/cs_test_mock',
        expires_at: Number(form.get('expires_at')),
      })
    }
    if (url.hostname === 'api.stripe.com' && url.pathname.endsWith('/expire')) {
      onStripeRequest?.(new URLSearchParams(options.body ?? ''), options)
      return Response.json({ id: 'cs_test_mock', status: 'expired' })
    }
    throw new Error('Unexpected upstream request')
  }
}

test('PAYMENTS_MODE defaults closed and the public mode endpoint reports it', async () => {
  assert.equal(getPaymentsMode({}), 'off')
  assert.equal(getPaymentsMode({ PAYMENTS_MODE: 'invalid' }), 'off')
  const response = await worker.fetch(new Request('https://worker.example/api/payments/mode', {
    headers: { Origin: 'http://localhost:5173' },
  }), { LOCAL_DEV_ORIGIN: 'http://localhost:5173' })
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { mode: 'off' })
})

test('Pix order prices trusted bags in centavos, recomputes Frenet shipping and discounts bags only', async () => {
  const db = new MemoryOrderD1()
  db.rows = [reservation('bag-a'), reservation('bag-b')]
  let sentOrder
  let frenetInvoice
  const response = await handleCreateOrder(orderRequest({
    bodyOverrides: {
      orderId: '33333333-3333-4333-8333-333333333333',
      shippingAmountCents: 1,
      bagsSubtotalCents: 1,
      totalCents: 1,
      items: [
        { productId: 'bag-a', quantity: 1, price: '0.01' },
        { productId: 'bag-b', quantity: 1, price: '0.01' },
      ],
    },
  }), makeEnv({ db }), undefined, new URL('https://worker.example/api/orders'), {
    now,
    fetchImpl: makeFetch({
      onFrenetRequest: (request) => { frenetInvoice = request.ShipmentInvoiceValue },
      onInternalWrite: (request, options) => {
        sentOrder = request.order
        assert.equal(options.headers['X-Worker-Secret'], 'local-test-only-secret')
      },
    }),
  })
  const result = await response.json()
  assert.equal(response.status, 201)
  assert.equal(frenetInvoice, 300.15)
  assert.equal(sentOrder.bagsSubtotalCents, 30015)
  assert.equal(sentOrder.pixDiscountCents, 3002)
  assert.equal(sentOrder.shippingAmountCents, 2340)
  assert.equal(sentOrder.totalCents, 29353)
  assert.deepEqual(sentOrder.items.map((item) => item.unitPriceCents), [10005, 20010])
  assert.equal(result.totalCents, 29353)
  assert.match(sentOrder.customerAccessTokenHash, /^[0-9a-f]{64}$/)
  assert.equal(JSON.stringify(result).includes(sentOrder.customerAccessTokenHash), false)
  assert.equal(result.pix.key, settings.pixKey)
  assert.equal(result.pix.city, settings.pixCity)
  assert.equal(result.items.length, 2)
  assert.match(result.customerAccessToken, /^[A-Za-z0-9_-]{43}$/)
  assert.equal(result.paymentStatus, 'aguardando_pix')
  assert.equal(new Date(result.paymentExpiresAt).getTime(), now + 2 * 60 * 60 * 1000)
  assert.equal(new Date(result.reservationExpiresAt).getTime(), now + 24 * 60 * 60 * 1000)
  assert.equal(db.rows.every((row) => row.order_id === sentOrder.id), true)
  assert.equal(db.rows.every((row) => row.expires_at_ms === now + 24 * 60 * 60 * 1000), true)
})

test('5K-4b: address state must match the frete CEP (SP CEP + "ES" refused before any claim or write)', async () => {
  for (const method of ['pix', 'card_link']) {
    const db = new MemoryOrderD1()
    db.rows = [reservation('bag-a'), reservation('bag-b')]
    let writeCount = 0
    const response = await handleCreateOrder(orderRequest({
      method,
      bodyOverrides: {
        cep: '01310100',
        shippingAddress: { ...customerInfo.shippingAddress, city: 'Cidade Inventada', state: 'ES', postalCode: '01310100' },
      },
    }), makeEnv({ db }), undefined, new URL('https://worker.example/api/orders'), {
      now,
      fetchImpl: makeFetch({ onInternalWrite: () => { writeCount += 1 } }),
    })
    assert.equal(response.status, 400, method)
    assert.equal((await response.json()).error, 'O estado do endereço não confere com o CEP.')
    assert.equal(writeCount, 0)
    assert.equal(db.rows.every((row) => row.order_id === null), true)
  }
})

test('5K-4b: a correct order still works (SP CEP + "sp"), saved state and CEP come from the frete CEP', async () => {
  const db = new MemoryOrderD1()
  db.rows = [reservation('bag-a'), reservation('bag-b')]
  let sentOrder
  const response = await handleCreateOrder(orderRequest({
    bodyOverrides: {
      cep: '01310-100',
      shippingAddress: { ...customerInfo.shippingAddress, city: 'São Paulo', state: 'sp', postalCode: '99999999' },
    },
  }), makeEnv({ db }), undefined, new URL('https://worker.example/api/orders'), {
    now,
    fetchImpl: makeFetch({ onInternalWrite: (payload) => { sentOrder = payload.order } }),
  })
  assert.equal(response.status, 201)
  assert.equal(sentOrder.shippingAddress.state, 'SP')
  assert.equal(sentOrder.shippingAddress.postalCode, '01310100')
  assert.equal(sentOrder.shippingAddress.city, 'São Paulo')
})

test('order creation is rejected if the customer does not own every reservation', async () => {
  let writeCount = 0
  const response = await handleCreateOrder(orderRequest(), makeEnv(), undefined,
    new URL('https://worker.example/api/orders'), {
      now,
      fetchImpl: makeFetch({ onInternalWrite: () => { writeCount += 1 } }),
    })
  assert.equal(response.status, 409)
  assert.match((await response.json()).error, /reservadas/)
  assert.equal(writeCount, 0)
})

test('order creation rejects sold bags before writing an order', async () => {
  const db = new MemoryOrderD1()
  db.rows = [reservation('bag-a'), reservation('bag-b')]
  let writeCount = 0
  const catalog = products.map((product) => product.id === 'bag-b' ? { ...product, status: 'sold' } : product)
  const response = await handleCreateOrder(orderRequest(), makeEnv({ db }), undefined,
    new URL('https://worker.example/api/orders'), {
      now,
      fetchImpl: makeFetch({ catalog, onInternalWrite: () => { writeCount += 1 } }),
    })
  assert.equal(response.status, 409)
  assert.match((await response.json()).error, /disponíveis/)
  assert.equal(writeCount, 0)
  assert.equal(db.rows.some((row) => row.product_id === 'bag-b'), false)
})

test('PAYMENTS_MODE off fails closed before validation, claim or write', async () => {
  let fetchCount = 0
  const db = new MemoryOrderD1()
  db.rows = [reservation('bag-a'), reservation('bag-b')]
  const response = await handleCreateOrder(orderRequest(), makeEnv({ mode: 'off', db }), undefined,
    new URL('https://worker.example/api/orders'), {
      fetchImpl: async () => { fetchCount += 1; throw new Error('network should not be called') },
    })
  assert.equal(response.status, 503)
  assert.equal(fetchCount, 0)
  assert.equal(db.rows.every((row) => row.order_id === null), true)
})

test('D1 claims roll back to the original expiry if the internal order API fails', async () => {
  const db = new MemoryOrderD1()
  db.rows = [reservation('bag-a'), reservation('bag-b')]
  const originalExpiries = db.rows.map((row) => row.expires_at_ms)
  const fetchImpl = makeFetch()
  const failingFetch = async (input, options = {}) => {
    if (new URL(String(input)).pathname === '/api/internal/orders') return Response.json({ error: 'private internal failure' }, { status: 500 })
    return fetchImpl(input, options)
  }
  const response = await handleCreateOrder(orderRequest(), makeEnv({ db }), undefined,
    new URL('https://worker.example/api/orders'), { now, fetchImpl: failingFetch })
  assert.equal(response.status, 503)
  assert.deepEqual(db.rows.map((row) => row.expires_at_ms), originalExpiries)
  assert.equal(db.rows.every((row) => row.order_id === null && row.order_previous_expires_at_ms === null), true)
})

test('local Worker write guard rejects live Netlify URLs before sending any write', async () => {
  let fetchCount = 0
  const env = makeEnv({ orderUrl: 'https://poucas-i-boas.netlify.app' })
  await assert.rejects(sendInternalWrite(env, { action: 'create', order: {} }, {
    fetchImpl: async () => { fetchCount += 1; return Response.json({}) },
  }), /Destino de gravação/)
  assert.equal(fetchCount, 0)
})

test('MARK_SOLD_MODE dry-run never sends a write to a live endpoint', async () => {
  let fetchCount = 0
  const response = await sendInternalWrite(makeEnv({ orderUrl: 'https://poucas-i-boas.netlify.app' }), {
    action: 'mark_sold',
    productId: 'bag-a',
  }, {
    writeType: 'mark-sold',
    fetchImpl: async () => { fetchCount += 1; return Response.json({}) },
  })
  assert.equal(response.dryRun, true)
  assert.equal(fetchCount, 0)
})

test('card checkout uses stored centavo amounts and saves a 2-hour card-only session', async () => {
  const db = new MemoryOrderD1()
  db.rows = [reservation('bag-a'), reservation('bag-b')]
  let savedOrder
  let stripeForm
  let sessionUpdate
  const response = await handleCreateOrder(orderRequest({ method: 'card' }), makeEnv({ db }), undefined,
    new URL('https://worker.example/api/orders'), {
      now,
      fetchImpl: makeFetch({
        storedOrderOverride: {
          items: [
            { productId: 'bag-a', name: 'DB Bolsa A', image: '/db-a.jpg', unitPriceCents: 11111 },
            { productId: 'bag-b', name: 'DB Bolsa B', image: '/db-b.jpg', unitPriceCents: 20010 },
          ],
          totalCents: 33461,
        },
        onInternalRead: (_url, order) => { savedOrder = order },
        onStripeRequest: (form) => { stripeForm = form },
        onInternalUpdate: (payload) => { sessionUpdate = payload },
      }),
      stripeCardEnabled: true,
    })
  const result = await response.json()
  assert.equal(response.status, 201)
  assert.equal(savedOrder.paymentStatus, 'aguardando_cartao')
  assert.equal(stripeForm.get('mode'), 'payment')
  assert.equal(stripeForm.get('payment_method_types[0]'), 'card')
  assert.equal(stripeForm.get('client_reference_id'), savedOrder.id)
  assert.equal(stripeForm.get('metadata[order_id]'), savedOrder.id)
  assert.equal(stripeForm.get('metadata[order_number]'), 'PB-0001')
  assert.equal(stripeForm.get('line_items[0][price_data][currency]'), 'brl')
  assert.equal(stripeForm.get('line_items[0][price_data][unit_amount]'), '11111')
  assert.equal(stripeForm.get('line_items[1][price_data][unit_amount]'), '20010')
  assert.equal(stripeForm.get('line_items[2][price_data][unit_amount]'), '2340')
  assert.equal(stripeForm.get('line_items[0][price_data][product_data][name]'), 'DB Bolsa A')
  assert.equal(stripeForm.get('customer_email'), customerInfo.customerEmail)
  assert.equal([...stripeForm.keys()].some((key) => key.startsWith('metadata') && /email|phone|street/i.test(key)), false)
  assert.equal(Number(stripeForm.get('expires_at')), Math.floor(now / 1000) + 2 * 60 * 60)
  assert.equal(sessionUpdate.action, 'checkout_session')
  assert.equal(sessionUpdate.stripeSessionId, 'cs_test_mock')
  assert.equal(result.checkoutUrl, 'https://checkout.stripe.com/c/pay/cs_test_mock')
  assert.equal(db.rows.every((row) => row.order_id === savedOrder.id && row.order_payment_method === 'card'), true)
  assert.equal(db.rows.every((row) => row.expires_at_ms === now + 2 * 60 * 60 * 1000 + 5 * 60 * 1000), true)
})

test('PAYMENTS_MODE=test refuses a live Stripe key before claiming bags or making requests', async () => {
  const db = new MemoryOrderD1()
  db.rows = [reservation('bag-a'), reservation('bag-b')]
  let fetchCount = 0
  const response = await handleCreateOrder(orderRequest({ method: 'card' }), makeEnv({ db, stripeKey: 'sk_live_not-a-real-key' }), undefined,
    new URL('https://worker.example/api/orders'), {
      now,
      fetchImpl: async () => { fetchCount += 1; throw new Error('network must not be called') },
      stripeCardEnabled: true,
    })
  assert.equal(response.status, 503)
  assert.equal(fetchCount, 0)
  assert.equal(db.rows.every((row) => row.order_id === null), true)
})

test('Pix settings are read from NETLIFY_ORDERS_BASE_URL when it is set', async () => {
  const requested = []
  const fetchImpl = async (url) => {
    requested.push(String(url))
    return Response.json(settings)
  }
  const pix = await getPixSettings({
    NETLIFY_BASE_URL: 'https://poucas-i-boas.netlify.app',
    NETLIFY_ORDERS_BASE_URL: 'http://localhost:8889',
  }, fetchImpl)
  assert.deepEqual(requested, ['http://localhost:8889/api/settings'])
  assert.equal(pix.key, settings.pixKey)
  assert.equal(pix.city, settings.pixCity)
})

test('Pix settings fall back to NETLIFY_BASE_URL when NETLIFY_ORDERS_BASE_URL is not set (production)', async () => {
  const requested = []
  const fetchImpl = async (url) => {
    requested.push(String(url))
    return Response.json(settings)
  }
  const pix = await getPixSettings({ NETLIFY_BASE_URL: 'https://poucas-i-boas.netlify.app' }, fetchImpl)
  assert.deepEqual(requested, ['https://poucas-i-boas.netlify.app/api/settings'])
  assert.equal(pix.key, settings.pixKey)
})

// ---- 5K: manual card link ("Cartão em até 3x sem juros") ----

const DAY_MS = 24 * 60 * 60 * 1000

async function createCardLinkOrder({ storeSettings = settings, onInternalWrite, db = new MemoryOrderD1(), method = 'card_link' } = {}) {
  if (!db.rows.length) db.rows = [reservation('bag-a'), reservation('bag-b')]
  let writes = 0
  const fetchCalls = []
  const fetchImpl = makeFetch({ storeSettings, onInternalWrite: (payload) => { writes += 1; onInternalWrite?.(payload) } })
  const response = await handleCreateOrder(orderRequest({ method }), makeEnv({ db }), undefined,
    new URL('https://worker.example/api/orders'), {
      now,
      fetchImpl: async (input, options) => { fetchCalls.push(new URL(String(input))); return fetchImpl(input, options) },
    })
  return { response, result: await response.json(), db, writes, fetchCalls }
}

test('5K: card_link order never gets Pix discount or Pix instructions', async () => {
  let sentOrder
  const { response, result } = await createCardLinkOrder({ onInternalWrite: (payload) => { sentOrder = payload.order } })
  assert.equal(response.status, 201)
  assert.equal(sentOrder.pixDiscountCents, 0)
  assert.equal(result.pixDiscountCents, 0)
  assert.equal('pix' in result, false)
  const text = JSON.stringify(result)
  for (const pixValue of [settings.pixKey, 'BR.GOV.BCB.PIX', 'brCode', 'Segue o comprovante']) {
    assert.equal(text.includes(pixValue), false, `reply must not contain ${pixValue}`)
  }
  assert.equal(/pix/i.test(decodeURIComponent(result.cardLink.whatsappUrl)), false)
})

test('5K: card_link order = bags + shipping, aguardando_link_cartao, 24h window and hold, D1 hold stored as pix', async () => {
  let sentOrder
  const { response, result, db } = await createCardLinkOrder({ onInternalWrite: (payload) => { sentOrder = payload.order } })
  assert.equal(response.status, 201)
  assert.equal(sentOrder.paymentMethod, 'card_link')
  assert.equal(sentOrder.paymentStatus, 'aguardando_link_cartao')
  assert.equal(sentOrder.bagsSubtotalCents, 30015)
  assert.equal(sentOrder.shippingAmountCents, 2340)
  assert.equal(sentOrder.totalCents, 30015 + 2340)
  assert.equal(new Date(sentOrder.paymentExpiresAt).getTime(), now + DAY_MS)
  assert.equal(new Date(sentOrder.reservationExpiresAt).getTime(), now + DAY_MS)
  assert.equal(result.paymentMethod, 'card_link')
  assert.equal(result.paymentStatus, 'aguardando_link_cartao')
  assert.equal(result.totalCents, 32355)
  assert.equal(new Date(result.paymentExpiresAt).getTime(), now + DAY_MS)
  assert.equal('checkoutUrl' in result, false)
  assert.equal(db.rows.every((row) => row.order_id === sentOrder.id && row.order_payment_method === 'pix'), true)
  assert.equal(db.rows.every((row) => row.expires_at_ms === now + DAY_MS), true)
  // WhatsApp help link to the store number with the ready message.
  const help = new URL(result.cardLink.whatsappUrl)
  assert.equal(help.origin + help.pathname, 'https://wa.me/5527999999999')
  assert.equal(help.searchParams.get('text'),
    'Olá! Fiz o pedido PB-0001 (Bolsa A, Bolsa B) e escolhi cartão em até 3x sem juros. Total: R$\u00a0323,55. Pode me enviar o link de pagamento?')
  assert.deepEqual(Object.keys(result.cardLink), ['whatsappUrl'])
})

test('5K: Stripe card is refused while switched off, before any claim, request or write', async () => {
  assert.equal(STRIPE_CARD_ENABLED, false)
  const db = new MemoryOrderD1()
  db.rows = [reservation('bag-a'), reservation('bag-b')]
  let fetchCount = 0
  const response = await handleCreateOrder(orderRequest({ method: 'card' }), makeEnv({ db }), undefined,
    new URL('https://worker.example/api/orders'), {
      now,
      fetchImpl: async () => { fetchCount += 1; throw new Error('network must not be called') },
    })
  assert.equal(response.status, 400)
  assert.deepEqual(await response.json(), { error: 'Escolha uma forma de pagamento válida.' })
  assert.equal(fetchCount, 0)
  assert.equal(db.rows.every((row) => row.order_id === null), true)
})

test('5K: card_link works with an empty Pix key, and fails closed when the store WhatsApp is missing', async () => {
  const noPix = { ...settings, pixKey: '', pixRecipient: '', pixCity: '' }
  const ok = await createCardLinkOrder({ storeSettings: noPix })
  assert.equal(ok.response.status, 201)
  assert.match(ok.result.cardLink.whatsappUrl, /^https:\/\/wa\.me\/5527999999999\?text=/)

  for (const sellerWhatsapp of ['', '   ', undefined]) {
    const failed = await createCardLinkOrder({ storeSettings: { ...settings, sellerWhatsapp } })
    assert.equal(failed.response.status, 503)
    assert.deepEqual(failed.result, { error: 'O cartão em até 3x não está disponível agora. Você pode pagar com Pix.' })
    assert.equal(failed.writes, 0)
    assert.equal(failed.db.rows.every((row) => row.order_id === null), true)
  }
})

test('5K: card_link minimum value: 0 allows, below minimum 409, unreadable setting refuses card but Pix still works', async () => {
  const atMinimum = await createCardLinkOrder({ storeSettings: { ...settings, cardLinkMinCents: 32355 } })
  assert.equal(atMinimum.response.status, 201)

  const below = await createCardLinkOrder({ storeSettings: { ...settings, cardLinkMinCents: 50000 } })
  assert.equal(below.response.status, 409)
  assert.match(below.result.error, /^O cartão em até 3x está disponível a partir de R\$\s500,00\.$/)
  assert.equal(below.writes, 0)
  assert.equal(below.db.rows.every((row) => row.order_id === null), true)

  // Settings without the field (like the live site before the migration), or a bad value.
  const { cardLinkMinCents, ...withoutMinimum } = settings
  for (const storeSettings of [withoutMinimum, { ...settings, cardLinkMinCents: -1 }, { ...settings, cardLinkMinCents: '0' }]) {
    const refused = await createCardLinkOrder({ storeSettings })
    assert.equal(refused.response.status, 503)
    assert.equal(refused.writes, 0)
    const pix = await createCardLinkOrder({ storeSettings, method: 'pix' })
    assert.equal(pix.response.status, 201)
    assert.equal(pix.result.paymentStatus, 'aguardando_pix')
  }

  // Settings endpoint down: card refused.
  const db = new MemoryOrderD1()
  db.rows = [reservation('bag-a'), reservation('bag-b')]
  const base = makeFetch()
  const response = await handleCreateOrder(orderRequest({ method: 'card_link' }), makeEnv({ db }), undefined,
    new URL('https://worker.example/api/orders'), {
      now,
      fetchImpl: async (input, options) => (new URL(String(input)).pathname === '/api/settings'
        ? Response.json({ error: 'down' }, { status: 500 })
        : base(input, options)),
    })
  assert.equal(response.status, 503)
  assert.equal(db.rows.every((row) => row.order_id === null), true)
})
