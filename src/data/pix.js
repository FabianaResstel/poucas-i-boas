function utf8Length(value) {
  return new TextEncoder().encode(value).length
}

function tlv(tag, value) {
  const length = utf8Length(value)
  if (length > 99) throw new Error('Campo do Pix muito longo.')
  return `${tag}${String(length).padStart(2, '0')}${value}`
}

function cleanMerchantText(value, maxBytes) {
  const cleaned = String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9 .-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase()
  let result = ''
  for (const character of cleaned) {
    if (utf8Length(result + character) > maxBytes) break
    result += character
  }
  return result
}

export function formatPixAmount(cents) {
  if (!Number.isSafeInteger(cents) || cents <= 0) throw new Error('Valor do Pix inválido.')
  const reais = Math.floor(cents / 100)
  const centavos = String(cents % 100).padStart(2, '0')
  return `${reais}.${centavos}`
}

export function calculatePixAmounts(bagsSubtotalCents, shippingCents) {
  if (![bagsSubtotalCents, shippingCents].every((amount) => Number.isSafeInteger(amount) && amount >= 0)) {
    throw new Error('Valores do pedido inválidos.')
  }
  const discountCents = Math.floor((bagsSubtotalCents + 5) / 10)
  return {
    discountCents,
    totalCents: bagsSubtotalCents - discountCents + shippingCents,
  }
}

export function crc16Ccitt(value) {
  let crc = 0xffff
  for (const byte of new TextEncoder().encode(value)) {
    crc ^= byte << 8
    for (let bit = 0; bit < 8; bit += 1) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0')
}

export function buildPixPayload({ key, merchantName, city, amountCents, orderNumber }) {
  if (typeof key !== 'string' || !key.trim() || utf8Length(key.trim()) > 77) throw new Error('Chave Pix inválida.')
  if (typeof orderNumber !== 'string' || !orderNumber.trim()) throw new Error('Número do pedido inválido.')
  const name = cleanMerchantText(merchantName, 25)
  const merchantCity = cleanMerchantText(city, 15)
  if (!name || !merchantCity) throw new Error('Dados do recebedor Pix incompletos.')

  const merchantAccount = tlv('00', 'BR.GOV.BCB.PIX') + tlv('01', key.trim())
  const additionalData = tlv('05', orderNumber.trim().slice(0, 25))
  const payload = [
    tlv('00', '01'),
    tlv('01', '11'),
    tlv('26', merchantAccount),
    tlv('52', '0000'),
    tlv('53', '986'),
    tlv('54', formatPixAmount(amountCents)),
    tlv('58', 'BR'),
    tlv('59', name),
    tlv('60', merchantCity),
    tlv('62', additionalData),
    '6304',
  ].join('')
  return `${payload}${crc16Ccitt(payload)}`
}
