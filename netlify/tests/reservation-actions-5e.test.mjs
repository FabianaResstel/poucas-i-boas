import assert from 'node:assert/strict'
import test from 'node:test'
import { forwardReservationAction, getReservationWorkerEndpoint } from '../lib/reservation-actions.mjs'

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
