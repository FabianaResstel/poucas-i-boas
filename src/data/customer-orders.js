export const CUSTOMER_ORDER_STORAGE_PREFIX = 'poucas-boas.customer-order.'
// Not "access_token": that fragment name is reserved for Netlify Identity callbacks.
export const CUSTOMER_ORDER_FRAGMENT_KEY = 'pedido'

export function customerOrderUrl(orderId, accessToken) {
  return `/pedido/${encodeURIComponent(orderId)}#${CUSTOMER_ORDER_FRAGMENT_KEY}=${encodeURIComponent(accessToken)}`
}

export function saveCustomerOrder(orderId, accessToken, details = null, storage = window.localStorage) {
  if (!orderId || !/^[A-Za-z0-9_-]{43}$/.test(accessToken ?? '')) throw new Error('Acesso ao pedido inválido.')
  storage.setItem(`${CUSTOMER_ORDER_STORAGE_PREFIX}${orderId}`, JSON.stringify({ accessToken, details }))
}

export function getCustomerOrder(orderId, storage = window.localStorage) {
  try {
    const saved = JSON.parse(storage.getItem(`${CUSTOMER_ORDER_STORAGE_PREFIX}${orderId}`) ?? 'null')
    if (!/^[A-Za-z0-9_-]{43}$/.test(saved?.accessToken ?? '')) return null
    return saved
  } catch {
    return null
  }
}

export function readAccessTokenFromUrl(hash = window.location.hash) {
  const params = new URLSearchParams(hash.replace(/^#/, ''))
  const token = params.get(CUSTOMER_ORDER_FRAGMENT_KEY)
  return /^[A-Za-z0-9_-]{43}$/.test(token ?? '') ? token : ''
}

export async function fetchCustomerOrder(orderId, accessToken, {
  apiUrl,
  fetchImpl = fetch,
} = {}) {
  const response = await fetchImpl(`${apiUrl}/api/orders/${encodeURIComponent(orderId)}/status`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    referrerPolicy: 'no-referrer',
  })
  const data = await response.json().catch(() => null)
  if (!response.ok) throw new Error(data?.error ?? 'Não foi possível localizar este pedido.')
  return data.order
}

export async function cancelCustomerCardOrder(orderId, accessToken, {
  apiUrl,
  fetchImpl = fetch,
} = {}) {
  const response = await fetchImpl(`${apiUrl}/api/orders/${encodeURIComponent(orderId)}/cancel`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}` },
    referrerPolicy: 'no-referrer',
  })
  const data = await response.json().catch(() => null)
  if (!response.ok) throw new Error(data?.error ?? 'Não foi possível atualizar o pedido agora.')
  return data
}
