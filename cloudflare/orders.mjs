import {
  claimReservationsForOrder,
  extendCardReservationClaim,
  rollbackOrderReservationClaim,
  restoreOrderReservations,
  validateReservationItems,
  validateReservationsForCustomer,
  ReservationError,
} from './reservations.mjs'
import { handleShippingQuote } from './shipping-quote.mjs'
import {
  assertStripeConfiguration,
  createStripeCheckoutSession as createStripeSession,
  expireStripeCheckoutSession,
} from './stripe.mjs'
import { createCustomerAccessToken, hashCustomerAccessToken } from './customer-access.mjs'
import { buildPixInstructions } from '../src/data/pix.js'
import { buildCardLinkRequestUrl } from '../src/data/card-link.js'
import { cepToUf } from '../src/data/cep-uf.js'

// Local dev pages allowed to call `wrangler dev` (Vite alone, or Netlify Dev). Never set in production.
export const LOCAL_DEV_ORIGINS = ['http://localhost:5173', 'http://localhost:8889']
const ORDER_PATH = '/api/orders'
const PAYMENTS_MODE_PATH = '/api/payments/mode'
const CUSTOMER_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const MAX_ORDER_BODY_BYTES = 32 * 1024
const PIX_PAYMENT_WINDOW_MS = 2 * 60 * 60 * 1000
const PIX_RESERVATION_HOLD_MS = 24 * 60 * 60 * 1000
const CARD_SESSION_TTL_SECONDS = 120 * 60
const CARD_RESERVATION_GRACE_MS = 5 * 60 * 1000
// 5K: manual card link. The seller sends the PagBank/Ton link by hand, so the customer
// gets the full 24h hold to pay (no 2-hour window).
const CARD_LINK_PAYMENT_WINDOW_MS = 24 * 60 * 60 * 1000
const CARD_LINK_RESERVATION_HOLD_MS = 24 * 60 * 60 * 1000
// 5K: Stripe card checkout (5F) stays in the code but is switched off: the Worker refuses `card`.
export const STRIPE_CARD_ENABLED = false
const WAITING_STATUS_BY_METHOD = {
  pix: 'aguardando_pix',
  card: 'aguardando_cartao',
  card_link: 'aguardando_link_cartao',
}
const CARD_LINK_UNAVAILABLE = 'O cartão em até 3x não está disponível agora. Você pode pagar com Pix.'

export class OrderError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

function responseHeaders(origin) {
  return {
    ...(origin ? {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Customer-ID',
      'Access-Control-Max-Age': '86400',
      'Vary': 'Origin',
    } : {}),
    'Cache-Control': 'no-store',
  }
}

function json(data, status = 200, origin) {
  return Response.json(data, { status, headers: responseHeaders(origin) })
}

export function getPaymentsMode(env) {
  return ['test', 'live'].includes(env.PAYMENTS_MODE) ? env.PAYMENTS_MODE : 'off'
}

export function isLocalWorkerRuntime(env) {
  return LOCAL_DEV_ORIGINS.includes(env.LOCAL_DEV_ORIGIN) || env.MARK_SOLD_MODE === 'dry-run'
}

export function getInternalOrdersEndpoint(env) {
  const base = env.NETLIFY_ORDERS_BASE_URL ?? env.NETLIFY_BASE_URL
  let baseUrl
  try {
    baseUrl = new URL(base)
  } catch {
    throw new OrderError(503, 'A API local de pedidos não está configurada.')
  }

  const localRuntime = isLocalWorkerRuntime(env)
  const isLocalHost = ['localhost', '127.0.0.1', '::1'].includes(baseUrl.hostname)
  if ((localRuntime && !isLocalHost) || (!localRuntime && baseUrl.protocol !== 'https:')) {
    throw new OrderError(503, 'Destino de gravação de pedidos não permitido.')
  }
  if (localRuntime && !['http:', 'https:'].includes(baseUrl.protocol)) {
    throw new OrderError(503, 'Destino de gravação de pedidos não permitido.')
  }
  return new URL('/api/internal/orders', baseUrl)
}

export async function sendInternalWrite(env, payload, {
  fetchImpl = fetch,
  writeType = 'order',
} = {}) {
  if (writeType === 'mark-sold' && env.MARK_SOLD_MODE === 'dry-run') {
    return { dryRun: true, status: 200, data: { dryRun: true } }
  }
  return requestInternalOrders(env, { method: 'POST', payload, fetchImpl })
}

