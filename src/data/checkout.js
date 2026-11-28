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

export function shouldShowCheckoutDetails(items) {
  return items.length > 0
}
