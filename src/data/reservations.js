export const CUSTOMER_ID_STORAGE_KEY = 'poucas-boas-customer-id'
export const KNOWN_RESERVATIONS_STORAGE_KEY = 'poucas-boas-known-reservations'
export const RESERVATION_CHANGE_STORAGE_KEY = 'poucas-boas-reservation-change'
export const RESERVATION_CONFLICT_MESSAGE = 'Esta bolsa está reservada no momento. Tente novamente mais tarde.'
export const RESERVATION_EXPIRED_MESSAGE = 'Sua reserva expirou.'

export function getOrCreateCustomerId(storage = globalThis.localStorage, createId = () => crypto.randomUUID()) {
  const savedId = storage.getItem(CUSTOMER_ID_STORAGE_KEY)
  if (savedId) return savedId
  const customerId = createId()
  storage.setItem(CUSTOMER_ID_STORAGE_KEY, customerId)
  return customerId
}

export function readKnownReservations(storage = globalThis.localStorage) {
  try {
    const saved = JSON.parse(storage.getItem(KNOWN_RESERVATIONS_STORAGE_KEY) ?? '{}')
    return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {}
  } catch {
    return {}
  }
}

export function writeKnownReservations(reservations, storage = globalThis.localStorage) {
  storage.setItem(KNOWN_RESERVATIONS_STORAGE_KEY, JSON.stringify(reservations))
}

export function reconcileReservationSnapshot({ products, reservations, serverNow, knownReservations = {}, receivedAt = performance.now() }) {
  const productsById = new Map(products.map((product) => [product.id, product]))
  const reservationOwners = Object.fromEntries(reservations.map(({ productId, owner }) => [productId, owner]))
  const activeOwned = reservations.filter(({ productId, owner }) => (
    owner === 'self' && productsById.get(productId)?.status === 'available'
  ))
  const activeOwnedIds = new Set(activeOwned.map(({ productId }) => productId))
  const expiredProductIds = Object.entries(knownReservations)
    .filter(([productId, reservation]) => (
      !activeOwnedIds.has(productId) && Number(reservation?.expiresAt) <= serverNow
    ))
    .map(([productId]) => productId)
  const cartItems = activeOwned.map(({ productId }) => ({
    product: productsById.get(productId),
    quantity: 1,
  }))
  const nextKnownReservations = Object.fromEntries(activeOwned.map(({ productId, expiresAt }) => [productId, {
    expiresAt,
    serverNow,
    receivedAt,
  }]))

  return { cartItems, expiredProductIds, nextKnownReservations, reservationOwners }
}

export function getReservationNotice(expiredProductIds, currentNotice = '') {
  return expiredProductIds.length ? RESERVATION_EXPIRED_MESSAGE : currentNotice
}

export function getReservationErrorMessage(status, message) {
  if (status === 409 && message === RESERVATION_CONFLICT_MESSAGE) return RESERVATION_CONFLICT_MESSAGE
  return message || 'Não foi possível reservar esta bolsa agora.'
}

export function getReservationRemainingMs(reservation, now = performance.now()) {
  if (!reservation) return 0
  return Math.max(0, Number(reservation.expiresAt) - Number(reservation.serverNow) - Math.max(0, now - Number(reservation.receivedAt)))
}

export function getEarliestReservation(reservations, now = performance.now()) {
  return Object.entries(reservations)
    .map(([productId, reservation]) => ({
      productId,
      reservation,
      remainingMs: getReservationRemainingMs(reservation, now),
    }))
    .filter(({ remainingMs }) => remainingMs > 0)
    .sort((left, right) => left.remainingMs - right.remainingMs)[0] ?? null
}

export function formatReservationCountdown(remainingMs) {
  const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1000))
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  if (totalSeconds < 60 * 60) return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
  const hours = Math.floor(minutes / 60)
  const remainingMinutes = minutes % 60
  return `${hours}h ${String(remainingMinutes).padStart(2, '0')}min`
}
