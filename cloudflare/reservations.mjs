export const MAX_RESERVATION_PRODUCT_IDS = 100

export const RESERVATION_LIMIT_MESSAGE = 'Você atingiu o limite de bolsas reservadas. Finalize a compra ou remova uma bolsa do carrinho.'
export const RESERVED_BY_OTHER_MESSAGE = 'Esta bolsa está reservada no momento. Tente novamente mais tarde.'
export const NOT_AVAILABLE_MESSAGE = 'Uma ou mais bolsas não estão disponíveis no momento.'
export const NOT_RESERVED_MESSAGE = 'Uma ou mais bolsas não estão reservadas por este navegador.'

const CHECKOUT_GRACE_EXTENDED_MESSAGE = 'Sua reserva não está mais ativa. Volte ao carrinho para atualizar os itens.'

export class ReservationError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

export function parsePositiveInteger(value) {
  const number = Number(value)
  return Number.isSafeInteger(number) && number > 0 ? number : null
}

export function validateReservationItems(items) {
  if (!Array.isArray(items) || items.length < 1 || items.length > MAX_RESERVATION_PRODUCT_IDS) {
    throw new ReservationError(400, 'Lista de bolsas inválida.')
  }
  const seen = new Set()
  for (const item of items) {
    if (!item || typeof item.productId !== 'string' || !item.productId.trim() || seen.has(item.productId)) {
      throw new ReservationError(400, 'Lista de bolsas inválida.')
    }
    if (item.quantity !== 1) throw new ReservationError(400, 'Cada bolsa é peça única e aceita apenas 1 unidade.')
    seen.add(item.productId)
  }
  return items
}

