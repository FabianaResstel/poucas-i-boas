import { createHash, timingSafeEqual } from 'node:crypto'
import { formatOrderNumber } from './payment-settings.mjs'

const paymentStatuses = new Set([
  'aguardando_pix',
  'aguardando_cartao',
  'aguardando_link_cartao',
  'pago',
  'expirado',
  'cancelado',
])
const fulfillmentStatuses = new Set([
  'Aguardando pagamento',
  'Em preparação',
  'Enviado',
  'Entregue',
  'Cancelado',
])
// The waiting status of each payment method. `card_link` (5K) is the manual card link
// ("Cartão em até 3x sem juros"), confirmed by hand like Pix.
const waitingStatusByMethod = {
  pix: 'aguardando_pix',
  card: 'aguardando_cartao',
  card_link: 'aguardando_link_cartao',
}
const pendingStatuses = Object.values(waitingStatusByMethod)
// Methods the seller confirms by hand in the dashboard.
const manualPaymentMethods = ['pix', 'card_link']
const closedPaymentStatuses = ['cancelado', 'expirado']
// Statuses the seller may pick by hand, and only once payment is `pago`.
const manualFulfillmentStatuses = new Set(['Em preparação', 'Enviado', 'Entregue'])
const latePixUnavailable = 'Bolsa não está mais disponível – devolva o Pix ao cliente'
const lateCardLinkUnavailable = 'Bolsa não está mais disponível – devolva o pagamento ao cliente'
const cardPaymentInProgress = 'Pagamento por cartão em andamento'
const fulfillmentErrors = {
  automatic: 'O status "Aguardando pagamento" muda sozinho e não pode ser escolhido.',
  useCancel: 'Para cancelar, use o botão Cancelar pedido.',
  closed: 'Pedido cancelado ou expirado não pode ser alterado.',
  unpaid: 'Confirme o pagamento antes de mudar o status do pedido.',
}

function json(data, status = 200) {
  return Response.json(data, {
    status,
    headers: { 'Cache-Control': 'no-store' },
  })
}

function fixedError(status, message) {
  return json({ error: message }, status)
}

async function readJson(request) {
  try {
    return await request.json()
  } catch {
    return null
  }
}

function equalSecret(actual, expected) {
  if (typeof actual !== 'string' || !actual || typeof expected !== 'string' || !expected) return false
  const actualDigest = createHash('sha256').update(actual, 'utf8').digest()
  const expectedDigest = createHash('sha256').update(expected, 'utf8').digest()
  return timingSafeEqual(actualDigest, expectedDigest)
}

function hasValidWorkerSecret(request, expected) {
  return equalSecret(request.headers.get('X-Worker-Secret'), expected)
}

function isSafeId(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 128
}

function isCents(value) {
  return Number.isSafeInteger(value) && value >= 0
}

function validCreateOrder(order) {
  if (!order || typeof order !== 'object' || !isSafeId(order.id)) return false
  if (typeof order.customerAccessTokenHash !== 'string'
    || !/^[0-9a-f]{64}$/.test(order.customerAccessTokenHash)) return false
  if (typeof order.customerName !== 'string' || !order.customerName.trim()
    || typeof order.customerEmail !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(order.customerEmail)
    || typeof order.customerPhone !== 'string' || !order.customerPhone.trim()) return false
  if (!order.shippingAddress || typeof order.shippingAddress !== 'object' || Array.isArray(order.shippingAddress)) return false
  if (typeof order.shippingOption !== 'string' || !order.shippingOption.trim()) return false
  if (!isCents(order.shippingAmountCents) || !isCents(order.bagsSubtotalCents)
    || !isCents(order.pixDiscountCents ?? 0) || !isCents(order.totalCents)) return false
  if (order.totalCents !== order.bagsSubtotalCents - (order.pixDiscountCents ?? 0) + order.shippingAmountCents) return false
  if (order.pixDiscountCents && order.paymentMethod !== 'pix') return false
  if (order.pixDiscountCents > order.bagsSubtotalCents) return false
  if (!Object.hasOwn(waitingStatusByMethod, order.paymentMethod)) return false
  if (order.paymentStatus !== waitingStatusByMethod[order.paymentMethod]) return false
  if (order.orderStatus !== 'Aguardando pagamento') return false
  if (!Array.isArray(order.items) || !order.items.length) return false
  const seen = new Set()
  return order.items.every((item) => {
    if (!item || !isSafeId(item.productId) || seen.has(item.productId)
      || typeof item.name !== 'string' || !item.name.trim()
      || !isCents(item.unitPriceCents)) return false
    seen.add(item.productId)
    return true
  })
}

