import { getDatabase } from '@netlify/database'
import { dashboardUserGetter } from '../lib/local-admin.mjs'
import { createOrdersApi } from '../lib/orders-api.mjs'
import { forwardReservationAction } from '../lib/reservation-actions.mjs'

const { pool } = getDatabase()

export default function adminMarkSoldHandler(request, context) {
  const api = createOrdersApi({ pool, getUser: dashboardUserGetter(request, context) })
  return api.markSold(request).then((response) => forwardReservationAction(response))
}

export const config = { path: '/api/admin/products/mark-sold' }
