export function cartContentsChanged(previousIds, nextIds) {
  return previousIds.length !== nextIds.length || previousIds.some((id, index) => id !== nextIds[index])
}

export function calculateCheckoutTotal(subtotal, selectedOption) {
  if (!selectedOption) return null
  return subtotal + (selectedOption.free ? 0 : Number(selectedOption.price))
}

export function getEmptyCheckoutMessage(items, reservationNotice) {
  if (items.length) return ''
  return reservationNotice === 'Sua reserva expirou.' ? reservationNotice : 'Seu carrinho está vazio.'
}

// 5K: "Cartão em até 3x" is greyed out only when we know both numbers and the order
// total (bags + shipping) is below the minimum. Unknown minimum → not greyed out (the Worker decides).
export function cardLinkBelowMinimum(totalCents, minCents) {
  if (!Number.isSafeInteger(minCents) || minCents <= 0) return false
  if (!Number.isSafeInteger(totalCents)) return false
  return totalCents < minCents
}

export function shouldShowCheckoutDetails(items) {
  return items.length > 0
}
