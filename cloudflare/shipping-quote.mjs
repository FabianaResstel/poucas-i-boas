import { NOT_RESERVED_MESSAGE, validateCustomerReservations } from './reservations.mjs'

const FRENET_QUOTE_URL = 'https://api.frenet.com.br/shipping/quote'
const MAX_BODY_BYTES = 16 * 1024
const MAX_LINE_ITEMS = 20
const FRENET_TIMEOUT_MS = 8000

class QuoteError extends Error {
  constructor(status = 503, message = 'frete indisponível') {
    super(message)
    this.status = status
  }
}

function responseError(status = 503, origin, message = 'frete indisponível') {
  return Response.json({ error: message }, {
    status,
    headers: {
      ...(origin ? {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, X-Customer-ID',
        'Access-Control-Max-Age': '86400',
        'Vary': 'Origin',
      } : {}),
      'Cache-Control': 'no-store',
    },
  })
}

function readItemValue(item, primary, fallback) {
  return item?.[primary] ?? item?.[fallback]
}

function parsePositiveNumber(value) {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? number : null
}

function parseItems(body) {
  if (!body || typeof body !== 'object' || !Array.isArray(body.items)
    || body.items.length < 1 || body.items.length > MAX_LINE_ITEMS) {
    throw new QuoteError(400)
  }
  const seen = new Set()
  for (const item of body.items) {
    if (!item || typeof item.productId !== 'string' || !item.productId.trim()
      || seen.has(item.productId)) {
      throw new QuoteError(400)
    }
    if (item.quantity !== 1) {
      throw new QuoteError(400, 'Cada bolsa é peça única e aceita apenas 1 unidade.')
    }
    seen.add(item.productId)
  }
  return body.items
}

function getSetting(settings, camelName, snakeName) {
  return settings?.[camelName] ?? settings?.[snakeName]
}

function parseProviderNumber(value) {
  if (value == null || value === '') return Number.NaN
  return Number(typeof value === 'string' ? value.replace(',', '.') : value)
}

function getValidProducts(items, products, logInvalidProduct) {
  const productsById = new Map(products.map((product) => [String(product.id), product]))
  return items.map(({ productId, quantity }) => {
    const product = productsById.get(productId)
    if (!product || product.status !== 'available') {
      throw new QuoteError(409, 'Uma ou mais bolsas não estão disponíveis no momento.')
    }
    const weight = parsePositiveNumber(readItemValue(product, 'weightGrams', 'weight_grams'))
    const price = parsePositiveNumber(product?.price)
    if (!weight || !price) {
      logInvalidProduct(productId)
      throw new QuoteError(422)
    }
    return { productId, quantity, weightGrams: weight, price }
  })
}

function makePackages(items, settings) {
  const length = parsePositiveNumber(getSetting(settings, 'boxLength', 'box_length_cm'))
  const width = parsePositiveNumber(getSetting(settings, 'boxWidth', 'box_width_cm'))
  const height = parsePositiveNumber(getSetting(settings, 'boxHeight', 'box_height_cm'))
  const boxWeight = parsePositiveNumber(getSetting(settings, 'boxWeight', 'box_weight_grams'))
  const configuredBagsPerBox = Number(getSetting(settings, 'bagsPerBox', 'bags_per_box'))
  const originCep = String(getSetting(settings, 'originCep', 'origin_cep') ?? '').replace(/\D/g, '')
  if (!length || !width || !height || !boxWeight || !Number.isInteger(configuredBagsPerBox)
    || configuredBagsPerBox < 1 || originCep.length !== 8) {
    throw new QuoteError(422)
  }
  const bagsPerBox = Math.min(configuredBagsPerBox, 2)

  const bagWeights = items.map(({ weightGrams }) => weightGrams)
  const packages = []
  for (let offset = 0; offset < bagWeights.length; offset += bagsPerBox) {
    const packageWeightGrams = bagWeights
      .slice(offset, offset + bagsPerBox)
      .reduce((total, weight) => total + weight, boxWeight)
    // Product and box weights are stored in grams; Frenet expects each package weight in kilograms.
    packages.push({
      Weight: packageWeightGrams / 1000,
      Length: length,
      Width: width,
      Height: height,
      Quantity: 1,
    })
  }

  return { originCep, packages }
}

function normalizeQuotes(data) {
  const results = data?.ShippingSevicesArray
  if (!results || (typeof results !== 'object')) {
    console.error('Frenet quote response missing services:', Object.keys(data ?? {}), data?.Message)
    throw new QuoteError()
  }
  const services = Array.isArray(results) ? results : [results]
  const quotes = services.flatMap((option) => {
    if (!option) return []
    if (option.Error === true || option.Error === 'true') {
      console.error('Frenet service error:', option.ServiceDescription, option.Msg)
      return []
    }
    const price = parseProviderNumber(option.ShippingPrice)
    const deliveryDays = parseProviderNumber(option.DeliveryTime)
    const carrier = option.Carrier
    const service = option.ServiceDescription || option.ServiceCode
    if (typeof carrier !== 'string' || !carrier.trim() || typeof service !== 'string'
      || !service.trim() || !Number.isFinite(price) || price < 0
      || !Number.isFinite(deliveryDays) || deliveryDays < 0) return []
    const normalizedCarrier = carrier.trim().toLowerCase()
    const normalizedService = service.trim().toLowerCase()
    if (normalizedCarrier !== 'correios' || !['pac', 'sedex'].includes(normalizedService)) return []
    return [{
      carrier: 'Correios',
      service: normalizedService === 'pac' ? 'PAC' : 'Sedex',
      price,
      deliveryDays,
      free: false,
    }]
  })
  if (!quotes.length) {
    console.error('no PAC or Sedex option returned')
    throw new QuoteError()
  }
  return quotes
}

