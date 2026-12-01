import assert from 'node:assert/strict'
import test from 'node:test'
import { buildCardLinkRequestMessage, buildCardLinkRequestUrl } from './card-link.js'

test('5K: "send me the link" WhatsApp message has the order, bags and total, and no Pix wording', () => {
  const order = { orderNumber: 'PB-0001', itemNames: ['Bolsa Afrodite', 'Bolsa Anfitrite'], totalCents: 32490 }
  const message = buildCardLinkRequestMessage(order)
  assert.match(message, /^Olá! Fiz o pedido PB-0001 \(Bolsa Afrodite, Bolsa Anfitrite\) e escolhi cartão em até 3x sem juros\. Total: R\$\s324,90\. Pode me enviar o link de pagamento\?$/)
  assert.equal(/pix/i.test(message), false)

  const url = buildCardLinkRequestUrl({ ...order, sellerWhatsapp: '+55 (27) 90000-0000' })
  assert.equal(url, `https://wa.me/5527900000000?text=${encodeURIComponent(message)}`)

  assert.throws(() => buildCardLinkRequestUrl({ ...order, sellerWhatsapp: '' }), /WhatsApp da loja/)
  assert.throws(() => buildCardLinkRequestMessage({ ...order, orderNumber: '' }), /Número do pedido/)
  assert.throws(() => buildCardLinkRequestMessage({ ...order, totalCents: 0 }), /Valor do pedido/)
})
