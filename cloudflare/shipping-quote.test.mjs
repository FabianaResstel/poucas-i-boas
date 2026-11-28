import test from 'node:test'
import assert from 'node:assert/strict'
import { handleShippingQuote } from './shipping-quote.mjs'

const env = {
  NETLIFY_BASE_URL: 'https://poucas-i-boas.netlify.app',
  FRENET_TOKEN: 'test-token',
  DB: {},
}

const availableProducts = Array.from({ length: 20 }, (_, index) => ({
  id: `bag-${String(index + 1).padStart(2, '0')}`,
  status: 'available',
  price: 325.5,
  weightGrams: 700,
}))

function makeRequest({ cep = '29090030', items = [{ productId: 'bag-01', quantity: 1 }], origin = 'https://poucas-i-boas.netlify.app', ip } = {}) {
  const headers = { 'Content-Type': 'application/json', Origin: origin, 'X-Customer-ID': '11111111-1111-4111-8111-111111111111' }
  if (ip) headers['CF-Connecting-IP'] = ip
  return new Request('https://worker.example/api/shipping/quote', {
    method: 'POST',
    headers,
    body: JSON.stringify({ cep, items }),
  })
}

function makeFetch({ products, settings, frenetResult, frenetStatus = 200, onFrenetRequest, frenetFetch } = {}) {
  return async (input, options = {}) => {
    const url = String(input)
    if (url.endsWith('/api/products')) {
      return Response.json(products ?? availableProducts)
    }
    if (url.endsWith('/api/settings')) {
      return Response.json(settings ?? {
        originCep: '29090-030',
        boxLength: '30',
        boxWidth: '28',
        boxHeight: '5',
        boxWeight: '35',
        bagsPerBox: '2',
        freePacItems: '2',
      })
    }
    onFrenetRequest?.(JSON.parse(options.body), options)
    if (frenetFetch) return frenetFetch(input, options)
    return new Response(JSON.stringify(frenetResult ?? {
      ShippingSevicesArray: [{
        Carrier: 'Correios',
        ServiceDescription: 'PAC',
        ShippingPrice: '23.40',
        DeliveryTime: '5',
        Error: false,
      }],
    }), { status: frenetStatus, headers: { 'Content-Type': 'application/json' } })
  }
}

async function quote({ request = makeRequest(), fetchImpl = makeFetch(), logger } = {}) {
  return handleShippingQuote(request, env, {
    fetchImpl,
    validateReservations: async () => true,
    logInvalidProduct: logger ?? (() => {}),
  })
}

async function captureErrors(callback) {
  const originalError = console.error
  const entries = []
  console.error = (...values) => entries.push(values)
  try {
    return { result: await callback(), entries }
  } finally {
    console.error = originalError
  }
}

test('keeps only Correios PAC and Sedex, removing Jadlog and Mini Envios', async () => {
  const { result: response } = await captureErrors(() => quote({ fetchImpl: makeFetch({ frenetResult: { ShippingSevicesArray: [
    { Carrier: 'Correios', ServiceDescription: 'PAC', ShippingPrice: '23.40', DeliveryTime: '5', Error: false },
    { Carrier: 'Correios', ServiceDescription: ' sedex ', ShippingPrice: '31.25', DeliveryTime: '3', Error: false },
    { Carrier: 'Jadlog', ServiceDescription: 'Package', ShippingPrice: '31.25', DeliveryTime: '3', Error: false },
    { Carrier: 'Correios', ServiceDescription: 'Mini Envios', ShippingPrice: '12.00', DeliveryTime: '4', Error: false },
    { Carrier: 'Falha', ServiceDescription: 'Indisponível', ShippingPrice: '0', DeliveryTime: '0', Error: true },
  ] } }) }))
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), [
    { carrier: 'Correios', service: 'PAC', price: 23.4, deliveryDays: 5, free: false },
    { carrier: 'Correios', service: 'Sedex', price: 31.25, deliveryDays: 3, free: false },
  ])
})

function quoteServices(services) {
  return { ShippingSevicesArray: services.map(([service, price, days]) => ({
    Carrier: 'Correios',
    ServiceDescription: service,
    ShippingPrice: String(price),
    DeliveryTime: String(days),
    Error: false,
  })) }
}

async function quoteWithThreshold(quantity, threshold, services = [['PAC', 23.4, 5], ['Sedex', 31.25, 3]]) {
  return quote({
    request: makeRequest({ items: Array.from({ length: quantity }, (_, index) => ({
      productId: `bag-${String(index + 1).padStart(2, '0')}`,
      quantity: 1,
    })) }),
    fetchImpl: makeFetch({
      settings: {
        originCep: '29090-030', boxLength: '30', boxWidth: '28', boxHeight: '5',
        boxWeight: '35', bagsPerBox: '2', freePacItems: threshold,
      },
      frenetResult: quoteServices(services),
    }),
  })
}