function applyFreePacPromotion(options, items, settings) {
  const thresholdValue = getSetting(settings, 'freePacItems', 'free_pac_item_threshold')
  const thresholdText = typeof thresholdValue === 'number' ? String(thresholdValue) : thresholdValue
  if (typeof thresholdText !== 'string' || !/^\d+$/.test(thresholdText)
    || !Number.isSafeInteger(Number(thresholdText)) || Number(thresholdText) < 1) {
    console.error('freePacItems missing')
    return options
  }

  const totalBags = items.length
  if (totalBags < Number(thresholdText)) return options

  if (!options.some((option) => option.service === 'PAC')) {
    console.error('free PAC: no PAC option returned')
    return options
  }

  return options.map((option) => option.service === 'PAC'
    ? { ...option, price: 0, free: true }
    : option)
}

export async function handleShippingQuote(request, env, {
  fetchImpl = fetch,
  validateReservations = validateCustomerReservations,
  logInvalidProduct = (productId) => console.error('Invalid shipping data for product:', productId),
} = {}) {
  const origin = request.headers.get('Origin')
  try {
    if (request.method !== 'POST') return responseError(405, origin)
    if (env.SHIPPING_RATE_LIMIT) {
      const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown'
      const { success } = await env.SHIPPING_RATE_LIMIT.limit({ key: ip })
      if (!success) return responseError(429, origin)
    }
    const customerId = request.headers.get('X-Customer-ID')
    if (!customerId) throw new QuoteError(400, 'Identificador de navegador inválido.')
    const contentLength = Number(request.headers.get('Content-Length') ?? 0)
    if (contentLength > MAX_BODY_BYTES) return responseError(413, origin)
    const reader = request.body?.getReader()
    const chunks = []
    let byteLength = 0
    if (reader) {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        byteLength += value.byteLength
        if (byteLength > MAX_BODY_BYTES) {
          await reader.cancel()
          return responseError(413, origin)
        }
        chunks.push(value)
      }
    }
    const bodyBytes = new Uint8Array(byteLength)
    let bodyOffset = 0
    for (const chunk of chunks) {
      bodyBytes.set(chunk, bodyOffset)
      bodyOffset += chunk.byteLength
    }
    const rawBody = new TextDecoder().decode(bodyBytes)

    let body
    try {
      body = JSON.parse(rawBody)
    } catch {
      throw new QuoteError(400)
    }
    const cep = typeof body?.cep === 'string' ? body.cep : ''
    if (!/^\d{8}$/.test(cep)) throw new QuoteError(400)
    const items = parseItems(body)
    if (!env.DB) throw new QuoteError(503)
    if (!await validateReservations(env.DB, items, customerId)) {
      throw new QuoteError(409, NOT_RESERVED_MESSAGE)
    }
    if (!env.NETLIFY_BASE_URL || !env.FRENET_TOKEN) throw new QuoteError()

    const baseUrl = new URL(env.NETLIFY_BASE_URL)
    if (baseUrl.protocol !== 'https:') throw new QuoteError()
    const upstreamOptions = { signal: AbortSignal.timeout(FRENET_TIMEOUT_MS) }
    const [productsResponse, settingsResponse] = await Promise.all([
      fetchImpl(new URL('/api/products', baseUrl), upstreamOptions),
      fetchImpl(new URL('/api/settings', baseUrl), upstreamOptions),
    ])
    if (!productsResponse.ok || !settingsResponse.ok) throw new QuoteError()
    const [products, settings] = await Promise.all([productsResponse.json(), settingsResponse.json()])
    if (!Array.isArray(products) || !settings || typeof settings !== 'object') throw new QuoteError()

    const trustedItems = getValidProducts(items, products, logInvalidProduct)
    const invoiceValue = trustedItems.reduce((sum, item) => sum + item.price, 0)
    const { originCep, packages } = makePackages(trustedItems, settings)
    const response = await fetchImpl(FRENET_QUOTE_URL, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        token: env.FRENET_TOKEN,
      },
      body: JSON.stringify({
        SellerCEP: originCep,
        RecipientCEP: cep,
        RecipientCountry: 'BR',
        ShipmentInvoiceValue: Math.round(invoiceValue * 100) / 100,
        ShippingItemArray: packages,
      }),
      signal: AbortSignal.timeout(FRENET_TIMEOUT_MS),
    })
    if (!response.ok) {
      console.error('Frenet quote HTTP status:', response.status)
      throw new QuoteError()
    }
    let data
    try {
      data = await response.json()
    } catch {
      console.error('Frenet quote response missing services:', [], undefined)
      throw new QuoteError()
    }
    const options = normalizeQuotes(data)
    return Response.json(applyFreePacPromotion(options, trustedItems, settings), {
      headers: {
        ...(origin ? {
          'Access-Control-Allow-Origin': origin,
          'Access-Control-Allow-Methods': 'POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, X-Customer-ID',
          'Access-Control-Max-Age': '86400',
          'Vary': 'Origin',
        } : {}),
        'Cache-Control': 'no-store',
      },
    })
  } catch (error) {
    return responseError(
      error instanceof QuoteError ? error.status : 503,
      origin,
      error instanceof QuoteError ? error.message : undefined,
    )
  }
}
