import assert from 'node:assert/strict'
import test from 'node:test'
import { checkLatePixAvailability, forwardReservationAction, getReservationWorkerEndpoint } from '../lib/reservation-actions.mjs'

// Like the live Netlify Functions runtime: no CONTEXT, no NODE_ENV, no NETLIFY_DEV.
const LIVE_WORKER = 'https://poucas-i-boas-api.poucaseboaswebsite.workers.dev'
const liveEnv = { RESERVATION_WORKER_URL: LIVE_WORKER, WORKER_SHARED_SECRET: 'live-test-secret' }
const netlifyDevEnv = { NETLIFY_DEV: 'true', WORKER_SHARED_SECRET: 'local' }

function recordingFetch(calls, reply = () => new Response(null, { status: 200 })) {
  return async (url, options) => {
    calls.push({ url: String(url), options })
    return reply()
  }
}

test('5I fix: live runtime (no CONTEXT) sends the cancel release to the https Worker', async () => {
  const calls = []
  // Shape returned by cancelDashboardOrder for a Pix / card link cancel.
  const result = await forwardReservationAction(Response.json({
    order: { id: 'order-1', paymentStatus: 'cancelado' },
    reservationAction: { type: 'release', orderId: 'order-1', productIds: ['bag-12'] },
  }), { env: liveEnv, fetchImpl: recordingFetch(calls) })
  assert.equal(result.status, 200)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, `${LIVE_WORKER}/api/internal/reservations/release`)
  assert.equal(calls[0].options.headers['X-Worker-Secret'], 'live-test-secret')
  assert.deepEqual(JSON.parse(calls[0].options.body), { orderId: 'order-1', productIds: ['bag-12'] })
})

test('5I fix: live runtime sends the "Marcar vendida" release (with and without an order)', async () => {
  const calls = []
  // Shapes returned by markSold: bag in an open order, and bag with no order.
  for (const reservationAction of [
    { type: 'release', orderId: 'order-2', productIds: ['bag-5'] },
    { type: 'release', productIds: ['bag-6'] },
  ]) {
    const result = await forwardReservationAction(Response.json({
      product: { id: reservationAction.productIds[0], status: 'sold' },
      reservationAction,
    }), { env: liveEnv, fetchImpl: recordingFetch(calls) })
    assert.equal(result.status, 200)
  }
  assert.deepEqual(calls.map((call) => call.url), [
    `${LIVE_WORKER}/api/internal/reservations/release`,
    `${LIVE_WORKER}/api/internal/reservations/release`,
  ])
  assert.deepEqual(JSON.parse(calls[1].options.body), { productIds: ['bag-6'] })
})

test('5I fix: live runtime sends the late Pix / card link availability check', async () => {
  const calls = []
  const available = await checkLatePixAvailability({ orderId: 'order-3', productIds: ['bag-7'] }, {
    env: liveEnv,
    fetchImpl: recordingFetch(calls, () => Response.json({ available: true })),
  })
  assert.equal(available, true)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, `${LIVE_WORKER}/api/internal/reservations/late-pix-check`)
})

test('5I fix: live runtime still refuses a plain http Worker address', async () => {
  assert.equal(getReservationWorkerEndpoint('/api/internal/reservations/release', {
    RESERVATION_WORKER_URL: 'http://poucas-i-boas-api.poucaseboaswebsite.workers.dev',
  }), null)
})

test('5I fix: Netlify Dev (NETLIFY_DEV=true) only allows a localhost Worker', async () => {
  const calls = []
  const release = Response.json({ reservationAction: { type: 'release', orderId: 'o', productIds: ['bag-1'] } })
  const refused = await forwardReservationAction(release.clone(), {
    env: { ...netlifyDevEnv, RESERVATION_WORKER_URL: LIVE_WORKER },
    fetchImpl: recordingFetch(calls),
  })
  assert.equal(refused.status, 503)
  await assert.rejects(checkLatePixAvailability({ orderId: 'o', productIds: ['bag-1'] }, {
    env: { ...netlifyDevEnv, RESERVATION_WORKER_URL: LIVE_WORKER },
    fetchImpl: recordingFetch(calls, () => Response.json({ available: true })),
  }))
  assert.equal(calls.length, 0)

  const allowed = await forwardReservationAction(release.clone(), {
    env: { ...netlifyDevEnv, RESERVATION_WORKER_URL: 'http://localhost:8787' },
    fetchImpl: recordingFetch(calls),
  })
  assert.equal(allowed.status, 200)
  assert.deepEqual(calls.map((call) => call.url), ['http://localhost:8787/api/internal/reservations/release'])
})

test('dashboard release actions are forwarded to a local Worker with the shared secret', async () => {
  let call
  const response = Response.json({
    order: { id: 'order-1' },
    reservationAction: { type: 'release', orderId: 'order-1', productIds: ['bag-1'] },
  })
  const result = await forwardReservationAction(response, {
    env: {
      CONTEXT: 'dev',
      RESERVATION_WORKER_URL: 'http://localhost:8787',
      WORKER_SHARED_SECRET: 'local-test-secret',
    },
    fetchImpl: async (url, options) => {
      call = { url: String(url), options }
      return new Response(null, { status: 200 })
    },
  })
  assert.equal(result.status, 200)
  assert.equal(call.url, 'http://localhost:8787/api/internal/reservations/release')
  assert.equal(call.options.headers['X-Worker-Secret'], 'local-test-secret')
  assert.deepEqual(JSON.parse(call.options.body), { orderId: 'order-1', productIds: ['bag-1'] })
})

test('development release helper refuses a live Worker destination', async () => {
  let calls = 0
  const endpoint = getReservationWorkerEndpoint('/api/internal/reservations/release', {
    CONTEXT: 'dev',
    RESERVATION_WORKER_URL: 'https://poucas-i-boas-api.workers.dev',
  })
  assert.equal(endpoint, null)
  const result = await forwardReservationAction(Response.json({
    reservationAction: { type: 'release', productIds: ['bag-1'] },
  }), {
    env: { CONTEXT: 'dev', RESERVATION_WORKER_URL: 'https://poucas-i-boas-api.workers.dev', WORKER_SHARED_SECRET: 'local' },
    fetchImpl: async () => { calls += 1; return new Response(null, { status: 200 }) },
  })
  assert.equal(result.status, 503)
  assert.equal(calls, 0)
})

test('card cancel keep action leaves the customer reservation untouched', async () => {
  let calls = 0
  const result = await forwardReservationAction(Response.json({
    reservationAction: { type: 'keep', productIds: ['bag-1'] },
  }), {
    env: { CONTEXT: 'dev', RESERVATION_WORKER_URL: 'http://localhost:8787', WORKER_SHARED_SECRET: 'local' },
    fetchImpl: async () => { calls += 1; return new Response(null, { status: 200 }) },
  })
  assert.equal(result.status, 200)
  assert.equal(calls, 0)
})