export async function requestInternalOrders(env, {
  method = 'POST',
  payload,
  orderId,
  fetchImpl = fetch,
} = {}) {
  if (!env.WORKER_SHARED_SECRET) throw new OrderError(503, 'A autenticação interna não está configurada.')
  const endpoint = getInternalOrdersEndpoint(env)
  if (method === 'GET') {
    if (typeof orderId !== 'string' || !orderId) throw new OrderError(400, 'Pedido inválido.')
    endpoint.searchParams.set('orderId', orderId)
  }
  let response
  try {
    response = await fetchImpl(endpoint, {
      method,
      headers: {
        ...(payload ? { 'Content-Type': 'application/json' } : {}),
        'X-Worker-Secret': env.WORKER_SHARED_SECRET,
      },
      ...(payload ? { body: JSON.stringify(payload) } : {}),
      signal: AbortSignal.timeout(8000),
    })
  } catch {
    throw new OrderError(503, 'Não foi possível sincronizar o pedido agora.')
  }
  if (!response.ok) throw new OrderError(503, 'Não foi possível sincronizar o pedido agora.')
  const data = await response.json().catch(() => null)
  if (!data) throw new OrderError(503, 'Não foi possível sincronizar o pedido agora.')
  return { status: response.status, data }
}

function validAddress(address) {
  if (!address || typeof address !== 'object' || Array.isArray(address)) return false
  return ['street', 'number', 'neighborhood', 'city', 'state', 'postalCode'].every((field) => (
    typeof address[field] === 'string' && address[field].trim().length > 0
  ))
}

function validateCustomer(body) {
  if (typeof body.customerName !== 'string' || !body.customerName.trim() || body.customerName.length > 200) {
    throw new OrderError(400, 'Informe o nome para o pedido.')
  }
  if (typeof body.customerEmail !== 'string'
    || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.customerEmail)
    || body.customerEmail.length > 320) {
    throw new OrderError(400, 'Informe um e-mail válido.')
  }
  if (typeof body.customerPhone !== 'string' || !body.customerPhone.trim() || body.customerPhone.length > 40) {
    throw new OrderError(400, 'Informe um telefone válido.')
  }
  if (!validAddress(body.shippingAddress)) throw new OrderError(400, 'Confira o endereço de entrega.')
}

function validateOrderId(orderId) {
  if (orderId == null) return crypto.randomUUID()
  if (typeof orderId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(orderId)) {
    throw new OrderError(400, 'Identificador do pedido inválido.')
  }
  return orderId
}

function reaisToCents(value) {
  const input = typeof value === 'number' && Number.isFinite(value) ? String(value) : value
  if (typeof input !== 'string' || !/^\d+(?:\.\d{1,2})?$/.test(input)) {
    throw new OrderError(422, 'Não foi possível calcular o valor do pedido.')
  }
  const [reais, centavos = ''] = input.split('.')
  const result = Number(reais) * 100 + Number(centavos.padEnd(2, '0'))
  if (!Number.isSafeInteger(result)) throw new OrderError(422, 'Não foi possível calcular o valor do pedido.')
  return result
}

async function getProducts(env, fetchImpl) {
  let baseUrl
  try {
    baseUrl = new URL(env.NETLIFY_BASE_URL)
  } catch {
    throw new OrderError(503, 'Não foi possível verificar a disponibilidade agora.')
  }
  if (baseUrl.protocol !== 'https:') throw new OrderError(503, 'Não foi possível verificar a disponibilidade agora.')
  let response
  try {
    response = await fetchImpl(new URL('/api/products', baseUrl), { signal: AbortSignal.timeout(8000) })
  } catch {
    throw new OrderError(503, 'Não foi possível verificar a disponibilidade agora.')
  }
  if (!response.ok) throw new OrderError(503, 'Não foi possível verificar a disponibilidade agora.')
  const products = await response.json().catch(() => null)
  if (!Array.isArray(products)) throw new OrderError(503, 'Não foi possível verificar a disponibilidade agora.')
  return products
}

async function validateReservations(items, customerId, env, fetchImpl, now) {
  const products = await getProducts(env, fetchImpl)
  await validateReservationsForCustomer(env.DB, items, customerId, products, now)
  return products
}

function parseQuoteItems(items) {
  try {
    validateReservationItems(items)
  } catch (error) {
    throw new OrderError(error.status ?? 400, error.message)
  }
  if (items.length > 20) {
    throw new OrderError(400, 'Lista de bolsas inválida.')
  }
  return items.map(({ productId }) => ({ productId, quantity: 1 }))
}

