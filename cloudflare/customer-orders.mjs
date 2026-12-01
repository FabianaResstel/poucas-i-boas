import { restoreOrderReservations, releaseOrderReservations } from './reservations.mjs'
import { cardLinkHelp, getInternalOrdersEndpoint, getPaymentsMode, getPixSettings, getStoreWhatsapp } from './orders.mjs'
import { buildPixInstructions } from '../src/data/pix.js'
import { constantTimeHexEqual, hashCustomerAccessToken } from './customer-access.mjs'
import { expireStripeCheckoutSession, retrieveStripeCheckoutSession } from './stripe.mjs'

const ORDER_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function response(data, status = 200, origin) {
  return Response.json(data, {
    status,
    headers: {
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      ...(origin ? {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Authorization, Content-Type',
        'Access-Control-Max-Age': '86400',
        Vary: 'Origin',
      } : {}),
    },
  })
}

function accessToken(request) {
  const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.get('Authorization') ?? '')
  return match?.[1] ?? ''
}

async function fetchStoredOrder(env, orderId, fetchImpl) {
  const endpoint = getInternalOrdersEndpoint(env)
  endpoint.searchParams.set('orderId', orderId)
  const result = await fetchImpl(endpoint, {
    method: 'GET',
    headers: { 'X-Worker-Secret': env.WORKER_SHARED_SECRET },
    signal: AbortSignal.timeout(8000),
  })
  if (result.status === 404) return null
  if (!result.ok) throw new Error('Order lookup failed')
  return (await result.json().catch(() => null))?.order ?? null
}

async function authorizedOrder(request, env, orderId, fetchImpl) {
  let order
  try {
    order = await fetchStoredOrder(env, orderId, fetchImpl)
  } catch {
    return { error: true }
  }
  const token = accessToken(request)
  if (!order || !token || typeof order.customerAccessTokenHash !== 'string') {
    return { error: true }
  }
  const suppliedHash = await hashCustomerAccessToken(token)
  if (!constantTimeHexEqual(suppliedHash, order.customerAccessTokenHash)) {
    return { error: true }
  }
  return { order }
}

function customerSafeOrder(order) {
  return {
    orderId: order.id,
    orderNumber: order.orderNumber,
    paymentStatus: order.paymentStatus,
    orderStatus: order.orderStatus,
    items: (order.items ?? []).map((item) => ({ name: item.name, unitPriceCents: item.unitPriceCents })),
    bagsSubtotalCents: order.bagsSubtotalCents,
    shippingAmountCents: order.shippingAmountCents,
    pixDiscountCents: order.pixDiscountCents,
    totalCents: order.totalCents,
    paymentMethod: order.paymentMethod,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
    paymentExpiresAt: order.paymentExpiresAt,
    reservationExpiresAt: order.reservationExpiresAt,
  }
}

function customerOrderId(pathname) {
  const match = /^\/api\/orders\/([^/]+)\/(status|cancel)$/.exec(pathname)
  if (!match) return null
  let orderId
  try {
    orderId = decodeURIComponent(match[1])
  } catch {
    return null
  }
  return ORDER_ID_PATTERN.test(orderId) ? { orderId, action: match[2] } : null
}

