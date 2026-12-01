// 5K: manual card link ("Cartão em até 3x sem juros"). The seller sends a PagBank/Ton
// payment link on WhatsApp. This file has both WhatsApp messages:
// - customer -> store "send me the link" (public data only: order number, bag names, total);
// - store -> customer "here is the link, please pay within 24 hours" (admin dashboard only).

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

// Store -> customer message. The seller pastes the PagBank/Ton link in place of "[cole o link aqui]".
export function buildCardLinkSendMessage({ customerName, orderNumber, totalCents }) {
  if (typeof orderNumber !== 'string' || !orderNumber.trim()) throw new Error('Número do pedido inválido.')
  if (!Number.isSafeInteger(totalCents) || totalCents <= 0) throw new Error('Valor do pedido inválido.')
  const firstName = String(customerName ?? '').trim().split(/\s+/)[0]
  return `Olá${firstName ? `, ${firstName}` : ''}! Aqui está o link de pagamento seguro (PagBank ou Ton) do pedido ${orderNumber} `
    + `(${formatBrl(totalCents)}, em até 3x sem juros). `
    + 'Por favor, faça o pagamento em até 24 horas para garantir a sua bolsa. [cole o link aqui]'
}

// WhatsApp link to the customer's phone (typed at checkout) with the ready message.
// Brazilian numbers without the country code get 55 in front.
export function buildCardLinkSendUrl({ customerPhone, customerName, orderNumber, totalCents }) {
  let number = String(customerPhone ?? '').replace(/\D/g, '')
  if (!number) throw new Error('WhatsApp da cliente não informado.')
  if (number.length === 10 || number.length === 11) number = `55${number}`
  const message = buildCardLinkSendMessage({ customerName, orderNumber, totalCents })
  return `https://wa.me/${number}?text=${encodeURIComponent(message)}`
}