async function getServerShippingQuote({ body, items, customerId, env, origin, url, fetchImpl }) {
  const cep = String(body.cep ?? body.shippingAddress?.postalCode ?? '').replace(/\D/g, '')
  if (!/^\d{8}$/.test(cep)) throw new OrderError(400, 'Informe um CEP válido para o envio.')
  if (typeof body.shippingOption !== 'string' || !['pac', 'sedex'].includes(body.shippingOption.toLowerCase())) {
    throw new OrderError(400, 'Escolha uma opção de envio válida.')
  }

  const quoteRequest = new Request(new URL('/api/shipping/quote', url), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Customer-ID': customerId,
      ...(origin ? { Origin: origin } : {}),
    },
    body: JSON.stringify({ cep, items }),
  })
  const quoteResponse = await handleShippingQuote(quoteRequest, env, { fetchImpl })
  if (!quoteResponse.ok) {
    const data = await quoteResponse.json().catch(() => null)
    throw new OrderError(quoteResponse.status, data?.error || 'Não foi possível calcular o frete agora.')
  }
  const options = await quoteResponse.json()
  const option = options.find(({ service }) => service.toLowerCase() === body.shippingOption.toLowerCase())
  if (!option) throw new OrderError(409, 'A opção de envio escolhida não está mais disponível.')
  return {
    cep,
    service: option.service,
    amountCents: reaisToCents(option.price),
  }
}

function buildOrder({ body, products, items, shipping, paymentMethod, orderId, now, cardExpiresAtSeconds }) {
  const productsById = new Map(products.map((product) => [String(product.id), product]))
  const orderItems = items.map(({ productId }) => {
    const product = productsById.get(productId)
    if (!product || product.status !== 'available') {
      throw new OrderError(409, 'Uma ou mais bolsas não estão disponíveis no momento.')
    }
    return {
      productId,
      name: String(product.name),
      image: typeof product.image === 'string' ? product.image : '',
      unitPriceCents: reaisToCents(product.price),
    }
  })
  // 5K-4b: the address state must be the state of the CEP used for the frete.
  const cepUf = cepToUf(shipping.cep)
  if (!cepUf || String(body.shippingAddress.state).trim().toUpperCase() !== cepUf) {
    throw new OrderError(400, 'O estado do endereço não confere com o CEP.')
  }
  const bagsSubtotalCents = orderItems.reduce((total, item) => total + item.unitPriceCents, 0)
  if (!Number.isSafeInteger(bagsSubtotalCents)) throw new OrderError(422, 'Não foi possível calcular o valor do pedido.')
  const pixDiscountCents = paymentMethod === 'pix' ? Math.floor((bagsSubtotalCents + 5) / 10) : 0
  const totalCents = bagsSubtotalCents - pixDiscountCents + shipping.amountCents
  if (!Number.isSafeInteger(totalCents) || totalCents < 0) throw new OrderError(422, 'Não foi possível calcular o valor do pedido.')

  const cardExpiresAtMs = Number.isSafeInteger(cardExpiresAtSeconds) ? cardExpiresAtSeconds * 1000 : null
  const reservationExpiresAt = new Date({
    card: cardExpiresAtMs + CARD_RESERVATION_GRACE_MS,
    pix: now + PIX_RESERVATION_HOLD_MS,
    card_link: now + CARD_LINK_RESERVATION_HOLD_MS,
  }[paymentMethod]).toISOString()
  const paymentExpiresAt = new Date({
    card: cardExpiresAtMs,
    pix: now + PIX_PAYMENT_WINDOW_MS,
    card_link: now + CARD_LINK_PAYMENT_WINDOW_MS,
  }[paymentMethod]).toISOString()
  return {
    id: orderId,
    customerName: body.customerName.trim(),
    customerEmail: body.customerEmail.trim(),
    customerPhone: body.customerPhone.trim(),
    shippingAddress: {
      ...body.shippingAddress,
      state: cepUf,
      postalCode: shipping.cep,
    },
    shippingOption: shipping.service,
    shippingAmountCents: shipping.amountCents,
    bagsSubtotalCents,
    pixDiscountCents,
    totalCents,
    paymentMethod,
    paymentStatus: WAITING_STATUS_BY_METHOD[paymentMethod],
    orderStatus: 'Aguardando pagamento',
    items: orderItems,
    paymentExpiresAt,
    reservationExpiresAt,
  }
}

