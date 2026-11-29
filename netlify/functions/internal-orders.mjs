import { getDatabase } from '@netlify/database'
import { createOrdersApi } from '../lib/orders-api.mjs'
import { getReservationWorkerEndpoint } from '../lib/reservation-actions.mjs'

const { pool } = getDatabase()

async function checkLatePixAvailability({ orderId, productIds }) {
  const endpoint = getReservationWorkerEndpoint('/api/internal/reservations/late-pix-check')
  const workerSecret = process.env.WORKER_SHARED_SECRET
  if (!endpoint || !workerSecret) throw new Error('Late Pix availability check is not configured.')
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Worker-Secret': workerSecret,
    },
    body: JSON.stringify({ orderId, productIds }),
    signal: AbortSignal.timeout(5000),
  })
  if (!response.ok) throw new Error('Late Pix availability check failed.')
  const result = await response.json()
  return result?.available === true
}

const api = createOrdersApi({
  pool,
  workerSecret: process.env.WORKER_SHARED_SECRET,
  checkLatePixAvailability,
})

export default function internalOrdersHandler(request) {
  return api.internal(request)
}

export const config = { path: '/api/internal/orders' }
