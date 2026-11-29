import assert from 'node:assert/strict'
import test from 'node:test'
import QRCode from 'qrcode'
import { buildPixPayload, calculatePixAmounts, crc16Ccitt, formatPixAmount } from './pix.js'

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
  assert.match(payload, /0507PB-0001/)
  assert.equal(payload.slice(-8, -4), '6304')
  assert.equal(payload.slice(-4), crc16Ccitt(payload.slice(0, -4)))
  assert.equal(crc16Ccitt('123456789'), '29B1')
})

test('qrcode renders the BR Code locally without network access', async () => {
  const payload = buildPixPayload({ key: 'pix@example.invalid', merchantName: 'Francita', city: 'Vitoria', amountCents: 2500, orderNumber: 'PB-0002' })
  const image = await QRCode.toDataURL(payload, { errorCorrectionLevel: 'M' })
  assert.match(image, /^data:image\/png;base64,/)
})
