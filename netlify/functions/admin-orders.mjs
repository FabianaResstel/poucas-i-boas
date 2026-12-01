import { getDatabase } from '@netlify/database'
import { dashboardUserGetter } from '../lib/local-admin.mjs'
import { createOrdersApi } from '../lib/orders-api.mjs'
import { checkLatePixAvailability, forwardReservationAction } from '../lib/reservation-actions.mjs'

const { pool } = getDatabase()

export default function adminOrdersHandler(request, context) {
  const api = createOrdersApi({
    pool,
    getUser: dashboardUserGetter(request, context),
    // Late Pix / card link confirmation (after the 24h hold) asks the Worker if the bags are still free.
    checkLatePixAvailability: (input) => checkLatePixAvailability(input),
  })
  return api.dashboard(request).then((response) => forwardReservationAction(response))
}

export const config = { path: '/api/admin/orders' }
