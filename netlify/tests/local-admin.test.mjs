import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { dashboardUserGetter, isLocalDevAdminEnabled, LOCAL_DEV_ADMIN_USER } from '../lib/local-admin.mjs'

const localEnv = { LOCAL_DEV_ADMIN: 'true', NETLIFY_DEV: 'true' }
const devContext = { deploy: { context: 'dev' } }
const localRequest = new Request('http://localhost:8889/api/admin/orders')

// Explicit `undefined` must stay undefined (no default values), so use `in`.
function enabled(overrides = {}) {
  return isLocalDevAdminEnabled({
    env: 'env' in overrides ? overrides.env : localEnv,
    context: 'context' in overrides ? overrides.context : devContext,
    request: 'request' in overrides ? overrides.request : localRequest,
  })
}

test('local test admin turns on only when all four checks pass', () => {
  assert.equal(enabled(), true)
  for (const url of ['http://127.0.0.1:8889/api/products', 'http://[::1]:8889/api/settings']) {
    assert.equal(enabled({ request: new Request(url) }), true, url)
  }
})

test('check 1: LOCAL_DEV_ADMIN must be exactly "true"', () => {
  for (const value of [undefined, '', 'TRUE', 'yes', '1', ' true', 'true ']) {
    assert.equal(enabled({ env: { ...localEnv, LOCAL_DEV_ADMIN: value } }), false, String(value))
  }
})

test('check 2: NETLIFY_DEV must be "true" (missing on the live site)', () => {
  assert.equal(enabled({ env: { LOCAL_DEV_ADMIN: 'true' } }), false)
  assert.equal(enabled({ env: { ...localEnv, NETLIFY_DEV: 'false' } }), false)
})

test('check 3: deploy context must be "dev"', () => {
  for (const context of ['production', 'deploy-preview', 'branch-deploy', undefined]) {
    assert.equal(enabled({ context: { deploy: { context } } }), false, String(context))
  }
  assert.equal(enabled({ context: undefined }), false)
})

test('check 4: the request must be for localhost', () => {
  for (const url of [
    'https://poucas-i-boas.netlify.app/api/admin/orders',
    'https://deploy-preview-1--poucas-i-boas.netlify.app/api/products',
    'http://localhost.evil.example/api/settings',
    'http://192.168.0.10:8889/api/settings',
  ]) {
    assert.equal(enabled({ request: new Request(url) }), false, url)
  }
  assert.equal(enabled({ request: { url: 'not a url' } }), false)
  assert.equal(enabled({ request: undefined }), false)
})

test('production-like setup with LOCAL_DEV_ADMIN set by mistake stays off', () => {
  assert.equal(isLocalDevAdminEnabled({
    env: { LOCAL_DEV_ADMIN: 'true', CONTEXT: 'production' },
    context: { deploy: { context: 'production' } },
    request: new Request('https://poucas-i-boas.netlify.app/api/admin/orders'),
  }), false)
})

test('dashboardUserGetter: local admin when enabled, otherwise the real Identity user', async () => {
  let identityCalls = 0
  const realUser = { email: 'owner@example.invalid', roles: ['admin'] }
  const getUser = async () => { identityCalls += 1; return realUser }

  const local = await dashboardUserGetter(localRequest, devContext, { env: localEnv, getUser })()
  assert.equal(local, LOCAL_DEV_ADMIN_USER)
  assert.deepEqual([...local.roles], ['admin'])
  assert.equal(identityCalls, 0)

  const off = await dashboardUserGetter(localRequest, devContext, { env: { NETLIFY_DEV: 'true' }, getUser })()
  assert.equal(off, realUser)
  assert.equal(identityCalls, 1)

  const signedOut = await dashboardUserGetter(localRequest, devContext, { env: {}, getUser: async () => null })()
  assert.equal(signedOut, null)
})

test('all 6 admin functions use the shared helper, none calls Identity directly', async () => {
  const files = ['admin-orders', 'admin-mark-sold', 'products', 'settings', 'media', 'media-upload']
  for (const name of files) {
    const source = await readFile(path.resolve(`netlify/functions/${name}.mjs`), 'utf8')
    assert.match(source, /from '\.\.\/lib\/local-admin\.mjs'/, name)
    assert.match(source, /dashboardUserGetter\(request, context\)/, name)
    assert.doesNotMatch(source, /@netlify\/identity/, name)
  }
})
