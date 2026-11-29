export function reaisToCents(value) {
  const input = typeof value === 'number' && Number.isFinite(value) ? String(value) : value
  if (typeof input !== 'string' || !/^\d+(?:\.\d{1,2})?$/.test(input)) {
    throw new TypeError('Preço inválido.')
  }
  const [reais, centavos = ''] = input.split('.')
  const cents = Number(reais) * 100 + Number(centavos.padEnd(2, '0'))
  if (!Number.isSafeInteger(cents)) throw new TypeError('Preço fora do limite permitido.')
  return cents
}
