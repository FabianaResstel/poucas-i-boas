// Dashboard order helpers (no React). Every request function takes an optional
// `fetchImpl` so tests can pass a fake fetch; nothing here talks to Stripe.

export const ORDERS_URL = '/api/admin/orders'
export const MARK_SOLD_URL = '/api/admin/products/mark-sold'

// Order statuses the seller may pick by hand, and only once the order is paid.
export const MANUAL_FULFILLMENT_STATUSES = ['Em preparação', 'Enviado', 'Entregue']

export const PAYMENT_STATUS_LABELS = {
  aguardando_pix: 'Aguardando Pix',
  aguardando_cartao: 'Aguardando cartão',
  aguardando_link_cartao: 'Aguardando cartão (link)',
  pago: 'Pago',
  expirado: 'Expirado',
  cancelado: 'Cancelado',
}

export const PAYMENT_METHOD_LABELS = { pix: 'Pix', card: 'Cartão', card_link: 'Cartão – link' }

// Statuses the seller confirms by hand (Pix and the manual card link).
const WAITING_MANUAL_STATUS = { pix: 'aguardando_pix', card_link: 'aguardando_link_cartao' }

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
  const method = order?.paymentMethod
  const isPix = method === 'pix'
  const isCardLink = method === 'card_link'
  const waitingStatus = WAITING_MANUAL_STATUS[method]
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
    // Card link: same rules as Pix (confirm, late confirm if the bag is free, cancel while waiting).
    confirmCardLink: isCardLink && (status === 'aguardando_link_cartao' || status === 'expirado'),
    lateCardLink: isCardLink && status === 'expirado',
    cancel: Boolean(waitingStatus) && status === waitingStatus,
    canChangeFulfillment: isPaid,
    fulfillmentChoices,
  }
}

export function needsAttention(orders) {
  return (orders ?? []).filter((order) => ['aguardando_pix', 'aguardando_link_cartao'].includes(order?.paymentStatus))
}

export function countByPaymentStatus(orders, status) {
  return (orders ?? []).filter((order) => order?.paymentStatus === status).length
}

// Card link orders: the 24h reservation is over (status "expirado", or the end time has passed).
export function reservationExpired(order, now = Date.now()) {
  if (order?.paymentMethod !== 'card_link') return false
  if (order.paymentStatus === 'expirado') return true
  if (order.paymentStatus !== 'aguardando_link_cartao' || !order.reservationExpiresAt) return false
  const end = Date.parse(order.reservationExpiresAt)
  return Number.isFinite(end) && end <= now
}

// Configurações → "Valor mínimo para cartão em 3x": the field is in reais, the server stores centavos.
export function minCentsToField(cents) {
  const value = Number(cents)
  if (!Number.isSafeInteger(value) || value <= 0) return '0'
  return (value / 100).toFixed(2)
}

// '' or 0 → 0 (no minimum). Negative or not a number → null (refused before saving).
export function minFieldToCents(text) {
  const clean = String(text ?? '').trim().replace(',', '.')
  if (!clean) return 0
  if (!/^\d+(\.\d{1,2})?$/.test(clean)) return null
  const cents = Math.round(Number(clean) * 100)
  return Number.isSafeInteger(cents) ? cents : null
}

// "Copiar valor": just the number in Brazilian format, e.g. 123,45 (easy to paste in PagBank/Ton).
export function amountForLink(cents) {
  const value = Number.isFinite(Number(cents)) ? Number(cents) / 100 : 0
  return new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false }).format(value)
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

// One shared server action for Pix and card link (5K).
export function confirmPayment(orderId, { fetchImpl = fetch } = {}) {
  return postJson(fetchImpl, ORDERS_URL, { action: 'confirm_payment', orderId },
    'Não foi possível confirmar o pagamento. Tente novamente.')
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
