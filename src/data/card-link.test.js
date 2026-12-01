import assert from 'node:assert/strict'
import test from 'node:test'
import { buildCardLinkRequestMessage, buildCardLinkRequestUrl, buildCardLinkSendMessage, buildCardLinkSendUrl } from './card-link.js'

test('5K: store -> customer message has the name, order, total, 24h request and a place for the link', () => {
  const order = { customerName: 'Maria Teste', orderNumber: 'PB-0001', totalCents: 32490 }
  const message = buildCardLinkSendMessage(order)
  assert.match(message, /^Olá, Maria! Aqui está o link de pagamento seguro \(PagBank ou Ton\) do pedido PB-0001 \(R\$\s324,90, em até 3x sem juros\)\. /)
  assert.ok(message.includes('Por favor, faça o pagamento em até 24 horas para garantir a sua bolsa.'))
  assert.ok(message.endsWith('[cole o link aqui]'))
  assert.equal(/pix/i.test(message), false)

  // Phone typed at checkout without country code gets 55; with it, kept as is.
  assert.equal(buildCardLinkSendUrl({ ...order, customerPhone: '(27) 90000-0000' }),
    `https://wa.me/5527900000000?text=${encodeURIComponent(message)}`)
  assert.ok(buildCardLinkSendUrl({ ...order, customerPhone: '+55 27 90000-0000' }).startsWith('https://wa.me/5527900000000?'))
  assert.throws(() => buildCardLinkSendUrl({ ...order, customerPhone: '' }), /WhatsApp da cliente/)
  assert.match(buildCardLinkSendMessage({ ...order, customerName: '' }), /^Olá! Aqui está/)
})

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
