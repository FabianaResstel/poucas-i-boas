import { getDatabase } from '@netlify/database'
import { getUser } from '@netlify/identity'
import { createOrdersApi } from '../lib/orders-api.mjs'

const { pool } = getDatabase()
const api = createOrdersApi({ pool, getUser })

export default function adminOrdersHandler(request) {
  return api.dashboard(request)
}

export const config = { path: '/api/admin/orders' }
