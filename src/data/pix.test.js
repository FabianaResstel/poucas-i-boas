import assert from 'node:assert/strict'
import test from 'node:test'
import QRCode from 'qrcode'
import { buildPixInstructions, buildPixPayload, calculatePixAmounts, crc16Ccitt, formatPixAmount, pixTransactionId } from './pix.js'

test('Pix amount uses the exact integer centavo value', () => {
  assert.equal(formatPixAmount(10500), '105.00')
  assert.equal(formatPixAmount(1), '0.01')
  assert.throws(() => formatPixAmount(0), /Valor do Pix inválido/)
})

test('Pix discount follows the Worker rounding and applies to bags, not shipping', () => {
  const result = calculatePixAmounts(30015, 2340)
  assert.deepEqual(result, { discountCents: 3002, totalCents: 29353 })
  assert.equal(result.totalCents, 30015 - 3002 + 2340)
})

test('BR Code contains the worker amount, order reference and valid CRC16', () => {
  const payload = buildPixPayload({
    key: 'francitacollistet@hotmail.com',
    merchantName: 'Francita Collistet',
    city: 'Vitória',
    amountCents: 29353,
    orderNumber: 'PB-0001',
  })
  assert.match(payload, /5406293\.53/)
  assert.match(payload, /0506PB0001/)
  assert.equal(payload.includes('PB-0001'), false)
  assert.equal(payload.slice(-8, -4), '6304')
  assert.equal(payload.slice(-4), crc16Ccitt(payload.slice(0, -4)))
  assert.equal(crc16Ccitt('123456789'), '29B1')
})

test('BR Code reference keeps only letters and numbers within the 25-character limit', () => {
  assert.equal(pixTransactionId('PB-0001'), 'PB0001')
  assert.equal(pixTransactionId('PB-12345'), 'PB12345')
  assert.equal(pixTransactionId(`PB-${'9'.repeat(40)}`).length, 25)
  assert.match(pixTransactionId('PB-0001 / teste!'), /^[A-Za-z0-9]{1,25}$/)
  assert.throws(() => pixTransactionId('---'), /Número do pedido inválido/)
})

test('Pix instructions use the Worker total, keep PB-0001 for display and build the WhatsApp message', () => {
  const pix = buildPixInstructions({
    settings: { key: 'pix@example.invalid', merchantName: 'Francita', city: 'Vitoria', sellerWhatsapp: '+55 27 90000-0000' },
    order: { orderNumber: 'PB-0001', items: [{ name: 'Bolsa A' }, { name: 'Bolsa B' }], totalCents: 29353 },
  })
  assert.equal(pix.amountCents, 29353)
  assert.match(pix.brCode, /5406293\.53/)
  assert.match(pix.brCode, /0506PB0001/)
  assert.equal(pix.brCode.slice(-4), crc16Ccitt(pix.brCode.slice(0, -4)))
  assert.match(pix.whatsappMessage, /^Pedido PB-0001\nBolsa\(s\): Bolsa A, Bolsa B\nTotal: R\$\s293,53\nSegue o comprovante\.$/)
  assert.equal(pix.whatsappUrl, `https://wa.me/5527900000000?text=${encodeURIComponent(pix.whatsappMessage)}`)
})

test('qrcode renders the BR Code locally without network access', async () => {
  const payload = buildPixPayload({ key: 'pix@example.invalid', merchantName: 'Francita', city: 'Vitoria', amountCents: 2500, orderNumber: 'PB-0002' })
  const image = await QRCode.toDataURL(payload, { errorCorrectionLevel: 'M' })
  assert.match(image, /^data:image\/png;base64,/)
})
