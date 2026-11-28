import test from 'node:test'
import assert from 'node:assert/strict'
import worker from './worker.mjs'

const quotePath = 'https://worker.example/api/shipping/quote'
const storeOrigin = 'https://poucas-i-boas.netlify.app'
const localOrigin = 'http://localhost:5173'

async function sendQuoteRequest(origin, env = {}) {
  return worker.fetch(new Request(quotePath, {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json', 'X-Customer-ID': '11111111-1111-4111-8111-111111111111' },
    body: JSON.stringify({ cep: '01310100', items: [{ productId: 'bag-01', quantity: 1 }] }),
  }), env)
}

async function preflight(origin, env = {}) {
  return worker.fetch(new Request(quotePath, { method: 'OPTIONS', headers: { Origin: origin } }), env)
}

test('allows the production storefront origin', async () => {
  const [preflightResponse, quoteResponse] = await Promise.all([
    preflight(storeOrigin),
    sendQuoteRequest(storeOrigin),
  ])

  assert.equal(preflightResponse.status, 204)
  assert.equal(preflightResponse.headers.get('Access-Control-Allow-Origin'), storeOrigin)
  assert.equal(quoteResponse.status, 503)
  assert.equal(quoteResponse.headers.get('Access-Control-Allow-Origin'), storeOrigin)
})

test('rejects localhost when the local development var is unset', async () => {
  const [preflightResponse, quoteResponse] = await Promise.all([
    preflight(localOrigin),
    sendQuoteRequest(localOrigin),
  ])

  assert.equal(preflightResponse.status, 403)
  assert.equal(preflightResponse.headers.get('Access-Control-Allow-Origin'), null)
  assert.equal(quoteResponse.status, 403)
  assert.equal(quoteResponse.headers.get('Access-Control-Allow-Origin'), null)
})

test('allows localhost when the local development var is set', async () => {
  const devEnv = { LOCAL_DEV_ORIGIN: localOrigin }
  const [preflightResponse, quoteResponse] = await Promise.all([
    preflight(localOrigin, devEnv),
    sendQuoteRequest(localOrigin, devEnv),
  ])

  assert.equal(preflightResponse.status, 204)
  assert.equal(preflightResponse.headers.get('Access-Control-Allow-Origin'), localOrigin)
  assert.equal(quoteResponse.status, 503)
  assert.equal(quoteResponse.headers.get('Access-Control-Allow-Origin'), localOrigin)
})
