export function toSettings(row) {
  return {
    pixKey: row.pix_key,
    pixRecipient: row.pix_recipient,
    pixCity: row.pix_city ?? '',
    sellerWhatsapp: row.seller_whatsapp ?? '',
    originCep: row.origin_cep,
    boxLength: String(row.box_length_cm),
    boxWidth: String(row.box_width_cm),
    boxHeight: String(row.box_height_cm),
    boxWeight: String(row.box_weight_grams),
    bagsPerBox: String(row.bags_per_box),
    freePacItems: String(row.free_pac_item_threshold),
    deliveryMin: String(row.delivery_min_business_days),
    deliveryMax: String(row.delivery_max_business_days),
    // 5K: minimum order total (bags + shipping, centavos) for "Cartão em até 3x". 0 = no minimum.
    cardLinkMinCents: Number(row.card_link_min_cents ?? 0),
  }
}

export function validateSettings(settings) {
  if (!settings || typeof settings !== 'object') return 'Configurações inválidas.'
  if (typeof settings.pixKey !== 'string' || typeof settings.pixRecipient !== 'string'
    || typeof settings.pixCity !== 'string' || typeof settings.sellerWhatsapp !== 'string') {
    return 'Confira os dados do Pix e do WhatsApp.'
  }
  if (typeof settings.originCep !== 'string' || !/^\d{5}-?\d{3}$/.test(settings.originCep.trim())) {
    return 'Informe um CEP de origem válido.'
  }

  const numericFields = [
    ['boxLength', 'comprimento'],
    ['boxWidth', 'largura'],
    ['boxHeight', 'altura'],
    ['boxWeight', 'peso da caixa'],
    ['bagsPerBox', 'bolsas por caixa'],
    ['freePacItems', 'quantidade para frete PAC grátis'],
    ['deliveryMin', 'prazo mínimo'],
    ['deliveryMax', 'prazo máximo'],
  ]
  for (const [field, label] of numericFields) {
    const value = Number(settings[field])
    if (!Number.isFinite(value) || value < 0) return `Confira ${label}.`
  }
  // Optional: a save without it keeps the stored value.
  if (settings.cardLinkMinCents !== undefined
    && (!Number.isSafeInteger(settings.cardLinkMinCents) || settings.cardLinkMinCents < 0)) {
    return 'Confira o valor mínimo para cartão em 3x.'
  }
  if (Number(settings.bagsPerBox) < 1 || Number(settings.freePacItems) < 1
    || Number(settings.deliveryMin) < 1
    || Number(settings.deliveryMax) < Number(settings.deliveryMin)) {
    return 'Confira os limites de quantidade e o prazo de entrega.'
  }
  return null
}

export function formatOrderNumber(sequence) {
  if (!Number.isSafeInteger(Number(sequence)) || Number(sequence) < 1) {
    throw new TypeError('Número do pedido inválido.')
  }
  return `PB-${String(sequence).padStart(4, '0')}`
}