export async function getPixSettings(env, fetchImpl) {
  let baseUrl
  try {
    baseUrl = new URL(env.NETLIFY_ORDERS_BASE_URL ?? env.NETLIFY_BASE_URL)
  } catch {
    throw new OrderError(503, 'As instruções do Pix não estão disponíveis agora.')
  }
  let response
  try {
    response = await fetchImpl(new URL('/api/settings', baseUrl), {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(8000),
    })
  } catch {
    throw new OrderError(503, 'As instruções do Pix não estão disponíveis agora.')
  }
  const settings = response.ok ? await response.json().catch(() => null) : null
  if (typeof settings?.pixKey !== 'string' || !settings.pixKey.trim()
    || typeof settings.pixRecipient !== 'string' || !settings.pixRecipient.trim()
    || typeof settings.pixCity !== 'string' || !settings.pixCity.trim()
    || typeof settings.sellerWhatsapp !== 'string' || !settings.sellerWhatsapp.trim()) {
    throw new OrderError(503, 'As instruções do Pix não estão disponíveis agora.')
  }
  return {
    key: settings.pixKey.trim(),
    merchantName: settings.pixRecipient.trim(),
    city: settings.pixCity.trim(),
    sellerWhatsapp: settings.sellerWhatsapp.trim(),
  }
}

// 5K: reads the public store settings for the card link. Needs only the store WhatsApp
// (no Pix key). Any problem fails closed for the card link; Pix is not affected.
async function readStoreSettings(env, fetchImpl) {
  let baseUrl
  try {
    baseUrl = new URL(env.NETLIFY_ORDERS_BASE_URL ?? env.NETLIFY_BASE_URL)
  } catch {
    throw new OrderError(503, CARD_LINK_UNAVAILABLE)
  }
  let response
  try {
    response = await fetchImpl(new URL('/api/settings', baseUrl), {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(8000),
    })
  } catch {
    throw new OrderError(503, CARD_LINK_UNAVAILABLE)
  }
  const settings = response.ok ? await response.json().catch(() => null) : null
  if (!settings || typeof settings !== 'object') throw new OrderError(503, CARD_LINK_UNAVAILABLE)
  return settings
}

function storeWhatsappFrom(settings) {
  const sellerWhatsapp = typeof settings.sellerWhatsapp === 'string' ? settings.sellerWhatsapp.trim() : ''
  if (!sellerWhatsapp.replace(/\D/g, '')) throw new OrderError(503, CARD_LINK_UNAVAILABLE)
  return sellerWhatsapp
}

export async function getStoreWhatsapp(env, fetchImpl) {
  return storeWhatsappFrom(await readStoreSettings(env, fetchImpl))
}

// Store WhatsApp + minimum order total for "Cartão em até 3x" (card_link_min_cents, 0 = no minimum).
export async function getCardLinkSettings(env, fetchImpl) {
  const settings = await readStoreSettings(env, fetchImpl)
  const sellerWhatsapp = storeWhatsappFrom(settings)
  const minCents = settings.cardLinkMinCents
  if (!Number.isSafeInteger(minCents) || minCents < 0) throw new OrderError(503, CARD_LINK_UNAVAILABLE)
  return { sellerWhatsapp, minCents }
}

function formatBrl(cents) {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(cents / 100)
}

export function cardLinkHelp({ sellerWhatsapp, order }) {
  return {
    whatsappUrl: buildCardLinkRequestUrl({
      sellerWhatsapp,
      orderNumber: order.orderNumber,
      itemNames: (order.items ?? []).map((item) => item.name),
      totalCents: order.totalCents,
    }),
  }
}

export async function createStripeCheckoutSession({ order, env, origin, expiresAtSeconds, fetchImpl = fetch }) {
  return createStripeSession({ order, env, origin, expiresAtSeconds, fetchImpl })
}