function orderSummary(row) {
  return {
    id: row.id,
    orderNumber: formatOrderNumber(Number(row.order_number)),
    paymentStatus: row.payment_status,
    orderStatus: row.order_status,
    totalCents: Number(row.total_cents),
    bagsSubtotalCents: Number(row.bags_subtotal_cents),
    pixDiscountCents: Number(row.pix_discount_cents),
    itemProductIds: (row.items ?? []).map((item) => item.productId),
  }
}

function internalStripeOrder(row) {
  return {
    ...orderSummary(row),
    paymentMethod: row.payment_method,
    customerEmail: row.customer_email,
    totalCents: Number(row.total_cents),
    shippingOption: row.shipping_option,
    shippingAmountCents: Number(row.shipping_amount_cents),
    items: row.items,
    stripeSessionId: row.stripe_session_id,
    paymentExpiresAt: row.payment_expires_at,
    reservationExpiresAt: row.reservation_expires_at,
    customerAccessTokenHash: row.customer_access_token_hash,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function adminOrder(row) {
  return {
    ...orderSummary(row),
    customerName: row.customer_name,
    customerEmail: row.customer_email,
    customerPhone: row.customer_phone,
    shippingAddress: row.shipping_address,
    shippingOption: row.shipping_option,
    shippingAmountCents: Number(row.shipping_amount_cents),
    bagsSubtotalCents: Number(row.bags_subtotal_cents),
    pixDiscountCents: Number(row.pix_discount_cents),
    paymentMethod: row.payment_method,
    items: row.items,
    paymentExpiresAt: row.payment_expires_at,
    reservationExpiresAt: row.reservation_expires_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function reservationRelease(productIds, orderId) {
  return {
    type: 'release',
    productIds: [...new Set(productIds)],
    ...(orderId ? { orderId } : {}),
  }
}

async function withTransaction(pool, callback) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const result = await callback(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    try {
      await client.query('ROLLBACK')
    } catch {
      // Preserve the original operation failure.
    }
    throw error
  } finally {
    client.release()
  }
}

async function lockOrder(client, id) {
  const { rows } = await client.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [id])
  return rows[0] ?? null
}

function transitionPayment(row, nextStatus, {
  cancelOrder = false,
  prepare = false,
  allowLatePix = false,
  allowStripePaid = false,
} = {}) {
  if (!paymentStatuses.has(nextStatus)) return { error: 'Status de pagamento inválido.' }
  if (row.payment_status === nextStatus) return { row, changed: false }
  if (['cancelado', 'expirado'].includes(row.payment_status)
    && ['cancelado', 'expirado'].includes(nextStatus)) return { row, changed: false }
  if (allowLatePix && row.payment_status === 'expirado' && manualPaymentMethods.includes(row.payment_method)
    && nextStatus === 'pago') {
    return { nextStatus, orderStatus: prepare ? 'Em preparação' : row.order_status, changed: true }
  }
  if (allowStripePaid && row.payment_status === 'cancelado' && row.payment_method === 'card' && nextStatus === 'pago') {
    return { nextStatus, orderStatus: prepare ? 'Em preparação' : row.order_status, changed: true }
  }
  if (!pendingStatuses.includes(row.payment_status)) return { error: 'O pedido não permite essa alteração.' }
  if (pendingStatuses.includes(nextStatus)) {
    return { error: 'O pedido não permite essa alteração.' }
  }
  const orderStatus = cancelOrder
    ? 'Cancelado'
    : prepare && row.order_status === 'Aguardando pagamento'
      ? 'Em preparação'
      : row.order_status
  return { nextStatus, orderStatus, changed: true }
}

async function updatePayment(client, row, nextStatus, options) {
  const transition = transitionPayment(row, nextStatus, options)
  if (transition.error) return transition
  if (!transition.changed) return { row, changed: false }
  const { rows } = await client.query(`
    UPDATE orders
    SET payment_status = $2, order_status = $3, updated_at = NOW()
    WHERE id = $1
    RETURNING *
  `, [row.id, transition.nextStatus, transition.orderStatus])
  return { row: rows[0], changed: true }
}

async function createInternalOrder(pool, order) {
  if (!validCreateOrder(order)) return fixedError(400, 'Dados do pedido inválidos.')
  return withTransaction(pool, async (client) => {
    const { rows: inserted } = await client.query(`
      INSERT INTO orders (
        id, customer_name, customer_email, customer_phone, shipping_address,
        shipping_option, shipping_amount_cents, bags_subtotal_cents,
        pix_discount_cents, total_cents, payment_method, payment_status,
        order_status, items, stripe_session_id, payment_expires_at,
        reservation_expires_at, customer_access_token_hash
      ) VALUES (
        $1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10, $11, $12,
        $13, $14::jsonb, $15, $16, $17, $18
      )
      ON CONFLICT (id) DO NOTHING
      RETURNING *
    `, [
      order.id,
      order.customerName.trim(),
      order.customerEmail.trim(),
      order.customerPhone.trim(),
      JSON.stringify(order.shippingAddress),
      order.shippingOption.trim(),
      order.shippingAmountCents,
      order.bagsSubtotalCents,
      order.pixDiscountCents ?? 0,
      order.totalCents,
      order.paymentMethod,
      order.paymentStatus,
      order.orderStatus,
      JSON.stringify(order.items),
      order.stripeSessionId ?? null,
      order.paymentExpiresAt ?? null,
      order.reservationExpiresAt ?? null,
      order.customerAccessTokenHash,
    ])
    if (inserted[0]) return json({ order: orderSummary(inserted[0]) }, 201)
    const existing = await lockOrder(client, order.id)
    if (!existing) return fixedError(409, 'Não foi possível criar o pedido.')
    return json({ order: orderSummary(existing), idempotent: true })
  })
}

async function mutateInternalOrder(pool, body) {
  if (!body || !isSafeId(body.orderId)) return fixedError(400, 'Pedido inválido.')
  if (body.action === 'checkout_session') {
    if (typeof body.stripeSessionId !== 'string' || !body.stripeSessionId.startsWith('cs_')
      || typeof body.paymentExpiresAt !== 'string' || !Number.isFinite(Date.parse(body.paymentExpiresAt))
      || typeof body.reservationExpiresAt !== 'string' || !Number.isFinite(Date.parse(body.reservationExpiresAt))) {
      return fixedError(400, 'Sessão de cartão inválida.')
    }
    return withTransaction(pool, async (client) => {
      const row = await lockOrder(client, body.orderId)
      if (!row) return fixedError(404, 'Pedido não encontrado.')
      if (row.payment_method !== 'card' || row.payment_status !== 'aguardando_cartao') {
        return fixedError(409, 'O pedido não está aguardando cartão.')
      }
      if (row.stripe_session_id && row.stripe_session_id !== body.stripeSessionId) {
        return fixedError(409, 'O pedido já possui uma sessão de cartão.')
      }
      const { rows } = await client.query(`
        UPDATE orders SET stripe_session_id = $2,
          payment_expires_at = $3::timestamptz,
          reservation_expires_at = $4::timestamptz,
          updated_at = NOW()
        WHERE id = $1 RETURNING *
      `, [body.orderId, body.stripeSessionId, body.paymentExpiresAt, body.reservationExpiresAt])
      return json({ order: orderSummary(rows[0]), idempotent: Boolean(row.stripe_session_id) })
    })
  }
  const actions = {
    mark_paid: { status: 'pago', prepare: true },
    cancel: { status: 'cancelado', cancelOrder: true },
    expire: { status: 'expirado', cancelOrder: true },
  }
  const action = actions[body.action]
  const requestedStatus = body.action === 'payment_status' ? body.paymentStatus : action?.status
  if (!requestedStatus || !paymentStatuses.has(requestedStatus)) {
    return fixedError(400, 'Ação de pagamento inválida.')
  }

  return withTransaction(pool, async (client) => {
    const row = await lockOrder(client, body.orderId)
    if (!row) return fixedError(404, 'Pedido não encontrado.')
    if (body.action === 'expire' && row.payment_status === 'pago') {
      return json({
        order: orderSummary(row),
        idempotent: true,
        reservationAction: reservationRelease((row.items ?? []).map((item) => item.productId), row.id),
      })
    }
    if (body.action === 'expire' && row.payment_method === 'card' && row.payment_status === 'cancelado') {
      return json({
        order: orderSummary(row),
        idempotent: true,
        reservationAction: { type: 'keep', orderId: row.id, productIds: (row.items ?? []).map((item) => item.productId) },
      })
    }
    const result = await updatePayment(client, row, requestedStatus, {
      cancelOrder: action?.cancelOrder ?? requestedStatus === 'cancelado',
      prepare: action?.prepare ?? requestedStatus === 'pago',
      allowStripePaid: body.action === 'mark_paid',
    })
    if (result.error) return fixedError(409, result.error)
    const summary = orderSummary(result.row)
    if (requestedStatus === 'pago') {
      await client.query(
        "UPDATE products SET status = 'sold', updated_at = NOW() WHERE id = ANY($1::text[])",
        [summary.itemProductIds],
      )
    }
    return json({
      order: summary,
      idempotent: !result.changed,
      reservationAction: body.action === 'cancel'
        ? { type: 'keep', orderId: body.orderId, productIds: summary.itemProductIds }
        : body.action === 'expire' && result.row.payment_method === 'card' && result.row.payment_status === 'cancelado'
          ? { type: 'keep', orderId: body.orderId, productIds: summary.itemProductIds }
      : requestedStatus === 'pago' || requestedStatus === 'expirado' || requestedStatus === 'cancelado'
          ? reservationRelease(summary.itemProductIds, body.orderId)
          : null,
    })
  })
}

function listOrders(pool) {
  return pool.query('SELECT * FROM orders ORDER BY created_at DESC, order_number DESC')
    .then(({ rows }) => json({ orders: rows.map(adminOrder) }))
}

async function changeFulfillment(pool, body) {
  if (!isSafeId(body?.orderId) || !fulfillmentStatuses.has(body?.orderStatus)) {
    return fixedError(400, 'Status do pedido inválido.')
  }
  return withTransaction(pool, async (client) => {
    const row = await lockOrder(client, body.orderId)
    if (!row) return fixedError(404, 'Pedido não encontrado.')
    if (row.order_status === body.orderStatus) return json({ order: adminOrder(row), idempotent: true })
    if (body.orderStatus === 'Aguardando pagamento') return fixedError(409, fulfillmentErrors.automatic)
    if (body.orderStatus === 'Cancelado') return fixedError(409, fulfillmentErrors.useCancel)
    if (closedPaymentStatuses.includes(row.payment_status)) return fixedError(409, fulfillmentErrors.closed)
    if (row.payment_status !== 'pago' || !manualFulfillmentStatuses.has(body.orderStatus)) {
      return fixedError(409, fulfillmentErrors.unpaid)
    }
    const { rows } = await client.query(`
      UPDATE orders SET order_status = $2, updated_at = NOW()
      WHERE id = $1 RETURNING *
    `, [row.id, body.orderStatus])
    return json({ order: adminOrder(rows[0]), idempotent: false })
  })
}

// Seller confirms a manual payment (Pix or card link), also late (after the 24h hold).
async function confirmManualPayment(pool, body, checkAvailability) {
  if (!isSafeId(body?.orderId)) return fixedError(400, 'Pedido inválido.')
  return withTransaction(pool, async (client) => {
    const row = await lockOrder(client, body.orderId)
    if (!row) return fixedError(404, 'Pedido não encontrado.')
    if (row.payment_status === 'pago') return json({
      order: adminOrder(row),
      idempotent: true,
      reservationAction: reservationRelease((row.items ?? []).map((item) => item.productId), row.id),
    })
    if (!manualPaymentMethods.includes(row.payment_method)
      || ![waitingStatusByMethod[row.payment_method], 'expirado'].includes(row.payment_status)) {
      return fixedError(409, 'O pedido não está aguardando confirmação de pagamento.')
    }
    const lateUnavailable = row.payment_method === 'pix' ? latePixUnavailable : lateCardLinkUnavailable

    const late = row.payment_status === 'expirado'
      || !row.reservation_expires_at
      || new Date(row.reservation_expires_at).getTime() <= Date.now()
    const productIds = [...new Set((row.items ?? []).map((item) => item.productId))]
    if (late) {
      const { rows: products } = await client.query(
        'SELECT id, status FROM products WHERE id = ANY($1::text[])',
        [productIds],
      )
      if (products.length !== productIds.length || products.some((product) => product.status !== 'available')) {
        return fixedError(409, lateUnavailable)
      }
      if (!checkAvailability) return fixedError(503, 'Não foi possível confirmar a disponibilidade agora.')
      let available
      try {
        available = await checkAvailability({ orderId: row.id, productIds })
      } catch {
        return fixedError(503, 'Não foi possível confirmar a disponibilidade agora.')
      }
      if (available !== true) return fixedError(409, lateUnavailable)
    }

    const result = await updatePayment(client, row, 'pago', { prepare: true, allowLatePix: late })
    if (result.error) return fixedError(409, result.error)
    await client.query(
      "UPDATE products SET status = 'sold', updated_at = NOW() WHERE id = ANY($1::text[])",
      [productIds],
    )
    return json({
      order: adminOrder(result.row),
      idempotent: !result.changed,
      reservationAction: reservationRelease(productIds, row.id),
    })
  })
}

async function cancelDashboardOrder(pool, body) {
  if (!isSafeId(body?.orderId)) return fixedError(400, 'Pedido inválido.')
  return withTransaction(pool, async (client) => {
    const row = await lockOrder(client, body.orderId)
    if (!row) return fixedError(404, 'Pedido não encontrado.')
    if (row.payment_status === 'pago') return fixedError(409, 'Não é possível cancelar um pedido pago por esta ação.')
    if (row.payment_method === 'card') {
      // The customer can still pay an open Stripe session; Stripe expiry/cron release the bag.
      if (pendingStatuses.includes(row.payment_status)) return fixedError(409, cardPaymentInProgress)
      // Already closed card order: nothing to do, and keep the customer's normal reservation.
      return json({ order: adminOrder(row), idempotent: true, reservationAction: null })
    }
    if (row.payment_status === 'cancelado') return json({
      order: adminOrder(row),
      idempotent: true,
      reservationAction: reservationRelease((row.items ?? []).map((item) => item.productId), row.id),
    })
    const result = await updatePayment(client, row, 'cancelado', { cancelOrder: true })
    if (result.error) return fixedError(409, result.error)
    return json({
      order: adminOrder(result.row),
      idempotent: !result.changed,
      reservationAction: reservationRelease((row.items ?? []).map((item) => item.productId), row.id),
    })
  })
}

async function markSold(pool, body) {
  if (!isSafeId(body?.productId)) return fixedError(400, 'Bolsa inválida.')
  return withTransaction(pool, async (client) => {
    const { rows: productRows } = await client.query(
      'SELECT id, status FROM products WHERE id = $1 FOR UPDATE',
      [body.productId],
    )
    if (!productRows[0]) return fixedError(404, 'Bolsa não encontrada.')
    const product = productRows[0]
    const { rows: openOrders } = await client.query(`
      SELECT * FROM orders
      WHERE payment_status = ANY($2::text[])
        AND items @> $1::jsonb
      FOR UPDATE
    `, [JSON.stringify([{ productId: body.productId }]), pendingStatuses])
    if (openOrders.some((order) => order.payment_status === 'aguardando_cartao')) {
      return fixedError(409, cardPaymentInProgress)
    }
    if (openOrders.length > 1) return fixedError(409, 'Há mais de um pedido aberto para esta bolsa.')

    let order = null
    let productIds = [product.id]
    if (openOrders[0]) {
      order = openOrders[0]
      productIds = [...new Set((order.items ?? []).map((item) => item.productId))]
      const result = await updatePayment(client, order, 'pago', { prepare: true })
      if (result.error) return fixedError(409, result.error)
      order = result.row
      await client.query(
        "UPDATE products SET status = 'sold', updated_at = NOW() WHERE id = ANY($1::text[])",
        [productIds],
      )
    } else if (product.status !== 'sold') {
      const { rows } = await client.query(`
        UPDATE products SET status = 'sold', updated_at = NOW()
        WHERE id = $1 RETURNING id, status
      `, [product.id])
      productRows[0] = rows[0]
    } else {
      const { rows: paidOrders } = await client.query(`
        SELECT * FROM orders
        WHERE payment_status = 'pago' AND items @> $1::jsonb
        ORDER BY created_at DESC
        LIMIT 1
        FOR UPDATE
      `, [JSON.stringify([{ productId: body.productId }])])
      if (paidOrders[0]) {
        order = paidOrders[0]
        productIds = [...new Set((order.items ?? []).map((item) => item.productId))]
      }
    }
    return json({
      product: { id: product.id, status: 'sold' },
      ...(order ? { order: orderSummary(order) } : {}),
      idempotent: product.status === 'sold',
      reservationAction: reservationRelease(productIds, order?.id),
    })
  })
}

export function createOrdersApi({ pool, getUser, workerSecret, checkLatePixAvailability, logger = console }) {
  async function requireAdmin() {
    let user
    try {
      user = await getUser()
    } catch {
      return fixedError(401, 'Entre no painel para continuar.')
    }
    if (!user) return fixedError(401, 'Entre no painel para continuar.')
    if (!user.roles?.includes('admin')) return fixedError(403, 'Você não tem permissão para acessar os pedidos.')
    return null
  }

  async function guarded(operation) {
    try {
      return await operation()
    } catch {
      logger.error('Orders API operation failed')
      return fixedError(500, 'Não foi possível processar o pedido.')
    }
  }

  return {
    async internal(request) {
      if (!hasValidWorkerSecret(request, workerSecret)) return fixedError(401, 'Não autorizado.')
      if (request.method === 'GET') {
        const orderId = new URL(request.url).searchParams.get('orderId')
        if (!isSafeId(orderId)) return fixedError(400, 'Pedido inválido.')
        return guarded(async () => {
          const { rows } = await pool.query('SELECT * FROM orders WHERE id = $1', [orderId])
          if (!rows[0]) return fixedError(404, 'Pedido não encontrado.')
          return json({ order: internalStripeOrder(rows[0]) })
        })
      }
      if (!['POST', 'PATCH'].includes(request.method)) return fixedError(405, 'Método não permitido.')
      return guarded(async () => {
        const body = await readJson(request)
        if (!body) return fixedError(400, 'O conteúdo enviado não é um JSON válido.')
        if (request.method === 'POST' && body.action === 'create') return createInternalOrder(pool, body.order)
        if (request.method === 'PATCH') return mutateInternalOrder(pool, body)
        return fixedError(400, 'Ação interna inválida.')
      })
    },

    async dashboard(request) {
      const authError = await requireAdmin()
      if (authError) return authError
      if (!['GET', 'PATCH', 'POST'].includes(request.method)) return fixedError(405, 'Método não permitido.')
      return guarded(async () => {
        if (request.method === 'GET') return listOrders(pool)
        const body = await readJson(request)
        if (!body) return fixedError(400, 'O conteúdo enviado não é um JSON válido.')
        if (body.action === 'fulfillment') return changeFulfillment(pool, body)
        // One shared action for Pix and card link; `confirm_pix` is kept for the current dashboard.
        if (body.action === 'confirm_payment' || body.action === 'confirm_pix') {
          return confirmManualPayment(pool, body, checkLatePixAvailability)
        }
        if (body.action === 'cancel') return cancelDashboardOrder(pool, body)
        return fixedError(400, 'Ação de pedido inválida.')
      })
    },

    async markSold(request) {
      const authError = await requireAdmin()
      if (authError) return authError
      if (request.method !== 'POST') return fixedError(405, 'Método não permitido.')
      return guarded(async () => {
        const body = await readJson(request)
        if (!body) return fixedError(400, 'O conteúdo enviado não é um JSON válido.')
        return markSold(pool, body)
      })
    },
  }
}

export { adminOrder, orderSummary }
