import { getPaymentsMode, requestInternalOrders } from './orders.mjs'
import { releaseOrderReservations } from './reservations.mjs'
import { assertStripeConfiguration, retrieveStripeCheckoutSession, verifyStripeSignature, StripeError } from './stripe.mjs'

const EVENT_LEASE_MS = 60 * 1000

function response(data, status = 200) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } })
}

function orderIdFromSession(session) {
  const metadataId = session?.metadata?.order_id
  const referenceId = session?.client_reference_id
  if (typeof metadataId !== 'string' || !metadataId || metadataId !== referenceId) return null
  return metadataId
}

async function getCardOrder(env, session, fetchImpl) {
  const orderId = orderIdFromSession(session)
  if (!orderId || typeof session.id !== 'string' || !session.id.startsWith('cs_')) {
    throw new StripeError(400, 'Stripe event is missing a valid order reference.')
  }
  const { data } = await requestInternalOrders(env, { method: 'GET', orderId, fetchImpl })
  const order = data?.order
  if (!order || order.id !== orderId || order.paymentMethod !== 'card'
    || (order.stripeSessionId && order.stripeSessionId !== session.id)) {
    throw new StripeError(409, 'Stripe session does not match the stored order.')
  }
  return order
}

function validateCompletedAmount(order, session) {
  return Number.isSafeInteger(session.amount_total)
    && session.amount_total === order.totalCents
    && typeof session.currency === 'string'
    && session.currency.toLowerCase() === 'brl'
}

async function claimEvent(db, event, now) {
  const token = crypto.randomUUID()
  const leaseUntil = now + EVENT_LEASE_MS
  const row = await db.prepare(`
    INSERT INTO stripe_webhook_events (
      event_id, event_type, status, lease_token, lease_until_ms, created_at_ms, updated_at_ms
    ) VALUES (?, ?, 'processing', ?, ?, ?, ?)
    ON CONFLICT(event_id) DO UPDATE SET
      event_type = excluded.event_type,
      status = 'processing',
      lease_token = excluded.lease_token,
      lease_until_ms = excluded.lease_until_ms,
      updated_at_ms = excluded.updated_at_ms
    WHERE stripe_webhook_events.status != 'processed'
      AND stripe_webhook_events.lease_until_ms <= ?
    RETURNING event_id, lease_token
  `).bind(event.id, event.type, token, leaseUntil, now, now, now).first()
  return row ? { duplicate: false, token: row.lease_token } : { duplicate: true, token: null }
}

async function completeEvent(db, eventId, token, now) {
  const result = await db.prepare(`
    UPDATE stripe_webhook_events
    SET status = 'processed', lease_until_ms = 0, updated_at_ms = ?
    WHERE event_id = ? AND lease_token = ? AND status = 'processing'
  `).bind(now, eventId, token).run()
  return Number(result.meta?.changes ?? 0) === 1
}

async function releaseEventClaim(db, eventId, token) {
  await db.prepare(`
    DELETE FROM stripe_webhook_events
    WHERE event_id = ? AND lease_token = ? AND status = 'processing'
  `).bind(eventId, token).run()
}

async function handleCompleted(session, env, fetchImpl) {
  if (session.payment_status !== 'paid') return
  const order = await getCardOrder(env, session, fetchImpl)
  if (!validateCompletedAmount(order, session)) {
    throw new StripeError(400, 'Stripe amount or currency does not match the order.')
  }
  const { data } = await requestInternalOrders(env, {
    method: 'PATCH',
    payload: { action: 'mark_paid', orderId: order.id },
    fetchImpl,
  })
  if (data?.order?.id !== order.id || data.order.paymentStatus !== 'pago') {
    throw new StripeError(503, 'Could not confirm the paid order.')
  }
  const productIds = order.items.map((item) => item.productId)
  await releaseOrderReservations(env.DB, order.id, productIds)
}

