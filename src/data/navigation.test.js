import assert from 'node:assert/strict'
import test from 'node:test'
import { planHeaderNavigation } from './navigation.js'

test('5K-4b: header "Loja" / logo / "Sobre mim" leave the order page (URL back to "/", order route cleared)', () => {
  const orderRoute = { type: 'order', orderId: 'abc' }
  for (const page of ['shop', 'about']) {
    assert.deepEqual(planHeaderNavigation(page, { customerRoute: orderRoute }), {
      pushUrl: '/', customerRoute: null, policyPage: null, activePage: page,
    })
  }
  // Card success / cancel pages have their own URL too.
  assert.equal(planHeaderNavigation('shop', { customerRoute: { type: 'success', orderId: 'x' } }).pushUrl, '/')
  assert.equal(planHeaderNavigation('shop', { customerRoute: { type: 'cancel', orderId: 'x' } }).customerRoute, null)
})

test('5K-4b: header navigation from a policy page still works; from the shop/checkout it does not touch the URL', () => {
  const policy = { path: '/politica-de-envio', title: 'Política de envio' }
  assert.deepEqual(planHeaderNavigation('shop', { policyPage: policy }), {
    pushUrl: '/', customerRoute: null, policyPage: null, activePage: 'shop',
  })
  assert.deepEqual(planHeaderNavigation('about', {}), {
    pushUrl: null, customerRoute: null, policyPage: null, activePage: 'about',
  })
})
