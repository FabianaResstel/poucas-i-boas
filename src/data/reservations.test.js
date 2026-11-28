import test from 'node:test'
import assert from 'node:assert/strict'
import {
  formatReservationCountdown,
  getEarliestReservation,
  getReservationErrorMessage,
  getReservationNotice,
  reconcileReservationSnapshot,
  RESERVATION_CONFLICT_MESSAGE,
  RESERVATION_EXPIRED_MESSAGE,
} from './reservations.js'

const products = [
  { id: 'bag-a', status: 'available', name: 'Bolsa A' },
  { id: 'bag-b', status: 'available', name: 'Bolsa B' },
]

test('restores the cart from active Worker reservations owned by this browser', () => {
  const snapshot = reconcileReservationSnapshot({
    products,
    reservations: [
      { productId: 'bag-a', owner: 'self', expiresAt: 5000 },
      { productId: 'bag-b', owner: 'other' },
    ],
    serverNow: 1000,
    receivedAt: 20,
  })
  assert.deepEqual(snapshot.cartItems, [{ product: products[0], quantity: 1 }])
  assert.deepEqual(snapshot.reservationOwners, { 'bag-a': 'self', 'bag-b': 'other' })
})

test('selects the active reservation with the earliest expiry', () => {
  const earliest = getEarliestReservation({
    'bag-a': { expiresAt: 9000, serverNow: 1000, receivedAt: 10 },
    'bag-b': { expiresAt: 7000, serverNow: 1000, receivedAt: 10 },
  }, 10)
  assert.equal(earliest.productId, 'bag-b')
})

test('formats countdowns as hours and minutes above one hour and MM:SS in the last hour', () => {
  assert.equal(formatReservationCountdown((11 * 60 + 42) * 60 * 1000), '11h 42min')
  assert.equal(formatReservationCountdown((42 * 60 + 7) * 1000), '42:07')
})

test('removes expired bags from the restored cart and returns the expiry notice', () => {
  const snapshot = reconcileReservationSnapshot({
    products,
    reservations: [],
    serverNow: 5000,
    knownReservations: { 'bag-a': { expiresAt: 4000 } },
  })
  assert.deepEqual(snapshot.cartItems, [])
  assert.deepEqual(snapshot.expiredProductIds, ['bag-a'])
  assert.equal(getReservationNotice(snapshot.expiredProductIds), RESERVATION_EXPIRED_MESSAGE)
  assert.equal(getReservationNotice([], RESERVATION_EXPIRED_MESSAGE), RESERVATION_EXPIRED_MESSAGE)
  assert.equal(getReservationNotice([], ''), '')
})

test('preserves the reserved-by-another-browser conflict message when adding a bag', () => {
  assert.equal(getReservationErrorMessage(409, RESERVATION_CONFLICT_MESSAGE), RESERVATION_CONFLICT_MESSAGE)
})
