import { handleShippingQuote } from './shipping-quote.mjs'
import {
  MAX_RESERVATION_PRODUCT_IDS,
  NOT_AVAILABLE_MESSAGE,
  NOT_RESERVED_MESSAGE,
  RESERVATION_LIMIT_MESSAGE,
  RESERVED_BY_OTHER_MESSAGE,
  ReservationError,
  getReservationStatuses,
  hashClientIp,
  parsePositiveInteger,
  releaseUnavailableReservations,
  releaseBag,
  reserveBag,
  extendCheckoutReservations,
  validateCustomerReservations,
} from './reservations.mjs'

const STORE_ORIGIN = 'https://poucas-i-boas.netlify.app'
const QUOTE_PATH = '/api/shipping/quote'
const RESERVATIONS_PATH = '/api/reservations'
const RESERVATION_STATUS_PATH = `${RESERVATIONS_PATH}/status`
const RESERVATION_VALIDATE_PATH = `${RESERVATIONS_PATH}/validate`
const RESERVATION_CHECKOUT_PATH = `${RESERVATIONS_PATH}/checkout`
const LOCAL_DEV_ORIGIN = 'http://localhost:5173'
const CUSTOMER_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function isAllowedOrigin(origin, env) {
  return origin === STORE_ORIGIN
    || (env.LOCAL_DEV_ORIGIN === LOCAL_DEV_ORIGIN && origin === LOCAL_DEV_ORIGIN)
}

function corsHeaders(origin) {
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Customer-ID',
    'Access-Control-Max-Age': '86400',
    'Cache-Control': 'no-store',
    'Vary': 'Origin',
  }
}

function json(data, status = 200, origin) {
  return Response.json(data, {
    status,
    headers: {
      ...(origin ? corsHeaders(origin) : { 'Cache-Control': 'no-store' }),
    },
  })
}

function getCustomerId(request) {
  const customerId = request.headers.get('X-Customer-ID') ?? ''
  if (!CUSTOMER_ID_PATTERN.test(customerId)) throw new ReservationError(400, 'Identificador de navegador inválido.')
  return customerId
}

async function readJson(request) {
  try {
    return await request.json()
  } catch {
    throw new ReservationError(400, 'O conteúdo enviado não é um JSON válido.')
  }
}

function validateItems(items) {
  if (!Array.isArray(items) || items.length < 1 || items.length > MAX_RESERVATION_PRODUCT_IDS) {
    throw new ReservationError(400, 'Lista de bolsas inválida.')
  }
  const seen = new Set()
  for (const item of items) {
    if (!item || typeof item.productId !== 'string' || !item.productId.trim() || seen.has(item.productId)) {
      throw new ReservationError(400, 'Lista de bolsas inválida.')
    }
    if (item.quantity !== 1) {
      throw new ReservationError(400, 'Cada bolsa é peça única e aceita apenas 1 unidade.')
    }
    seen.add(item.productId)
  }
  return items
}

async function getAvailableProducts(env, fetchImpl = fetch) {
  if (!env.NETLIFY_BASE_URL) throw new ReservationError(503, 'Não foi possível verificar a disponibilidade agora.')
  let baseUrl
  try {
    baseUrl = new URL(env.NETLIFY_BASE_URL)
  } catch {
    throw new ReservationError(503, 'Não foi possível verificar a disponibilidade agora.')
  }
  if (baseUrl.protocol !== 'https:') throw new ReservationError(503, 'Não foi possível verificar a disponibilidade agora.')
  let response
  try {
    response = await fetchImpl(new URL('/api/products', baseUrl), { signal: AbortSignal.timeout(8000) })
  } catch {
    throw new ReservationError(503, 'Não foi possível verificar a disponibilidade agora.')
  }
  if (!response.ok) throw new ReservationError(503, 'Não foi possível verificar a disponibilidade agora.')
  let products
  try {
    products = await response.json()
  } catch {
    throw new ReservationError(503, 'Não foi possível verificar a disponibilidade agora.')
  }
  if (!Array.isArray(products)) throw new ReservationError(503, 'Não foi possível verificar a disponibilidade agora.')
  return products
}

function assertProductsAvailable(items, products) {
  const productsById = new Map(products.map((product) => [String(product.id), product]))
  if (items.some(({ productId }) => productsById.get(productId)?.status !== 'available')) {
    throw new ReservationError(409, NOT_AVAILABLE_MESSAGE)
  }
}