async function createCardOrder({ order, items, customerId, customerAccessToken, env, origin, now, fetchImpl, createCardSession }) {
  const paymentExpiresAt = new Date(order.paymentExpiresAt).getTime()
  const reservationExpiresAt = paymentExpiresAt + CARD_RESERVATION_GRACE_MS
  const claim = await claimReservationsForOrder(env.DB, {
    productIds: items.map((item) => item.productId),
    customerId,
    orderId: order.id,
    paymentMethod: 'card',
    now,
    expiresAt: reservationExpiresAt,
  })
  if (!claim.claimed) throw new OrderError(409, 'Uma ou mais bolsas não estão reservadas por este navegador.')

  let storedOrder = false
  let session = null
  try {
    const stored = await sendInternalWrite(env, { action: 'create', order }, { fetchImpl })
    if (!stored.data?.order?.id) throw new OrderError(503, 'Não foi possível salvar o pedido agora.')
    storedOrder = true

    const result = await requestInternalOrders(env, { method: 'GET', orderId: order.id, fetchImpl })
    const savedOrder = result.data?.order
    if (!savedOrder || savedOrder.id !== order.id || savedOrder.paymentMethod !== 'card'
      || savedOrder.paymentStatus !== 'aguardando_cartao') {
      throw new OrderError(409, 'O pedido não está disponível para checkout com cartão.')
    }
    const expiresAtSeconds = Math.floor(paymentExpiresAt / 1000)
    session = await createCardSession({ order: savedOrder, env, origin, expiresAtSeconds, fetchImpl })
    if (!Number.isSafeInteger(session?.expires_at) || session.expires_at !== expiresAtSeconds) {
      throw new OrderError(503, 'O provedor não confirmou a validade do checkout.')
    }

    const actualReservationExpiry = session.expires_at * 1000 + CARD_RESERVATION_GRACE_MS
    await extendCardReservationClaim(env.DB, { orderId: order.id, expiresAt: actualReservationExpiry })
    const paymentExpiry = new Date(session.expires_at * 1000).toISOString()
    const updated = await requestInternalOrders(env, {
      method: 'PATCH',
      payload: {
        action: 'checkout_session',
        orderId: order.id,
        stripeSessionId: session.id,
        paymentExpiresAt: paymentExpiry,
        reservationExpiresAt: new Date(actualReservationExpiry).toISOString(),
      },
      fetchImpl,
    })
    if (updated.data?.order?.id !== order.id) throw new OrderError(503, 'Não foi possível salvar a sessão do cartão.')
    return json({
      orderId: order.id,
      orderNumber: savedOrder.orderNumber,
      paymentMethod: 'card',
      paymentStatus: 'aguardando_cartao',
      customerAccessToken,
      checkoutUrl: session.url,
      paymentExpiresAt: paymentExpiry,
      reservationExpiresAt: new Date(actualReservationExpiry).toISOString(),
    }, stored.status === 201 ? 201 : 200, origin)
  } catch (error) {
    if (session?.id) {
      try {
        await expireStripeCheckoutSession({ sessionId: session.id, env, fetchImpl })
      } catch {
        // Keep the pending claim until expiry reconciliation if Stripe is unreachable.
      }
    }
    if (storedOrder) {
      try {
        await requestInternalOrders(env, {
          method: 'PATCH',
          payload: { action: 'cancel', orderId: order.id },
          fetchImpl,
        })
      } catch {
        // The idempotent card status is reconciled by the expiry hook.
      }
    }
    if (!claim.alreadyClaimed) await rollbackOrderReservationClaim(env.DB, order.id, customerId)
    throw error
  }
}