test('one bag keeps PAC and Sedex paid', async () => {
  const response = await quoteWithThreshold(1, '2')
  assert.deepEqual(await response.json(), [
    { carrier: 'Correios', service: 'PAC', price: 23.4, deliveryDays: 5, free: false },
    { carrier: 'Correios', service: 'Sedex', price: 31.25, deliveryDays: 3, free: false },
  ])
})

test('two bags at threshold 2 make PAC free while Sedex stays paid', async () => {
  const response = await quoteWithThreshold(2, '2')
  assert.deepEqual(await response.json(), [
    { carrier: 'Correios', service: 'PAC', price: 0, deliveryDays: 5, free: true },
    { carrier: 'Correios', service: 'Sedex', price: 31.25, deliveryDays: 3, free: false },
  ])
})

test('two bags below threshold 3 keep PAC and Sedex paid', async () => {
  const response = await quoteWithThreshold(2, '3')
  assert.deepEqual(await response.json(), [
    { carrier: 'Correios', service: 'PAC', price: 23.4, deliveryDays: 5, free: false },
    { carrier: 'Correios', service: 'Sedex', price: 31.25, deliveryDays: 3, free: false },
  ])
})

test('a qualifying cart with only Sedex logs the missing PAC and returns Sedex paid', async () => {
  const { result: response, entries } = await captureErrors(() => quoteWithThreshold(2, '2', [['Sedex', 31.25, 3]]))
  assert.deepEqual(await response.json(), [
    { carrier: 'Correios', service: 'Sedex', price: 31.25, deliveryDays: 3, free: false },
  ])
  assert.deepEqual(entries, [['free PAC: no PAC option returned']])
})

test('a Frenet response containing only Jadlog returns the unavailable error', async () => {
  const { result: response, entries } = await captureErrors(() => quote({
    fetchImpl: makeFetch({ frenetResult: quoteServices([['Jadlog', 31.25, 3]]) }),
  }))
  assert.equal(response.status, 503)
  assert.deepEqual(await response.json(), { error: 'frete indisponível' })
  assert.deepEqual(entries, [['no PAC or Sedex option returned']])
})

test('a missing free PAC threshold leaves PAC and Sedex paid and logs the missing setting', async () => {
  const { result: response, entries } = await captureErrors(() => quote({
    request: makeRequest({ items: [
      { productId: 'bag-01', quantity: 1 },
      { productId: 'bag-02', quantity: 1 },
    ] }),
    fetchImpl: makeFetch({
      settings: {
        originCep: '29090-030', boxLength: '30', boxWidth: '28', boxHeight: '5',
        boxWeight: '35', bagsPerBox: '2',
      },
      frenetResult: quoteServices([['PAC', 23.4, 5], ['Sedex', 31.25, 3]]),
    }),
  }))
  assert.deepEqual(await response.json(), [
    { carrier: 'Correios', service: 'PAC', price: 23.4, deliveryDays: 5, free: false },
    { carrier: 'Correios', service: 'Sedex', price: 31.25, deliveryDays: 3, free: false },
  ])
  assert.deepEqual(entries, [['freePacItems missing']])
})

test('matches a numeric product ID from the Netlify API by its string ID', async () => {
  const response = await quote({
    request: makeRequest({ items: [{ productId: '1', quantity: 1 }] }),
    fetchImpl: makeFetch({ products: [{ id: 1, status: 'available', price: 40, weightGrams: 500 }] }),
  })
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), [
    { carrier: 'Correios', service: 'PAC', price: 23.4, deliveryDays: 5, free: false },
  ])
})

test('accepts one Frenet service object and parses comma decimal prices', async () => {
  const response = await quote({
    fetchImpl: makeFetch({ frenetResult: { ShippingSevicesArray: {
      Carrier: 'Correios',
      ServiceDescription: 'PAC',
      ShippingPrice: '23,40',
      DeliveryTime: '5,5',
      Error: false,
    } } }),
  })
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), [
    { carrier: 'Correios', service: 'PAC', price: 23.4, deliveryDays: 5.5, free: false },
  ])
})

