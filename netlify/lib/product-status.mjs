export const paidOrderBlocksAvailable = 'Esta bolsa tem um pedido pago. Não é possível voltar para "Disponível".'

export function canSetSoldWithGenericWrite(method, requestedStatus, currentStatus) {
  if (requestedStatus !== 'sold') return true
  return method === 'PUT' && currentStatus === 'sold'
}

// A sold bag may go back to "available" only when no paid order contains it.
export function canSetAvailableWithGenericWrite(requestedStatus, currentStatus, hasPaidOrder) {
  if (requestedStatus !== 'available' || currentStatus !== 'sold') return true
  return !hasPaidOrder
}

export async function productHasPaidOrder(pool, productId) {
  const { rows } = await pool.query(`
    SELECT 1 FROM orders
    WHERE payment_status = 'pago' AND items @> $1::jsonb
    LIMIT 1
  `, [JSON.stringify([{ productId }])])
  return rows.length > 0
}