async function patchOrder(env, body, fetchImpl) {
  const endpoint = getInternalOrdersEndpoint(env)
  const result = await fetchImpl(endpoint, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', 'X-Worker-Secret': env.WORKER_SHARED_SECRET },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  })
  return { status: result.status, data: await result.json().catch(() => null) }
}

export async function handleCustomerOrderRequest(request, env, origin, url, {
  fetchImpl = fetch,
} = {}) {
  const route = customerOrderId(url.pathname)
  if (!route) return response({ error: 'Pedido não encontrado.' }, 404, origin)
  if (!['GET', 'POST'].includes(request.method) || (route.action === 'status' && request.method !== 'GET')
    || (route.action === 'cancel' && request.method !== 'POST')) {
    return response({ error: 'Método não permitido.' }, 405, origin)
  }
  if (getPaymentsMode(env) === 'off') {
    return response({ error: 'A consulta de pagamentos está temporariamente indisponível.' }, 503, origin)
  }
  if (!env.DB || !env.WORKER_SHARED_SECRET) {
    return response({ error: 'A consulta de pedidos não está disponível agora.' }, 503, origin)
  }

  const { order, error } = await authorizedOrder(request, env, route.orderId, fetchImpl)
  if (error) return response({ error: 'Pedido não encontrado.' }, 404, origin)
  if (route.action === 'status') {
    const safeOrder = customerSafeOrder(order)
    // While a Pix order waits for payment, include its public Pix instructions so any device can pay.
    if (order.paymentMethod === 'pix' && order.paymentStatus === 'aguardando_pix') {
      try {
        safeOrder.pix = buildPixInstructions({ settings: await getPixSettings(env, fetchImpl), order: safeOrder })
      } catch {
        safeOrder.pix = null
      }
    }
    // 5K: while a card link order waits, add the "Não recebeu o link?" WhatsApp help link (never Pix data).
    if (order.paymentMethod === 'card_link' && order.paymentStatus === 'aguardando_link_cartao') {
      try {
        safeOrder.cardLink = cardLinkHelp({ sellerWhatsapp: await getStoreWhatsapp(env, fetchImpl), order: safeOrder })
      } catch {
        safeOrder.cardLink = null
      }
    }
    return response({ order: safeOrder }, 200, origin)
  }

  if (order.paymentMethod !== 'card') return response({ error: 'Este pedido não permite cancelamento por cartão.' }, 409, origin)
  if (order.paymentStatus === 'pago') return response({ paymentStatus: 'pago', paid: true }, 200, origin)
  if (order.paymentStatus === 'cancelado') {
    await restoreOrderReservations(env.DB, order.id, order.items.map((item) => item.productId))
    return response({ paymentStatus: 'cancelado', canceled: true }, 200, origin)
  }
  if (order.paymentStatus === 'expirado') return response({ paymentStatus: 'expirado', expired: true }, 200, origin)
  if (!order.stripeSessionId) return response({ error: 'Não foi possível concluir o cancelamento agora.' }, 503, origin)

  let session
  try {
    session = await retrieveStripeCheckoutSession({ sessionId: order.stripeSessionId, env, fetchImpl })
  } catch {
    return response({ error: 'Não foi possível verificar o pagamento agora. Tente novamente.' }, 503, origin)
  }
  if (!session || session.id !== order.stripeSessionId) {
    return response({ error: 'Não foi possível verificar o pagamento agora. Tente novamente.' }, 503, origin)
  }
  if (session.payment_status === 'paid') return response({ paymentStatus: 'confirmando_pagamento', paid: false }, 200, origin)
  if (session.status === 'complete') return response({ paymentStatus: 'confirmando_pagamento', paid: false }, 200, origin)

  if (session.status === 'expired') {
    let expired
    try {
      expired = await patchOrder(env, { action: 'expire', orderId: order.id }, fetchImpl)
    } catch {
      return response({ error: 'Não foi possível atualizar o pedido agora. Tente novamente.' }, 503, origin)
    }
    if (expired.status >= 500) return response({ error: 'Não foi possível atualizar o pedido agora. Tente novamente.' }, 503, origin)
    await releaseOrderReservations(env.DB, order.id, order.items.map((item) => item.productId))
    return response({ paymentStatus: 'expirado', expired: true }, 200, origin)
  }

  let expiredSession
  try {
    expiredSession = await expireStripeCheckoutSession({ sessionId: order.stripeSessionId, env, fetchImpl })
  } catch {
    try {
      const latest = await retrieveStripeCheckoutSession({ sessionId: order.stripeSessionId, env, fetchImpl })
      if (latest?.payment_status === 'paid' || latest?.status === 'complete') {
        return response({ paymentStatus: 'confirmando_pagamento', paid: false }, 200, origin)
      }
    } catch {
      // Keep the claim; the customer can retry safely.
    }
    return response({ error: 'Não foi possível cancelar a sessão agora. Tente novamente.' }, 503, origin)
  }
  if (expiredSession?.payment_status === 'paid' || expiredSession?.status === 'complete') {
    return response({ paymentStatus: 'confirmando_pagamento', paid: false }, 200, origin)
  }

  let cancelled
  try {
    cancelled = await patchOrder(env, { action: 'cancel', orderId: order.id }, fetchImpl)
  } catch {
    return response({ error: 'Não foi possível atualizar o pedido agora. Tente novamente.' }, 503, origin)
  }
  if (cancelled.status === 409) {
    const latest = await fetchStoredOrder(env, order.id, fetchImpl).catch(() => null)
    if (latest?.paymentStatus === 'pago') return response({ paymentStatus: 'pago', paid: true }, 200, origin)
    if (latest?.paymentStatus === 'cancelado') {
      await restoreOrderReservations(env.DB, order.id, order.items.map((item) => item.productId))
      return response({ paymentStatus: 'cancelado', canceled: true }, 200, origin)
    }
  }
  if (cancelled.status >= 400 || cancelled.data?.order?.id !== order.id) {
    return response({ error: 'Não foi possível atualizar o pedido agora. Tente novamente.' }, 503, origin)
  }
  await restoreOrderReservations(env.DB, order.id, order.items.map((item) => item.productId))
  return response({ paymentStatus: 'cancelado', canceled: true }, 200, origin)
}
