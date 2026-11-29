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

test('Netlify Dev page (localhost:8889) is allowed only when LOCAL_DEV_ORIGIN names it', async () => {
  const netlifyDevOrigin = 'http://localhost:8889'
  const devEnv = { LOCAL_DEV_ORIGIN: netlifyDevOrigin }
  const allowed = await preflight(netlifyDevOrigin, devEnv)
  assert.equal(allowed.status, 204)
  assert.equal(allowed.headers.get('Access-Control-Allow-Origin'), netlifyDevOrigin)
  // The other local page is refused while the var names 8889.
  assert.equal((await preflight(localOrigin, devEnv)).status, 403)
  // Unset var: 8889 refused too.
  assert.equal((await preflight(netlifyDevOrigin)).status, 403)
  // A value outside the fixed local list never opens CORS.
  const evil = 'https://evil.example'
  assert.equal((await preflight(evil, { LOCAL_DEV_ORIGIN: evil })).status, 403)
})