export async function handleCreateOrder(request, env, origin, url, {
  fetchImpl = fetch,
  now = Date.now(),
  validateRequest = validateReservations,
  quoteShipping = getServerShippingQuote,
  createCardSession = createStripeCheckoutSession,
  stripeCardEnabled = STRIPE_CARD_ENABLED,
} = {}) {
  if (request.method !== 'POST') return json({ error: 'Método não permitido.' }, 405, origin)
  if (getPaymentsMode(env) === 'off') return json({ error: 'A finalização de pedidos está temporariamente indisponível.' }, 503, origin)
  if (!env.DB) return json({ error: 'O armazenamento de reservas ainda não está configurado.' }, 503, origin)
  if (!env.WORKER_SHARED_SECRET) return json({ error: 'A autenticação interna não está configurada.' }, 503, origin)
  const customerId = request.headers.get('X-Customer-ID') ?? ''
  if (!CUSTOMER_ID_PATTERN.test(customerId)) return json({ error: 'Identificador de navegador inválido.' }, 400, origin)
  const contentLength = Number(request.headers.get('Content-Length') ?? 0)
  if (contentLength > MAX_ORDER_BODY_BYTES) return json({ error: 'O pedido enviado é muito grande.' }, 413, origin)

  let body
  try {
    body = await request.json()
  } catch {
    return json({ error: 'O conteúdo enviado não é um JSON válido.' }, 400, origin)
  }
  try {
    validateCustomer(body)
    const items = parseQuoteItems(body.items)
    const paymentMethod = body.paymentMethod
    const acceptedMethods = stripeCardEnabled ? ['pix', 'card_link', 'card'] : ['pix', 'card_link']
    if (!acceptedMethods.includes(paymentMethod)) throw new OrderError(400, 'Escolha uma forma de pagamento válida.')
    if (paymentMethod === 'card') assertStripeConfiguration(env)
    const orderId = validateOrderId(body.orderId)

    const products = await validateRequest(items, customerId, env, fetchImpl, now)
    const shipping = await quoteShipping({ body, items, customerId, env, origin, url, fetchImpl })
    const pixSettings = paymentMethod === 'pix' ? await getPixSettings(env, fetchImpl) : null
    const cardLinkSettings = paymentMethod === 'card_link' ? await getCardLinkSettings(env, fetchImpl) : null
    const cardExpiresAtSeconds = paymentMethod === 'card' ? Math.floor(now / 1000) + CARD_SESSION_TTL_SECONDS : null
    const customerAccessToken = createCustomerAccessToken()
    const order = {
      ...buildOrder({ body, products, items, shipping, paymentMethod, orderId, now, cardExpiresAtSeconds }),
      customerAccessTokenHash: await hashCustomerAccessToken(customerAccessToken),
    }

    if (paymentMethod === 'card_link' && order.totalCents < cardLinkSettings.minCents) {
      throw new OrderError(409, `O cartão em até 3x está disponível a partir de ${formatBrl(cardLinkSettings.minCents)}.`)
    }

    if (paymentMethod === 'card') {
      return await createCardOrder({ order, items, customerId, customerAccessToken, env, origin, now, fetchImpl, createCardSession })
    }

    const claim = await claimReservationsForOrder(env.DB, {
      productIds: items.map((item) => item.productId),
      customerId,
      orderId,
      // D1 `order_payment_method` only allows 'card' / 'pix' (migration 0003). A card_link
      // order is stored as 'pix' = "manual 24h hold": same cron/lazy expiry, never asks Stripe.
      // The real method (card_link) lives only in the Netlify order.
      paymentMethod: 'pix',
      now,
      expiresAt: now + (paymentMethod === 'card_link' ? CARD_LINK_RESERVATION_HOLD_MS : PIX_RESERVATION_HOLD_MS),
    })
    if (!claim.claimed) throw new OrderError(409, 'Uma ou mais bolsas não estão reservadas por este navegador.')

    try {
      const stored = await sendInternalWrite(env, { action: 'create', order }, { fetchImpl })
      if (!stored.data?.order?.id) throw new OrderError(503, 'Não foi possível salvar o pedido agora.')
      const publicOrder = { orderNumber: stored.data.order.orderNumber, items: order.items, totalCents: order.totalCents }
      return json({
        orderId: stored.data.order.id,
        orderNumber: stored.data.order.orderNumber,
        customerAccessToken,
        items: order.items.map(({ name, unitPriceCents }) => ({ name, unitPriceCents })),
        // Own card_link reply: never a `pix` field (no Pix key, QR or discount).
        ...(paymentMethod === 'card_link'
          ? { cardLink: cardLinkHelp({ sellerWhatsapp: cardLinkSettings.sellerWhatsapp, order: publicOrder }) }
          : { pix: buildPixInstructions({ settings: pixSettings, order: publicOrder }) }),
        paymentMethod: order.paymentMethod,
        paymentStatus: order.paymentStatus,
        bagsSubtotalCents: order.bagsSubtotalCents,
        pixDiscountCents: order.pixDiscountCents,
        shippingOption: order.shippingOption,
        shippingAmountCents: order.shippingAmountCents,
        totalCents: order.totalCents,
        paymentExpiresAt: order.paymentExpiresAt,
        reservationExpiresAt: order.reservationExpiresAt,
      }, stored.status === 201 ? 201 : 200, origin)
    } catch (error) {
      if (!claim.alreadyClaimed) await rollbackOrderReservationClaim(env.DB, orderId, customerId)
      throw error
    }
  } catch (error) {
    if (error instanceof OrderError || error instanceof ReservationError) {
      return json({ error: error.message }, error.status, origin)
    }
    return json({ error: 'Não foi possível criar o pedido agora.' }, 503, origin)
  }
}

export function handlePaymentsMode(request, origin, mode) {
  if (request.method !== 'GET') return json({ error: 'Método não permitido.' }, 405, origin)
  return json({ mode }, 200, origin)
}

export { ORDER_PATH, PAYMENTS_MODE_PATH }
