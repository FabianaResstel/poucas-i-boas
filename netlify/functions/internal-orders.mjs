import { getDatabase } from '@netlify/database'
import { createOrdersApi } from '../lib/orders-api.mjs'
import { checkLatePixAvailability } from '../lib/reservation-actions.mjs'

const { pool } = getDatabase()

const api = createOrdersApi({
  pool,
  workerSecret: process.env.WORKER_SHARED_SECRET,
  checkLatePixAvailability: (input) => checkLatePixAvailability(input),
})

export default function internalOrdersHandler(request) {
  return api.internal(request)
}

export const config = { path: '/api/internal/orders' }
