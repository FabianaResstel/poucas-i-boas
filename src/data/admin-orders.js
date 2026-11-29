// Dashboard order helpers (no React). Every request function takes an optional
// `fetchImpl` so tests can pass a fake fetch; nothing here talks to Stripe.

export const ORDERS_URL = '/api/admin/orders'
export const MARK_SOLD_URL = '/api/admin/products/mark-sold'

// Order statuses the seller may pick by hand, and only once the order is paid.
export const MANUAL_FULFILLMENT_STATUSES = ['Em preparação', 'Enviado', 'Entregue']

export const PAYMENT_STATUS_LABELS = {
  aguardando_pix: 'Aguardando Pix',
  aguardando_cartao: 'Aguardando cartão',
  pago: 'Pago',
  expirado: 'Expirado',
  cancelado: 'Cancelado',
}

export const PAYMENT_METHOD_LABELS = { pix: 'Pix', card: 'Cartão' }

const connectionError = 'Sem conexão com o servidor. Confira a internet e tente novamente.'

export function formatCents(cents) {
  const value = Number.isFinite(Number(cents)) ? Number(cents) / 100 : 0
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(value)
}

export function paymentStatusLabel(status) {
  return PAYMENT_STATUS_LABELS[status] ?? status ?? '—'
}

export function paymentMethodLabel(method) {
  return PAYMENT_METHOD_LABELS[method] ?? method ?? '—'
}

export function shippingLabel(option) {
  if (!option) return '—'
  const lower = String(option).toLowerCase()
  if (lower === 'pac') return 'PAC'
  if (lower === 'sedex') return 'SEDEX'
  return String(option)
}

export function formatAddress(address) {
  if (!address || typeof address !== 'object') return ''
  const line1 = [address.street, address.number].filter(Boolean).join(', ')
  const withComplement = [line1, address.complement].filter(Boolean).join(' – ')
  const cityState = [address.city, address.state].filter(Boolean).join('/')
  const cep = address.postalCode ? `CEP ${address.postalCode}` : ''
  return [withComplement, address.neighborhood, cityState, cep].filter(Boolean).join(' · ')
}

// Which buttons and which dropdown choices an order gets on the dashboard.
// Mirrors the server rules (the server still checks everything).
export function allowedActions(order) {
  const isPix = order?.paymentMethod === 'pix'
  const status = order?.paymentStatus
  const isPaid = status === 'pago'
  const current = order?.orderStatus ?? ''
  const fulfillmentChoices = isPaid
    ? [...new Set([current, ...MANUAL_FULFILLMENT_STATUSES].filter(Boolean))]
    : [current].filter(Boolean)
  return {
    // Pix waiting for payment; an expired Pix can still be confirmed late if the bag is free.
    confirmPix: isPix && (status === 'aguardando_pix' || status === 'expirado'),
    latePix: isPix && status === 'expirado',
    cancel: isPix && status === 'aguardando_pix',
    canChangeFulfillment: isPaid,
    fulfillmentChoices,
  }
}

export function needsAttention(orders) {
  return (orders ?? []).filter((order) => order?.paymentStatus === 'aguardando_pix')
}

async function requestJson(fetchImpl, url, options, fallbackError) {
  let response
  try {
    response = await fetchImpl(url, options)
  } catch {
    throw new Error(connectionError)
  }
  const data = await response.json().catch(() => null)
  if (!response.ok) {
    const error = new Error(typeof data?.error === 'string' && data.error ? data.error : fallbackError)
    error.status = response.status
    throw error
  }
  return data
}

function postJson(fetchImpl, url, body, fallbackError) {
  return requestJson(fetchImpl, url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify(body),
  }, fallbackError)
}

export async function loadOrders({ fetchImpl = fetch } = {}) {
  const data = await requestJson(fetchImpl, ORDERS_URL, {
    credentials: 'same-origin',
    cache: 'no-store',
  }, 'Não foi possível carregar os pedidos.')
  return Array.isArray(data?.orders) ? data.orders : []
}

export function confirmPix(orderId, { fetchImpl = fetch } = {}) {
  return postJson(fetchImpl, ORDERS_URL, { action: 'confirm_pix', orderId },
    'Não foi possível confirmar o Pix. Tente novamente.')
}

export function cancelOrder(orderId, { fetchImpl = fetch } = {}) {
  return postJson(fetchImpl, ORDERS_URL, { action: 'cancel', orderId },
    'Não foi possível cancelar o pedido. Tente novamente.')
}

export function setFulfillment(orderId, orderStatus, { fetchImpl = fetch } = {}) {
  return postJson(fetchImpl, ORDERS_URL, { action: 'fulfillment', orderId, orderStatus },
    'Não foi possível salvar o status do pedido. Tente novamente.')
}

export function markProductSold(productId, { fetchImpl = fetch } = {}) {
  return postJson(fetchImpl, MARK_SOLD_URL, { productId },
    'Não foi possível marcar a bolsa como vendida. Tente novamente.')
}

// Editar → Vendida: the product PUT/POST cannot set "sold", so save the other
// fields with the old status first, then call mark-sold.
export function productSavePlan(product, previousStatus) {
  const wantsSold = product.status === 'sold'
  const alreadySold = previousStatus === 'sold'
  if (!wantsSold || alreadySold) return { body: product, thenMarkSold: false }
  return { body: { ...product, status: previousStatus ?? 'available' }, thenMarkSold: true }
}