test('returns the safe error when every Frenet service has Error true', async () => {
  const { result: response, entries } = await captureErrors(() => handleShippingQuote(makeRequest(), { ...env, DB: {} }, {
    fetchImpl: makeFetch({ frenetResult: { ShippingSevicesArray: [
      { Error: true, ServiceDescription: 'PAC', Msg: 'Sem cobertura' },
      { Error: true, ServiceDescription: 'SEDEX', Msg: 'Indisponível' },
    ] } }),
    validateReservations: async () => true,
    logInvalidProduct: () => {},
  }))
  assert.equal(response.status, 503)
  assert.deepEqual(await response.json(), { error: 'frete indisponível' })
  assert.deepEqual(entries, [
    ['Frenet service error:', 'PAC', 'Sem cobertura'],
    ['Frenet service error:', 'SEDEX', 'Indisponível'],
    ['no PAC or Sedex option returned'],
  ])
  assert.equal(JSON.stringify(entries).includes(env.FRENET_TOKEN), false)
})

test('logs only response keys and Message when Frenet omits its services array', async () => {
  const { result: response, entries } = await captureErrors(() => quote({
    fetchImpl: makeFetch({ frenetResult: { Message: 'No service list', privateData: 'do not log' } }),
  }))
  assert.equal(response.status, 503)
  assert.deepEqual(entries, [['Frenet quote response missing services:', ['Message', 'privateData'], 'No service list']])
  assert.equal(JSON.stringify(entries).includes('privateData\":\"do not log'), false)
  assert.equal(JSON.stringify(entries).includes(env.FRENET_TOKEN), false)
})

test('logs only the HTTP status for a non-OK Frenet response', async () => {
  const { result: response, entries } = await captureErrors(() => quote({
    fetchImpl: makeFetch({ frenetStatus: 502, frenetResult: { Message: 'private error', token: 'do not log' } }),
  }))
  assert.equal(response.status, 503)
  assert.deepEqual(entries, [['Frenet quote HTTP status:', 502]])
  assert.equal(JSON.stringify(entries).includes(env.FRENET_TOKEN), false)
  assert.equal(JSON.stringify(entries).includes('private error'), false)
  assert.equal(JSON.stringify(entries).includes('do not log'), false)
})

test('returns a safe error for an empty Frenet result', async () => {
  const response = await quote({ fetchImpl: makeFetch({ frenetResult: { ShippingSevicesArray: [] } }) })
  assert.equal(response.status, 503)
  assert.deepEqual(await response.json(), { error: 'frete indisponível' })
})

test('returns a safe error when Frenet fails or times out', async () => {
  for (const frenetFetch of [
    async () => new Response('private upstream detail', { status: 502 }),
    async () => { throw new Error('timeout with sensitive provider detail') },
  ]) {
    const response = await quote({ fetchImpl: makeFetch({ frenetFetch }) })
    assert.equal(response.status, 503)
    const responseText = await response.text()
    assert.deepEqual(JSON.parse(responseText), { error: 'frete indisponível' })
    assert.equal(responseText.includes('sensitive'), false)
  }
})

test('rejects invalid CEPs and more than 20 line items before calling upstream APIs', async () => {
  let calls = 0
  const fetchImpl = async () => { calls += 1; return Response.json([]) }
  const invalidCep = await quote({ request: makeRequest({ cep: '1234' }), fetchImpl })
  const tooManyItems = await quote({
    request: makeRequest({ items: Array.from({ length: 21 }, (_, index) => ({ productId: `bag-${index}`, quantity: 1 })) }),
    fetchImpl,
  })
  assert.equal(invalidCep.status, 400)
  assert.equal(tooManyItems.status, 400)
  assert.equal(calls, 0)
})

test('rejects quantities other than one with a clear message and rate-limited IPs', async () => {
  let calls = 0
  const fetchImpl = async () => { calls += 1; return Response.json([]) }
  const duplicateQuantity = await quote({ request: makeRequest({ items: [{ productId: 'bag-01', quantity: 2 }] }), fetchImpl })
  const rateLimited = await handleShippingQuote(makeRequest({ ip: '203.0.113.7' }), {
    ...env,
    SHIPPING_RATE_LIMIT: { limit: async ({ key }) => ({ success: key !== '203.0.113.7' }) },
  }, { fetchImpl, logInvalidProduct: () => {} })
  assert.equal(duplicateQuantity.status, 400)
  assert.deepEqual(await duplicateQuantity.json(), {
    error: 'Cada bolsa é peça única e aceita apenas 1 unidade.',
  })
  assert.equal(rateLimited.status, 429)
  assert.equal(calls, 0)
})

test('rejects products whose status is not available before calling Frenet', async () => {
  let calls = 0
  const response = await quote({
    fetchImpl: makeFetch({
      products: [{ id: 'bag-01', status: 'sold', price: 325, weightGrams: 700 }],
      onFrenetRequest: () => { calls += 1 },
    }),
  })

  assert.equal(response.status, 409)
  assert.deepEqual(await response.json(), {
    error: 'Uma ou mais bolsas não estão disponíveis no momento.',
  })
  assert.equal(calls, 0)
})

