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

export async function hashClientIp(ipAddress) {
  const bytes = new TextEncoder().encode(String(ipAddress || 'unknown'))
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export async function cleanupExpiredReservations(db, now) {
  await db.prepare('DELETE FROM bag_reservations WHERE expires_at_ms <= ?').bind(now).run()
}

function reservationFromRow(row) {
  if (!row) return null
  return {
    productId: row.product_id,
    customerId: row.customer_id,
    ipHash: row.ip_hash,
    reservedAt: Number(row.reserved_at_ms),
    expiresAt: Number(row.expires_at_ms),
  }
}

async function readReservation(db, productId) {
  return reservationFromRow(await db.prepare(`
    SELECT product_id, customer_id, ip_hash, reserved_at_ms, expires_at_ms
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
    WHERE product_id IN (${placeholders}) AND expires_at_ms > ?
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
    if (current.customerId === customerId) return { kind: 'reserved', reservation: current, existing: true }
    return { kind: 'conflict' }
  }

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
    WHERE bag_reservations.expires_at_ms <= ?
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
    WHERE product_id = ? AND customer_id = ?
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
      WHERE product_id = ? AND customer_id = ? AND expires_at_ms > ? AND checkout_grace_extended = 0
      RETURNING product_id, customer_id, ip_hash, reserved_at_ms, expires_at_ms
    `).bind(minimumExpiry, productId, customerId, now).first())
    reservations.push(extended ?? await readReservation(db, productId))
  }
  return reservations.map(({ productId, expiresAt }) => ({ productId, expiresAt }))
}
