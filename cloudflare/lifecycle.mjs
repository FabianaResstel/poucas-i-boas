import {
  claimLatePixReservations,
  extendCardReservationClaim,
  releaseOrderReservations,
  restoreOrderReservations,
} from './reservations.mjs'
import { getInternalOrdersEndpoint, getPaymentsMode, OrderError } from './orders.mjs'
import { reconcileCardOrderWithStripe } from './stripe-webhook.mjs'

const LATE_PIX_CLAIM_MS = 5 * 60 * 1000
const CARD_EXPIRY_GRACE_MS = 5 * 60 * 1000

function orderGroups(rows) {
  const grouped = new Map()
  for (const row of rows) {
    if (!row.order_id) continue
    const group = grouped.get(row.order_id) ?? {
      orderId: row.order_id,
      paymentMethod: row.order_payment_method,
      productIds: [],
    }
    group.productIds.push(row.product_id)
    grouped.set(row.order_id, group)
  }
  return [...grouped.values()]
}

async function expiredOrderGroups(db, now) {
  const { results = [] } = await db.prepare(`
    SELECT product_id, order_id, order_payment_method
    FROM bag_reservations
    WHERE order_id IS NOT NULL AND expires_at_ms <= ?
    ORDER BY order_id, product_id
  `).bind(now).all()
  return orderGroups(results)
}

async function syncOrderPayment(env, orderId, action, fetchImpl) {
  const endpoint = getInternalOrdersEndpoint(env)
  if (!env.WORKER_SHARED_SECRET) throw new OrderError(503, 'Internal payment API is not configured.')
  const response = await fetchImpl(endpoint, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      'X-Worker-Secret': env.WORKER_SHARED_SECRET,
    },
    body: JSON.stringify({ action, orderId }),
    signal: AbortSignal.timeout(8000),
  })
  if (!response.ok) throw new OrderError(503, 'Could not synchronize the order status.')
  return response.json()
}

export async function runReservationLifecycle(env, {
  now = Date.now(),
  fetchImpl = fetch,
  reconcileCardOrder = reconcileCardOrderWithStripe,
} = {}) {
  if (!env.DB || getPaymentsMode(env) === 'off') {
    return { skipped: true, expiredPix: 0, reconciledCard: 0 }
  }

  let expiredPix = 0
  let reconciledCard = 0
  const groups = await expiredOrderGroups(env.DB, now)
  for (const group of groups) {
    // 'pix' = manual 24h hold: Pix orders and card_link (5K) orders, which D1 stores as 'pix'.
    if (group.paymentMethod === 'pix') {
      try {
        await syncOrderPayment(env, group.orderId, 'expire', fetchImpl)
        await releaseOrderReservations(env.DB, group.orderId, group.productIds)
        expiredPix += 1
      } catch {
        // Keep the claim so a later cron/read can retry synchronization.
      }
      continue
    }

    if (group.paymentMethod !== 'card') continue
    let state = 'unknown'
    try {
      state = await reconcileCardOrder({ orderId: group.orderId, env, fetchImpl })
    } catch {
      state = 'unknown'
    }
    if (state === 'paid') {
      try {
        await syncOrderPayment(env, group.orderId, 'mark_paid', fetchImpl)
        await releaseOrderReservations(env.DB, group.orderId, group.productIds)
        reconciledCard += 1
      } catch {
        // Leave the claim for the webhook/reconciliation retry.
      }
    } else if (state === 'expired') {
      try {
        await syncOrderPayment(env, group.orderId, 'expire', fetchImpl)
        await releaseOrderReservations(env.DB, group.orderId, group.productIds)
        reconciledCard += 1
      } catch {
        // Do not release until Stripe confirms expiry and Netlify sync succeeds.
      }
    } else if (state === 'canceled') {
      await restoreOrderReservations(env.DB, group.orderId, group.productIds)
      reconciledCard += 1
    }
    // 5F supplies the Stripe lookup. Unknown/in-flight states keep the claim.
  }

  return { skipped: false, expiredPix, reconciledCard }
}