export async function handleReservationRequest(request, env, origin, url, fetchImpl = fetch) {
  if (!env.DB) return json({ error: 'O armazenamento de reservas ainda não está configurado.' }, 503, origin)
  try {
    const customerId = getCustomerId(request)
    const now = Date.now()

    if (url.pathname === RESERVATION_STATUS_PATH && request.method === 'GET') {
      const productIds = (url.searchParams.get('productIds') ?? '').split(',').filter(Boolean)
      if (productIds.length > MAX_RESERVATION_PRODUCT_IDS) throw new ReservationError(400, 'Lista de bolsas inválida.')
      if (productIds.length) {
        const products = await getAvailableProducts(env, fetchImpl)
        const productsById = new Map(products.map((product) => [String(product.id), product]))
        await releaseUnavailableReservations(env.DB, productIds.filter((productId) => (
          productsById.get(productId)?.status !== 'available'
        )))
      }
      const reservations = await getReservationStatuses(env.DB, productIds, customerId, now)
      return json({ serverNow: now, reservations }, 200, origin)
    }

    if (url.pathname === RESERVATION_VALIDATE_PATH && request.method === 'POST') {
      const body = await readJson(request)
      const items = validateItems(body?.items)
      const products = await getAvailableProducts(env, fetchImpl)
      const productsById = new Map(products.map((product) => [String(product.id), product]))
      await releaseUnavailableReservations(env.DB, items
        .filter(({ productId }) => productsById.get(productId)?.status !== 'available')
        .map(({ productId }) => productId))
      assertProductsAvailable(items, products)
      if (!await validateCustomerReservations(env.DB, items, customerId, now)) {
        throw new ReservationError(409, NOT_RESERVED_MESSAGE)
      }
      return json({ valid: true, serverNow: now }, 200, origin)
    }

    if (url.pathname === RESERVATION_CHECKOUT_PATH && request.method === 'POST') {
      const body = await readJson(request)
      const items = validateItems(body?.items)
      const graceMinutes = parsePositiveInteger(env.CHECKOUT_GRACE_MINUTES ?? '30')
      if (!graceMinutes) throw new ReservationError(503, 'A configuração da reserva de checkout está incompleta.')
      const products = await getAvailableProducts(env, fetchImpl)
      const productsById = new Map(products.map((product) => [String(product.id), product]))
      await releaseUnavailableReservations(env.DB, items
        .filter(({ productId }) => productsById.get(productId)?.status !== 'available')
        .map(({ productId }) => productId))
      assertProductsAvailable(items, products)
      const reservations = await extendCheckoutReservations(env.DB, items, customerId, now, graceMinutes)
      return json({ serverNow: now, reservations }, 200, origin)
    }

    if (url.pathname === RESERVATIONS_PATH && request.method === 'POST') {
      const body = await readJson(request)
      const items = validateItems([{ productId: body?.productId, quantity: body?.quantity }])
      const products = await getAvailableProducts(env, fetchImpl)
      assertProductsAvailable(items, products)

      const reservationMinutes = parsePositiveInteger(env.RESERVATION_MINUTES)
      const maxPerCustomer = parsePositiveInteger(env.MAX_RESERVATIONS_PER_CUSTOMER)
      const maxPerIp = parsePositiveInteger(env.MAX_RESERVATIONS_PER_IP)
      if (!reservationMinutes || !maxPerCustomer || !maxPerIp) {
        throw new ReservationError(503, 'A configuração das reservas está incompleta.')
      }

      const ipHash = await hashClientIp(request.headers.get('CF-Connecting-IP') ?? 'unknown')
      const result = await reserveBag(env.DB, {
        productId: items[0].productId,
        customerId,
        ipHash,
        now,
        reservationMinutes,
        maxPerCustomer,
        maxPerIp,
      })
      if (result.kind === 'conflict') throw new ReservationError(409, RESERVED_BY_OTHER_MESSAGE)
      if (result.kind === 'limit') throw new ReservationError(429, RESERVATION_LIMIT_MESSAGE)
      return json({
        productId: result.reservation.productId,
        expiresAt: result.reservation.expiresAt,
        serverNow: now,
      }, result.existing ? 200 : 201, origin)
    }

    const releaseMatch = new RegExp(`^${RESERVATIONS_PATH}/([^/]+)$`).exec(url.pathname)
    if (releaseMatch && request.method === 'DELETE') {
      let productId
      try {
        productId = decodeURIComponent(releaseMatch[1])
      } catch {
        throw new ReservationError(400, 'Identificador da bolsa inválido.')
      }
      if (!productId) throw new ReservationError(400, 'Identificador da bolsa inválido.')
      const released = await releaseBag(env.DB, productId, customerId, now)
      return json({ released, serverNow: now }, 200, origin)
    }

    return json({ error: 'Não encontrado.' }, 404, origin)
  } catch (error) {
    if (error instanceof ReservationError) return json({ error: error.message }, error.status, origin)
    console.error('Reservation API error:')
    return json({ error: 'Não foi possível atualizar as reservas.' }, 503, origin)
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    const origin = request.headers.get('Origin')
    const isReservationPath = url.pathname === RESERVATIONS_PATH || url.pathname.startsWith(`${RESERVATIONS_PATH}/`)

    if ((url.pathname === QUOTE_PATH || isReservationPath) && request.method === 'OPTIONS') {
      if (!isAllowedOrigin(origin, env)) return new Response(null, { status: 403 })
      return new Response(null, { status: 204, headers: corsHeaders(origin) })
    }

    if (origin && !isAllowedOrigin(origin, env) && (url.pathname === QUOTE_PATH || isReservationPath)) {
      return new Response(null, { status: 403 })
    }

    if (url.pathname === QUOTE_PATH) return handleShippingQuote(request, env)
    if (isReservationPath) return handleReservationRequest(request, env, origin, url)
    return new Response('Não encontrado.', { status: 404 })
  },
}
