import assert from 'node:assert/strict'
import test from 'node:test'
import {
  CUSTOMER_ORDER_STORAGE_PREFIX,
  cancelCustomerCardOrder,
  customerOrderUrl,
  fetchCustomerOrder,
  getCustomerOrder,
  readAccessTokenFromUrl,
  saveCustomerOrder,
} from './customer-orders.js'

const orderId = '11111111-1111-4111-8111-111111111111'
const token = 'a'.repeat(43)

function storageMock() {
  const values = new Map()
  return {
    setItem: (key, value) => values.set(key, value),
    getItem: (key) => values.get(key) ?? null,
  }
}

test('customer access credential stays in browser storage and URL fragment', () => {
  const storage = storageMock()
  saveCustomerOrder(orderId, token, { paymentMethod: 'pix' }, storage)
  assert.deepEqual(getCustomerOrder(orderId, storage), { accessToken: token, details: { paymentMethod: 'pix' } })
  const url = customerOrderUrl(orderId, token)
  assert.equal(url.startsWith('/pedido/'), true)
  assert.equal(url.includes('?'), false)
  assert.equal(readAccessTokenFromUrl(url.split('#')[1]), token)
  assert.equal(readAccessTokenFromUrl(`#pedido=${token}`), token)
  // The Netlify Identity callback name must never be used for customer order links.
  assert.equal(url.includes('access_token='), false)
  assert.equal(readAccessTokenFromUrl(`#access_token=${token}`), '')
  assert.equal(storage.getItem(`${CUSTOMER_ORDER_STORAGE_PREFIX}${orderId}`).includes(token), true)
})

test('customer order status requests use Bearer authorization and suppress referrers', async () => {
  let requestOptions
  const order = await fetchCustomerOrder(orderId, token, {
    apiUrl: 'https://worker.example',
    fetchImpl: async (url, options) => {
      requestOptions = { url, options }
      return Response.json({ order: { orderNumber: 'PB-0001', paymentStatus: 'aguardando_pix' } })
    },
  })
  assert.equal(order.orderNumber, 'PB-0001')
  assert.equal(requestOptions.options.headers.Authorization, `Bearer ${token}`)
  assert.equal(requestOptions.options.referrerPolicy, 'no-referrer')
  assert.match(requestOptions.url, /\/api\/orders\/.*\/status$/)
})

test('card cancel request uses the same private access token', async () => {
  let requestOptions
  const result = await cancelCustomerCardOrder(orderId, token, {
    apiUrl: 'https://worker.example',
    fetchImpl: async (_url, options) => {
      requestOptions = options
      return Response.json({ paymentStatus: 'cancelado' })
    },
  })
  assert.equal(result.paymentStatus, 'cancelado')
  assert.equal(requestOptions.method, 'POST')
  assert.equal(requestOptions.headers.Authorization, `Bearer ${token}`)
})