test('rejects a shipping quote when the bags are not reserved by this browser', async () => {
  const response = await handleShippingQuote(makeRequest(), { ...env, DB: {} }, {
    validateReservations: async () => false,
    fetchImpl: async () => { throw new Error('upstream should not be called') },
  })
  assert.equal(response.status, 409)
  assert.deepEqual(await response.json(), {
    error: 'Uma ou mais bolsas não estão reservadas por este navegador.',
  })
})

test('rejects a missing product weight and logs only the product ID', async () => {
  const logArgs = []
  const response = await quote({
    fetchImpl: makeFetch({ products: [{ id: 'bag-01', status: 'available', price: 325, weightGrams: '' }] }),
    logger: (...args) => logArgs.push(args),
  })
  assert.equal(response.status, 422)
  assert.deepEqual(await response.json(), { error: 'frete indisponível' })
  assert.deepEqual(logArgs, [['bag-01']])
})

test('prices and packs distinct single-unit bags using trusted product values', async () => {
  let sentBody
  let sentOptions
  const response = await quote({
    request: makeRequest({ items: [
      { productId: 'bag-01', quantity: 1 },
      { productId: 'bag-02', quantity: 1 },
    ] }),
    fetchImpl: makeFetch({
      products: [
        { id: 'bag-01', status: 'available', price: 325.5, weightGrams: 700 },
        { id: 'bag-02', status: 'available', price: 40, weightGrams: 500 },
      ],
      settings: { originCep: '12345-678', boxLength: 30, boxWidth: 28, boxHeight: 5, boxWeight: 35, bagsPerBox: 2 },
      onFrenetRequest: (body, options) => { sentBody = body; sentOptions = options },
    }),
  })
  assert.equal(response.status, 200)
  assert.equal(sentBody.SellerCEP, '12345678')
  assert.equal(sentBody.ShipmentInvoiceValue, 365.5)
  assert.deepEqual(sentBody.ShippingItemArray, [{ Weight: 1.235, Length: 30, Width: 28, Height: 5, Quantity: 1 }])
  assert.equal(sentOptions.headers.token, 'test-token')
  assert.equal(sentOptions.signal instanceof AbortSignal, true)
})

test('packs 1, 2, 3, and 5 bags into boxes with a maximum of two bags each', async () => {
  const cases = [
    { quantity: 1, weights: [0.735] },
    { quantity: 2, weights: [1.435] },
    { quantity: 3, weights: [1.435, 0.735] },
    { quantity: 5, weights: [1.435, 1.435, 0.735] },
  ]
  for (const { quantity, weights } of cases) {
    let sentBody
    const response = await quote({
      request: makeRequest({ items: Array.from({ length: quantity }, (_, index) => ({
        productId: `bag-${String(index + 1).padStart(2, '0')}`,
        quantity: 1,
      })) }),
      fetchImpl: makeFetch({ onFrenetRequest: (body) => { sentBody = body } }),
    })
    assert.equal(response.status, 200)
    assert.deepEqual(sentBody.ShippingItemArray.map((box) => box.Weight), weights)
    assert.equal(sentBody.ShippingItemArray.length, weights.length)
  }
})

test('rejects zero weight, price, box dimensions, or box weight safely', async () => {
  const cases = [
    { products: [{ id: 'bag-01', status: 'available', price: 325, weightGrams: 0 }] },
    { products: [{ id: 'bag-01', status: 'available', price: 0, weightGrams: 700 }] },
    { settings: { originCep: '29090030', boxLength: 0, boxWidth: 28, boxHeight: 5, boxWeight: 35, bagsPerBox: 2 } },
    { settings: { originCep: '29090030', boxLength: 30, boxWidth: 28, boxHeight: 5, boxWeight: 0, bagsPerBox: 2 } },
  ]
  for (const options of cases) {
    const response = await quote({ fetchImpl: makeFetch(options) })
    assert.equal(response.status, 422)
    assert.deepEqual(await response.json(), { error: 'frete indisponível' })
  }
})

test('rejects oversized request bodies', async () => {
  const request = new Request('https://worker.example/api/shipping/quote', {
    method: 'POST',
    headers: { Origin: 'https://poucas-i-boas.netlify.app', 'X-Customer-ID': '11111111-1111-4111-8111-111111111111' },
    body: 'x'.repeat(16 * 1024 + 1),
  })
  const response = await quote({ request })
  assert.equal(response.status, 413)
})