export async function handleInternalReservationRelease(request, env) {
  if (request.method !== 'POST') return Response.json({ error: 'Method not allowed.' }, { status: 405 })
  if (!validWorkerSecret(request.headers.get('X-Worker-Secret'), env.WORKER_SHARED_SECRET)) {
    return Response.json({ error: 'Unauthorized.' }, { status: 401 })
  }
  let body
  try {
    body = await request.json()
  } catch {
    return Response.json({ error: 'Invalid request.' }, { status: 400 })
  }
  if (!Array.isArray(body?.productIds) || !body.productIds.length || body.productIds.length > 20
    || body.productIds.some((id) => typeof id !== 'string' || !id || id.length > 128)
    || (body.orderId != null && (typeof body.orderId !== 'string' || body.orderId.length > 128))
    || (body.action != null && !['release', 'keep'].includes(body.action))) {
    return Response.json({ error: 'Invalid reservation action.' }, { status: 400 })
  }
  if (!env.DB) return Response.json({ error: 'Reservation storage is unavailable.' }, { status: 503 })

  const ids = [...new Set(body.productIds)]
  if (body.action === 'keep') {
    if (!body.orderId) return Response.json({ error: 'Invalid reservation action.' }, { status: 400 })
    await restoreOrderReservations(env.DB, body.orderId, ids)
  } else if (body.orderId) {
    await releaseOrderReservations(env.DB, body.orderId, ids)
  } else {
    const placeholders = ids.map(() => '?').join(', ')
    await env.DB.prepare(`
      DELETE FROM bag_reservations
      WHERE order_id IS NULL AND product_id IN (${placeholders})
    `).bind(...ids).run()
  }
  return Response.json({ released: true }, { headers: { 'Cache-Control': 'no-store' } })
}

function validWorkerSecret(actual, expected) {
  if (typeof actual !== 'string' || !actual || typeof expected !== 'string' || !expected) return false
  const encode = (value) => new TextEncoder().encode(value)
  const left = encode(actual)
  const right = encode(expected)
  let mismatch = left.length ^ right.length
  const maxLength = Math.max(left.length, right.length)
  for (let index = 0; index < maxLength; index += 1) {
    mismatch |= (left[index % Math.max(left.length, 1)] ?? 0) ^ (right[index % Math.max(right.length, 1)] ?? 0)
  }
  return mismatch === 0
}

export async function handleLatePixCheck(request, env, {
  now = Date.now(),
  fetchImpl = fetch,
} = {}) {
  if (request.method !== 'POST') return Response.json({ error: 'Method not allowed.' }, { status: 405 })
  if (!validWorkerSecret(request.headers.get('X-Worker-Secret'), env.WORKER_SHARED_SECRET)) {
    return Response.json({ error: 'Unauthorized.' }, { status: 401 })
  }
  let body
  try {
    body = await request.json()
  } catch {
    return Response.json({ error: 'Invalid request.' }, { status: 400 })
  }
  if (typeof body?.orderId !== 'string' || !body.orderId || body.orderId.length > 128
    || !Array.isArray(body.productIds) || !body.productIds.length || body.productIds.length > 20
    || body.productIds.some((id) => typeof id !== 'string' || !id || id.length > 128)) {
    return Response.json({ available: false }, { status: 400 })
  }
  if (!env.DB) return Response.json({ error: 'Reservation storage is unavailable.' }, { status: 503 })

  let base
  try {
    base = new URL(env.NETLIFY_BASE_URL)
    if (base.protocol !== 'https:') throw new Error('Invalid catalog origin.')
    const response = await fetchImpl(new URL('/api/products', base), { signal: AbortSignal.timeout(8000) })
    if (!response.ok) throw new Error('Catalog unavailable.')
    const products = await response.json()
    if (!Array.isArray(products)) throw new Error('Catalog unavailable.')
    const byId = new Map(products.map((product) => [String(product.id), product]))
    if (body.productIds.some((id) => byId.get(id)?.status !== 'available')) {
      return Response.json({ available: false }, { headers: { 'Cache-Control': 'no-store' } })
    }
  } catch {
    return Response.json({ error: 'Availability check unavailable.' }, { status: 503 })
  }

  const available = await claimLatePixReservations(env.DB, {
    orderId: body.orderId,
    productIds: body.productIds,
    now,
    holdMs: LATE_PIX_CLAIM_MS,
  })
  return Response.json({ available }, { headers: { 'Cache-Control': 'no-store' } })
}

export async function extendCardReservationForSession(db, { orderId, expiresAtSeconds }) {
  if (!Number.isSafeInteger(expiresAtSeconds)) return 0
  return extendCardReservationClaim(db, {
    orderId,
    expiresAt: expiresAtSeconds * 1000 + CARD_EXPIRY_GRACE_MS,
  })
}

export const CARD_EXPIRY_GRACE_MS_EXPORT = CARD_EXPIRY_GRACE_MS