async function handleExpired(session, env, fetchImpl) {
  const order = await getCardOrder(env, session, fetchImpl)
  if (order.paymentStatus === 'cancelado') return
  if (order.paymentStatus !== 'pago') {
    const { data } = await requestInternalOrders(env, {
      method: 'PATCH',
      payload: { action: 'expire', orderId: order.id },
      fetchImpl,
    })
    if (data?.order?.id !== order.id) throw new StripeError(503, 'Could not expire the card order.')
  }
  await releaseOrderReservations(env.DB, order.id, order.items.map((item) => item.productId))
}

export async function handleStripeWebhook(request, env, {
  fetchImpl = fetch,
  nowSeconds = Math.floor(Date.now() / 1000),
} = {}) {
  if (request.method !== 'POST') return response({ error: 'Method not allowed.' }, 405)
  if (getPaymentsMode(env) === 'off') return response({ received: false, disabled: true })
  try {
    assertStripeConfiguration(env)
  } catch (error) {
    return response({ error: error.message }, error.status ?? 503)
  }
  if (!env.DB) return response({ error: 'Webhook storage is unavailable.' }, 503)
  if (typeof env.STRIPE_WEBHOOK_SECRET !== 'string' || !env.STRIPE_WEBHOOK_SECRET.startsWith('whsec_')) {
    return response({ error: 'Webhook verification is not configured.' }, 503)
  }

  let rawBody
  try {
    rawBody = await request.text()
  } catch {
    return response({ error: 'Invalid webhook body.' }, 400)
  }
  let validSignature = false
  try {
    validSignature = await verifyStripeSignature(
      rawBody,
      request.headers.get('Stripe-Signature'),
      env.STRIPE_WEBHOOK_SECRET,
      { nowSeconds },
    )
  } catch {
    validSignature = false
  }
  if (!validSignature) return response({ error: 'Invalid Stripe signature.' }, 400)

  let event
  try {
    event = JSON.parse(rawBody)
  } catch {
    return response({ error: 'Invalid webhook event.' }, 400)
  }
  if (typeof event?.id !== 'string' || !event.id.startsWith('evt_')
    || typeof event.type !== 'string' || !event.data?.object) {
    return response({ error: 'Invalid webhook event.' }, 400)
  }

  const claim = await claimEvent(env.DB, event, nowSeconds * 1000)
  if (claim.duplicate) return response({ received: true, duplicate: true })
  try {
    if (event.type === 'checkout.session.completed') {
      await handleCompleted(event.data.object, env, fetchImpl)
    } else if (event.type === 'checkout.session.expired') {
      await handleExpired(event.data.object, env, fetchImpl)
    }
    if (!await completeEvent(env.DB, event.id, claim.token, nowSeconds * 1000)) {
      throw new StripeError(503, 'Could not record the Stripe event.')
    }
    return response({ received: true })
  } catch (error) {
    await releaseEventClaim(env.DB, event.id, claim.token)
    return response({ error: error instanceof StripeError ? error.message : 'Could not process the Stripe event.' },
      error.status ?? 503)
  }
}

export async function reconcileCardOrderWithStripe({ orderId, env, fetchImpl = fetch }) {
  if (getPaymentsMode(env) === 'off') return 'unknown'
  const { data } = await requestInternalOrders(env, { method: 'GET', orderId, fetchImpl })
  const order = data?.order
  if (!order || order.paymentMethod !== 'card') return 'unknown'
  if (order.paymentStatus === 'pago') return 'paid'
  if (order.paymentStatus === 'cancelado') return 'canceled'
  if (!order.stripeSessionId) return 'unknown'

  const session = await retrieveStripeCheckoutSession({ sessionId: order.stripeSessionId, env, fetchImpl })
  if (!session || session.id !== order.stripeSessionId
    || orderIdFromSession(session) !== order.id
    || !validateCompletedAmount(order, session)) return 'unknown'
  if (session.payment_status === 'paid') return 'paid'
  if (session.status === 'expired') return 'expired'
  return 'unknown'
}
