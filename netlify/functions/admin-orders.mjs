import { getDatabase } from '@netlify/database'
import { getUser } from '@netlify/identity'
import { createOrdersApi } from '../lib/orders-api.mjs'
import { forwardReservationAction } from '../lib/reservation-actions.mjs'

const { pool } = getDatabase()
const api = createOrdersApi({ pool, getUser })

export default function adminOrdersHandler(request) {
  return api.dashboard(request).then((response) => forwardReservationAction(response))
}

export const config = { path: '/api/admin/orders' }
