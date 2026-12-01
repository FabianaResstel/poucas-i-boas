// 5K: manual card link ("Cartão em até 3x sem juros"). The seller sends a PagBank/Ton
// payment link on WhatsApp. This file has the customer -> store "send me the link" message.
// Public data only: order number, bag names and the Worker total. Never customer details.

function formatBrl(cents) {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(cents / 100)
}

export function buildCardLinkRequestMessage({ orderNumber, itemNames, totalCents }) {
  if (typeof orderNumber !== 'string' || !orderNumber.trim()) throw new Error('Número do pedido inválido.')
  if (!Number.isSafeInteger(totalCents) || totalCents <= 0) throw new Error('Valor do pedido inválido.')
  const bags = (itemNames ?? []).filter(Boolean).join(', ')
  return `Olá! Fiz o pedido ${orderNumber}${bags ? ` (${bags})` : ''} e escolhi cartão em até 3x sem juros. `
    + `Total: ${formatBrl(totalCents)}. Pode me enviar o link de pagamento?`
}

// WhatsApp link to the store number with the ready message.
export function buildCardLinkRequestUrl({ sellerWhatsapp, orderNumber, itemNames, totalCents }) {
  const number = String(sellerWhatsapp ?? '').replace(/\D/g, '')
  if (!number) throw new Error('WhatsApp da loja não configurado.')
  const message = buildCardLinkRequestMessage({ orderNumber, itemNames, totalCents })
  return `https://wa.me/${number}?text=${encodeURIComponent(message)}`
}