export async function hashClientIp(ipAddress) {
  const bytes = new TextEncoder().encode(String(ipAddress || 'unknown'))
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export async function cleanupExpiredReservations(db, now) {
  // Order claims must pass through the lifecycle handler so the canonical
  // Netlify order status is updated before its reservation is released.
  await db.prepare('DELETE FROM bag_reservations WHERE expires_at_ms <= ? AND order_id IS NULL').bind(now).run()
}

export async function releaseOrderReservations(db, orderId, productIds = []) {
  const ids = [...new Set(productIds)]
  if (!orderId || !ids.length) return 0
  const placeholders = ids.map(() => '?').join(', ')
  const result = await db.prepare(`
    DELETE FROM bag_reservations
    WHERE (order_id = ? OR cancelled_order_id = ?) AND product_id IN (${placeholders})
  `).bind(orderId, orderId, ...ids).run()
  return Number(result.meta?.changes ?? 0)
}

export async function restoreOrderReservations(db, orderId, productIds = []) {
  const ids = [...new Set(productIds)]
  if (!orderId || !ids.length) return 0
  const placeholders = ids.map(() => '?').join(', ')
  const result = await db.prepare(`
    UPDATE bag_reservations
    SET expires_at_ms = COALESCE(order_previous_expires_at_ms, expires_at_ms),
        order_id = NULL,
        order_payment_method = NULL,
        order_previous_expires_at_ms = NULL,
        cancelled_order_id = ?
    WHERE order_id = ? AND product_id IN (${placeholders})
  `).bind(orderId, orderId, ...ids).run()
  return Number(result.meta?.changes ?? 0)
}

// Also used for late card_link (5K) confirmation: D1 stores card_link holds as 'pix' (manual hold).
export async function claimLatePixReservations(db, { orderId, productIds, now, holdMs = 5 * 60 * 1000 }) {
  const ids = [...new Set(productIds)]
  if (!orderId || !ids.length || ids.length !== productIds.length || typeof db.batch !== 'function') return false

  const statements = ids.map((productId) => db.prepare(`
    INSERT INTO bag_reservations (
      product_id, customer_id, ip_hash, reserved_at_ms, expires_at_ms,
      checkout_grace_extended, order_id, order_payment_method, order_previous_expires_at_ms
    ) VALUES (?, ?, ?, ?, ?, 0, ?, 'pix', NULL)
    ON CONFLICT(product_id) DO UPDATE SET
      customer_id = excluded.customer_id,
      ip_hash = excluded.ip_hash,
      reserved_at_ms = excluded.reserved_at_ms,
      expires_at_ms = excluded.expires_at_ms,
      checkout_grace_extended = 0,
      order_id = excluded.order_id,
      order_payment_method = 'pix',
      order_previous_expires_at_ms = NULL,
      cancelled_order_id = NULL
    WHERE bag_reservations.expires_at_ms <= ? OR bag_reservations.order_id = ?
  `).bind(
    productId,
    `late-pix:${orderId}`,
    'late-pix',
    now,
    now + holdMs,
    orderId,
    now,
    orderId,
  ))

  try {
    await db.batch(statements)
    const placeholders = ids.map(() => '?').join(', ')
    const claimed = await db.prepare(`
      SELECT product_id FROM bag_reservations
      WHERE order_id = ? AND product_id IN (${placeholders})
    `).bind(orderId, ...ids).all()
    if ((claimed.results ?? []).length === ids.length) return true
    await releaseOrderReservations(db, orderId, ids)
    return false
  } catch {
    return false
  }
}

export async function extendCardReservationClaim(db, { orderId, expiresAt }) {
  if (!orderId || !Number.isSafeInteger(expiresAt)) return 0
  const result = await db.prepare(`
    UPDATE bag_reservations
    SET expires_at_ms = MAX(expires_at_ms, ?)
    WHERE order_id = ? AND order_payment_method = 'card'
  `).bind(expiresAt, orderId).run()
  return Number(result.meta?.changes ?? 0)
}

function reservationFromRow(row) {
  if (!row) return null
  return {
    productId: row.product_id,
    customerId: row.customer_id,
    ipHash: row.ip_hash,
    reservedAt: Number(row.reserved_at_ms),
    expiresAt: Number(row.expires_at_ms),
    orderId: row.order_id ?? null,
    orderPaymentMethod: row.order_payment_method ?? null,
  }
}

async function readReservation(db, productId) {
  return reservationFromRow(await db.prepare(`
    SELECT product_id, customer_id, ip_hash, reserved_at_ms, expires_at_ms, order_id, order_payment_method
    FROM bag_reservations
    WHERE product_id = ?
  `).bind(productId).first())
}

export async function getReservationStatuses(db, productIds, customerId, now = Date.now()) {
  await cleanupExpiredReservations(db, now)
  const ids = [...new Set(productIds)].slice(0, MAX_RESERVATION_PRODUCT_IDS)
  if (!ids.length) return []
  const placeholders = ids.map(() => '?').join(', ')
  const result = await db.prepare(`
    SELECT product_id, customer_id, expires_at_ms
    FROM bag_reservations
    WHERE product_id IN (${placeholders}) AND (expires_at_ms > ? OR order_id IS NOT NULL)
  `).bind(...ids, now).all()
  return (result.results ?? []).map((row) => ({
    productId: row.product_id,
    owner: row.customer_id === customerId ? 'self' : 'other',
    ...(row.customer_id === customerId ? { expiresAt: Number(row.expires_at_ms) } : {}),
  }))
}

export async function reserveBag(db, {
  productId,
  customerId,
  ipHash,
  now,
  reservationMinutes,
  maxPerCustomer,
  maxPerIp,
}) {
  await cleanupExpiredReservations(db, now)
  const current = await readReservation(db, productId)
  if (current && current.expiresAt > now) {
    if (current.orderId) return { kind: 'conflict' }
    if (current.customerId === customerId) return { kind: 'reserved', reservation: current, existing: true }
    return { kind: 'conflict' }
  }
  if (current?.orderId) return { kind: 'conflict' }

  const expiresAt = now + reservationMinutes * 60 * 1000
  const inserted = reservationFromRow(await db.prepare(`
    INSERT INTO bag_reservations (
      product_id, customer_id, ip_hash, reserved_at_ms, expires_at_ms
    )
    SELECT ?, ?, ?, ?, ?
    WHERE (SELECT COUNT(*) FROM bag_reservations
      WHERE customer_id = ? AND expires_at_ms > ?) < ?
      AND (SELECT COUNT(*) FROM bag_reservations
      WHERE ip_hash = ? AND expires_at_ms > ?) < ?
    ON CONFLICT(product_id) DO UPDATE SET
      customer_id = excluded.customer_id,
      ip_hash = excluded.ip_hash,
      reserved_at_ms = excluded.reserved_at_ms,
      expires_at_ms = excluded.expires_at_ms
    WHERE bag_reservations.expires_at_ms <= ? AND bag_reservations.order_id IS NULL
    RETURNING product_id, customer_id, ip_hash, reserved_at_ms, expires_at_ms
  `).bind(
    productId,
    customerId,
    ipHash,
    now,
    expiresAt,
    customerId,
    now,
    maxPerCustomer,
    ipHash,
    now,
    maxPerIp,
    now,
  ).first())
  if (inserted) return { kind: 'reserved', reservation: inserted, existing: false }

  const latest = await readReservation(db, productId)
  if (latest?.orderId) return { kind: 'conflict' }
  if (latest && latest.expiresAt > now) {
    if (latest.customerId === customerId) return { kind: 'reserved', reservation: latest, existing: true }
    return { kind: 'conflict' }
  }

  const [customerCount, ipCount] = await Promise.all([
    db.prepare('SELECT COUNT(*) AS count FROM bag_reservations WHERE customer_id = ? AND expires_at_ms > ?')
      .bind(customerId, now).first(),
    db.prepare('SELECT COUNT(*) AS count FROM bag_reservations WHERE ip_hash = ? AND expires_at_ms > ?')
      .bind(ipHash, now).first(),
  ])
  if (Number(customerCount?.count ?? 0) >= maxPerCustomer || Number(ipCount?.count ?? 0) >= maxPerIp) {
    return { kind: 'limit' }
  }
  return { kind: 'conflict' }
}

export async function releaseBag(db, productId, customerId, now = Date.now()) {
  await cleanupExpiredReservations(db, now)
  const result = await db.prepare(`
    DELETE FROM bag_reservations
    WHERE product_id = ? AND customer_id = ? AND order_id IS NULL
  `).bind(productId, customerId).run()
  return Number(result.meta?.changes ?? 0) > 0
}

export async function releaseUnavailableReservations(db, productIds) {
  const ids = [...new Set(productIds)]
  for (const productId of ids) {
    await db.prepare('DELETE FROM bag_reservations WHERE product_id = ?').bind(productId).run()
  }
}

export async function validateCustomerReservations(db, items, customerId, now = Date.now()) {
  await cleanupExpiredReservations(db, now)
  for (const item of items) {
    const reservation = await readReservation(db, item.productId)
    if (!reservation || reservation.customerId !== customerId || reservation.expiresAt <= now) return false
  }
  return true
}

export async function validateReservationsForCustomer(db, items, customerId, products, now = Date.now()) {
  const productsById = new Map(products.map((product) => [String(product.id), product]))
  const unavailableIds = items
    .filter(({ productId }) => productsById.get(productId)?.status !== 'available')
    .map(({ productId }) => productId)
  if (unavailableIds.length) await releaseUnavailableReservations(db, unavailableIds)
  if (unavailableIds.length) throw new ReservationError(409, NOT_AVAILABLE_MESSAGE)
  if (!await validateCustomerReservations(db, items, customerId, now)) {
    throw new ReservationError(409, NOT_RESERVED_MESSAGE)
  }
  return true
}

export async function extendCheckoutReservations(db, items, customerId, now, graceMinutes) {
  await cleanupExpiredReservations(db, now)
  if (!await validateCustomerReservations(db, items, customerId, now)) {
    throw new ReservationError(409, CHECKOUT_GRACE_EXTENDED_MESSAGE)
  }

  const minimumExpiry = now + graceMinutes * 60 * 1000
  const reservations = []
  for (const { productId } of items) {
    const extended = reservationFromRow(await db.prepare(`
      UPDATE bag_reservations
      SET expires_at_ms = MAX(expires_at_ms, ?), checkout_grace_extended = 1
      WHERE product_id = ? AND customer_id = ? AND expires_at_ms > ?
        AND checkout_grace_extended = 0 AND order_id IS NULL
      RETURNING product_id, customer_id, ip_hash, reserved_at_ms, expires_at_ms
    `).bind(minimumExpiry, productId, customerId, now).first())
    reservations.push(extended ?? await readReservation(db, productId))
  }
  return reservations.map(({ productId, expiresAt }) => ({ productId, expiresAt }))
}

export async function claimReservationsForOrder(db, {
  productIds,
  customerId,
  orderId,
  paymentMethod,
  now,
  expiresAt,
}) {
  const ids = [...new Set(productIds)]
  if (!ids.length || ids.length !== productIds.length) return { claimed: false, alreadyClaimed: false }
  const placeholders = ids.map(() => '?').join(', ')
  const existing = await db.prepare(`
    SELECT product_id, order_id
    FROM bag_reservations
    WHERE product_id IN (${placeholders})
  `).bind(...ids).all()
  const rows = existing.results ?? []
  const alreadyClaimed = rows.length === ids.length && rows.every((row) => row.order_id === orderId)
  const otherClaim = rows.some((row) => row.order_id && row.order_id !== orderId)
  if (otherClaim) return { claimed: false, alreadyClaimed: false }

  const changed = await db.prepare(`
    UPDATE bag_reservations
    SET order_previous_expires_at_ms = CASE
          WHEN order_id IS NULL THEN expires_at_ms ELSE order_previous_expires_at_ms END,
        cancelled_order_id = NULL,
        order_id = ?,
        order_payment_method = ?,
        expires_at_ms = CASE WHEN order_id IS NULL THEN ? ELSE expires_at_ms END
    WHERE product_id IN (${placeholders})
      AND customer_id = ?
      AND expires_at_ms > ?
      AND (order_id IS NULL OR order_id = ?)
      AND (
        SELECT COUNT(*) FROM bag_reservations
        WHERE product_id IN (${placeholders})
          AND customer_id = ?
          AND expires_at_ms > ?
          AND (order_id IS NULL OR order_id = ?)
      ) = ?
    RETURNING product_id
  `).bind(
    orderId,
    paymentMethod,
    expiresAt,
    ...ids,
    customerId,
    now,
    orderId,
    ...ids,
    customerId,
    now,
    orderId,
    ids.length,
  ).all()
  const claimedRows = changed.results ?? []
  return {
    claimed: claimedRows.length === ids.length,
    alreadyClaimed,
  }
}

export async function rollbackOrderReservationClaim(db, orderId, customerId) {
  const result = await db.prepare(`
    UPDATE bag_reservations
    SET expires_at_ms = order_previous_expires_at_ms,
        order_id = NULL,
        order_payment_method = NULL,
        order_previous_expires_at_ms = NULL
    WHERE order_id = ? AND customer_id = ? AND order_previous_expires_at_ms IS NOT NULL
  `).bind(orderId, customerId).run()
  return Number(result.meta?.changes ?? 0)
}
