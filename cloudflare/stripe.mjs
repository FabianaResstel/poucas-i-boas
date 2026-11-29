const STRIPE_API_BASE = 'https://api.stripe.com/v1/'
const SIGNATURE_TOLERANCE_SECONDS = 5 * 60
const MAX_WEBHOOK_BODY_BYTES = 1024 * 1024

export class StripeError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

export function assertStripeConfiguration(env) {
  const secretKey = env.STRIPE_SECRET_KEY
  if (typeof secretKey !== 'string' || !secretKey.startsWith('sk_')) {
    throw new StripeError(503, 'O pagamento com cartão não está configurado.')
  }
  if (env.PAYMENTS_MODE === 'test' && secretKey.startsWith('sk_live_')) {
    throw new StripeError(503, 'A chave Stripe não corresponde ao modo de teste.')
  }
  return secretKey
}

function makeCheckoutForm(order, { origin, expiresAtSeconds }) {
  const items = Array.isArray(order.items) ? order.items : []
  if (!items.length || !Number.isSafeInteger(order.totalCents) || order.totalCents < 0) {
    throw new StripeError(422, 'O pedido armazenado não pode ser enviado ao cartão.')
  }
  const lines = items.map((item) => ({ name: item.name, amount: item.unitPriceCents }))
  if (order.shippingAmountCents > 0) {
    lines.push({ name: `Frete ${order.shippingOption}`, amount: order.shippingAmountCents })
  }
  if (lines.some((line) => typeof line.name !== 'string' || !line.name.trim()
    || !Number.isSafeInteger(line.amount) || line.amount < 0)) {
    throw new StripeError(422, 'O pedido armazenado contém um item inválido.')
  }
  if (lines.reduce((sum, line) => sum + line.amount, 0) !== order.totalCents) {
    throw new StripeError(422, 'O total do pedido armazenado não confere.')
  }

  const summary = items.map((item) => item.name).join(', ').slice(0, 450)
  const form = new URLSearchParams()
  form.set('mode', 'payment')
  form.set('payment_method_types[0]', 'card')
  form.set('client_reference_id', order.id)
  form.set('customer_email', order.customerEmail)
  form.set('success_url', `${origin}/checkout/success?session_id={CHECKOUT_SESSION_ID}&order_id=${encodeURIComponent(order.id)}`)
  form.set('cancel_url', `${origin}/checkout/cancel?order_id=${encodeURIComponent(order.id)}`)
  form.set('expires_at', String(expiresAtSeconds))
  form.set('metadata[order_id]', order.id)
  form.set('metadata[order_number]', String(order.orderNumber))
  form.set('metadata[items_summary]', summary)
  lines.forEach((line, index) => {
    form.set(`line_items[${index}][price_data][currency]`, 'brl')
    form.set(`line_items[${index}][price_data][unit_amount]`, String(line.amount))
    form.set(`line_items[${index}][price_data][product_data][name]`, line.name)
    form.set(`line_items[${index}][quantity]`, '1')
  })
  return form
}

async function stripeApiRequest(path, { secretKey, method = 'GET', body, fetchImpl = fetch }) {
  let response
  try {
    response = await fetchImpl(new URL(path.replace(/^\//, ''), STRIPE_API_BASE), {
      method,
      headers: {
        Authorization: `Bearer ${secretKey}`,
        ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
      },
      ...(body ? { body: body.toString() } : {}),
      signal: AbortSignal.timeout(10000),
    })
  } catch {
    throw new StripeError(503, 'Não foi possível iniciar o pagamento com cartão agora.')
  }
  const data = await response.json().catch(() => null)
  if (!response.ok || !data || typeof data !== 'object') {
    throw new StripeError(503, 'Não foi possível iniciar o pagamento com cartão agora.')
  }
  return data
}

export async function createStripeCheckoutSession({ order, env, origin, expiresAtSeconds, fetchImpl = fetch }) {
  const secretKey = assertStripeConfiguration(env)
  if (!Number.isSafeInteger(expiresAtSeconds)) throw new StripeError(422, 'Validade do checkout inválida.')
  const form = makeCheckoutForm(order, { origin, expiresAtSeconds })
  const session = await stripeApiRequest('/checkout/sessions', {
    secretKey,
    method: 'POST',
    body: form,
    fetchImpl,
  })
  if (typeof session.id !== 'string' || !session.id.startsWith('cs_')
    || typeof session.url !== 'string' || !session.url.startsWith('https://checkout.stripe.com/')) {
    throw new StripeError(503, 'O provedor não retornou um checkout válido.')
  }
  return session
}

export async function retrieveStripeCheckoutSession({ sessionId, env, fetchImpl = fetch }) {
  const secretKey = assertStripeConfiguration(env)
  if (typeof sessionId !== 'string' || !sessionId.startsWith('cs_')) return null
  return stripeApiRequest(`/checkout/sessions/${encodeURIComponent(sessionId)}`, {
    secretKey,
    fetchImpl,
  })
}

export async function expireStripeCheckoutSession({ sessionId, env, fetchImpl = fetch }) {
  const secretKey = assertStripeConfiguration(env)
  if (typeof sessionId !== 'string' || !sessionId.startsWith('cs_')) return null
  return stripeApiRequest(`/checkout/sessions/${encodeURIComponent(sessionId)}/expire`, {
    secretKey,
    method: 'POST',
    body: new URLSearchParams(),
    fetchImpl,
  })
}

function toHex(bytes) {
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function constantTimeEqual(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false
  let mismatch = left.length ^ right.length
  const maxLength = Math.max(left.length, right.length)
  for (let index = 0; index < maxLength; index += 1) {
    mismatch |= (left.charCodeAt(index) || 0) ^ (right.charCodeAt(index) || 0)
  }
  return mismatch === 0
}

export async function verifyStripeSignature(rawBody, signatureHeader, webhookSecret, {
  nowSeconds = Math.floor(Date.now() / 1000),
  toleranceSeconds = SIGNATURE_TOLERANCE_SECONDS,
} = {}) {
  if (typeof rawBody !== 'string' || new TextEncoder().encode(rawBody).length > MAX_WEBHOOK_BODY_BYTES
    || typeof signatureHeader !== 'string' || signatureHeader.length > 2048
    || typeof webhookSecret !== 'string' || !webhookSecret.startsWith('whsec_')) return false

  let timestamp = null
  const signatures = []
  for (const part of signatureHeader.split(',')) {
    const [key, value] = part.split('=', 2)
    if (key === 't' && /^\d+$/.test(value ?? '')) timestamp = Number(value)
    if (key === 'v1' && /^[0-9a-f]{64}$/i.test(value ?? '')) signatures.push(value.toLowerCase())
  }
  if (!Number.isSafeInteger(timestamp) || !signatures.length
    || nowSeconds - timestamp > toleranceSeconds
    || timestamp - nowSeconds > toleranceSeconds) return false

  const encoder = new TextEncoder()
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(webhookSecret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const expected = toHex(await crypto.subtle.sign('HMAC', key, encoder.encode(`${timestamp}.${rawBody}`)))
  return signatures.some((signature) => constantTimeEqual(signature, expected))
}

export { SIGNATURE_TOLERANCE_SECONDS }
