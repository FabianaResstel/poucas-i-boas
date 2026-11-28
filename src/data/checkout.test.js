import test from 'node:test'
import assert from 'node:assert/strict'
import { calculateCheckoutTotal, cartContentsChanged, getEmptyCheckoutMessage, shouldShowCheckoutDetails } from './checkout.js'

test('calculates a single total using the selected shipping option, including free PAC as zero', () => {
  assert.equal(calculateCheckoutTotal(120, { price: 18.4, free: false }), 138.4)
  assert.equal(calculateCheckoutTotal(120, { price: 18.4, free: true }), 120)
  assert.equal(calculateCheckoutTotal(120, null), null)
})

test('detects cart changes that require clearing the shipping quote', () => {
  assert.equal(cartContentsChanged(['bag-a', 'bag-b'], ['bag-a']), true)
  assert.equal(cartContentsChanged(['bag-a'], ['bag-a']), false)
})

test('empty checkout hides order and shipping details and shows the right message', () => {
  assert.equal(shouldShowCheckoutDetails([]), false)
  assert.equal(getEmptyCheckoutMessage([], 'Sua reserva expirou.'), 'Sua reserva expirou.')
  assert.equal(getEmptyCheckoutMessage([], ''), 'Seu carrinho está vazio.')
  assert.equal(shouldShowCheckoutDetails([{ product: { id: 'bag-a' } }]), true)
})
