import test from 'node:test'
import assert from 'node:assert/strict'
import { addUniqueBagToCart, countUniqueBags, getUniqueCartItems } from './cart.js'

const bag = { id: 'bag-01', status: 'available', price: 325 }

test('does not add the same bag twice or increase its quantity', () => {
  const firstAdd = addUniqueBagToCart([], bag)
  const secondAdd = addUniqueBagToCart(firstAdd, bag)

  assert.deepEqual(secondAdd, [{ product: bag, quantity: 1 }])
  assert.equal(countUniqueBags(secondAdd), 1)
})

test('keeps different bags as separate single-unit cart items', () => {
  const secondBag = { id: 'bag-02', status: 'available', price: 780 }
  const cart = addUniqueBagToCart(addUniqueBagToCart([], bag), secondBag)

  assert.deepEqual(cart.map((item) => item.quantity), [1, 1])
  assert.equal(countUniqueBags(cart), 2)
})

test('normalizes legacy duplicate entries to one unit per unique bag', () => {
  const cart = getUniqueCartItems([
    { product: bag, quantity: 4 },
    { product: bag, quantity: 1 },
  ])

  assert.deepEqual(cart, [{ product: bag, quantity: 1 }])
})
