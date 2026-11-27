import assert from 'node:assert/strict'
import test from 'node:test'
import {
  exchangeAndStoreToken,
  exchangeToken,
  getValidAccessToken,
  OAuthTokenError,
} from './oauth-tokens.mjs'

const config = {
  clientId: 'sandbox-client-id',
  clientSecret: 'test-client-secret',
  redirectUri: 'https://shop.example.test/api/melhor-envio/callback',
  supportEmail: 'support@example.test',
}

function response(data, ok = true) {
  return { ok, json: async () => data }
}

function tokenRow(overrides = {}) {
  const now = Date.now()
  return {
    access_token: 'previous-access-token',
    refresh_token: 'previous-refresh-token',
    token_type: 'Bearer',
    scope: 'shipping-calculate',
    expires_at: now + 1000,
    refresh_expires_at: now + 10 * 24 * 60 * 60 * 1000,
    authorized_by_user_id: 'admin-user-id',
    updated_at: now,
    ...overrides,
  }
}

class FakeStatement {
  constructor(database, sql) {
    this.database = database
    this.sql = sql
    this.values = []
  }

  bind(...values) {
    this.values = values
    return this
  }

  async first() {
    if (this.sql.includes('INSERT INTO shipping_provider_tokens') && this.sql.includes('RETURNING provider')) {
      if (this.database.failRotatedTokenWrite) throw new Error('Simulated D1 write failure')

      const [provider, environment, accessToken, refreshToken, tokenType, scope,
        expiresAt, refreshExpiresAt, authorizedByUserId, updatedAt] = this.values
      const lockId = this.values[12]
      const expectedRefreshToken = this.values[15]
      const lock = this.database.locks.get(`${provider}:${environment}`)
      if (!lock || lock.lock_id !== lockId || lock.expires_at <= Date.now()
        || this.database.token?.refresh_token !== expectedRefreshToken) return null

      this.database.token = {
        provider,
        environment,
        access_token: accessToken,
        refresh_token: refreshToken,
        token_type: tokenType,
        scope,
        expires_at: expiresAt,
        refresh_expires_at: refreshExpiresAt,
        authorized_by_user_id: authorizedByUserId,
        updated_at: updatedAt,
      }
      return { provider }
    }

    if (this.sql.includes('FROM shipping_provider_tokens')) {
      return this.database.token ? { ...this.database.token } : null
    }

    if (this.sql.includes('INSERT INTO shipping_provider_oauth_refresh_locks')) {
      const [provider, environment, lockId, leaseMs] = this.values
      const key = `${provider}:${environment}`
      const current = this.database.locks.get(key)
      const now = Date.now()
      if (current && (current.expires_at > now || current.cooldown_until > now)) return null
      this.database.locks.set(key, {
        lock_id: lockId,
        expires_at: now + leaseMs,
        cooldown_until: 0,
      })
      return { lock_id: lockId }
    }

    if (this.sql.includes('FROM shipping_provider_oauth_refresh_locks')) {
      const [provider, environment] = this.values
      const lock = this.database.locks.get(`${provider}:${environment}`)
      if (!lock) return null
      const now = Date.now()
      return {
        ...lock,
        lock_active: lock.expires_at > now ? 1 : 0,
        cooldown_active: lock.cooldown_until > now ? 1 : 0,
      }
    }

    throw new Error('Unexpected D1 first() query')
  }

  async run() {
    if (this.sql.includes('INSERT INTO shipping_provider_tokens')) {
      const [provider, environment, accessToken, refreshToken, tokenType, scope,
        expiresAt, refreshExpiresAt, authorizedByUserId, updatedAt] = this.values
      this.database.token = {
        provider,
        environment,
        access_token: accessToken,
        refresh_token: refreshToken,
        token_type: tokenType,
        scope,
        expires_at: expiresAt,
        refresh_expires_at: refreshExpiresAt,
        authorized_by_user_id: authorizedByUserId,
        updated_at: updatedAt,
      }
      return { meta: { changes: 1 } }
    }

    if (this.sql.includes('UPDATE shipping_provider_oauth_refresh_locks')) {
      const [cooldownMs, , provider, environment, lockId] = this.values
      const key = `${provider}:${environment}`
      const lock = this.database.locks.get(key)
      if (lock?.lock_id === lockId) {
        const now = Date.now()
        this.database.locks.set(key, {
          lock_id: '',
          expires_at: now,
          cooldown_until: cooldownMs > 0 ? now + cooldownMs : 0,
        })
      }
      return { meta: { changes: 1 } }
    }

    throw new Error('Unexpected D1 run() query')
  }
}

class FakeD1 {
  constructor(token) {
    this.token = token ? { ...token } : null
    this.locks = new Map()
    this.failRotatedTokenWrite = false
  }

  prepare(sql) {
    return new FakeStatement(this, sql)
  }
}

test('initial exchange sends authorization-code fields and stores both tokens', async () => {
  const now = Date.now()
  const DB = new FakeD1()
  let request

  await exchangeAndStoreToken({
    env: { DB },
    config,
    grantType: 'authorization_code',
    code: 'one-time-code',
    authorizedByUserId: 'admin-user-id',
    now,
    fetchImpl: async (url, options) => {
      request = { url, options }
      return response({
        access_token: 'new-access-token',
        refresh_token: 'new-refresh-token',
        expires_in: 3600,
        token_type: 'Bearer',
        scope: 'shipping-calculate',
      })
    },
  })

  const body = new URLSearchParams(request.options.body)
  assert.equal(request.url, 'https://sandbox.melhorenvio.com.br/oauth/token')
  assert.equal(body.get('grant_type'), 'authorization_code')
  assert.equal(body.get('client_id'), config.clientId)
  assert.equal(body.get('client_secret'), config.clientSecret)
  assert.equal(body.get('redirect_uri'), config.redirectUri)
  assert.equal(body.get('code'), 'one-time-code')
  assert.equal(request.options.headers.Accept, 'application/json')
  assert.equal(request.options.headers['Content-Type'], 'application/x-www-form-urlencoded')
  assert.equal(request.options.headers['User-Agent'], `Poucas Boas Bolsas (${config.supportEmail})`)
  assert.equal(DB.token.access_token, 'new-access-token')
  assert.equal(DB.token.refresh_token, 'new-refresh-token')
  assert.equal(DB.token.expires_at, now + 3600 * 1000)
  assert.equal(DB.token.refresh_expires_at, now + 45 * 24 * 60 * 60 * 1000)
})

test('refresh exchanges the stored refresh token and stores the rotated pair', async () => {
  const now = Date.now()
  const DB = new FakeD1(tokenRow())
  let request

  const accessToken = await getValidAccessToken({ DB }, config, {
    now: () => now,
    fetchImpl: async (url, options) => {
      request = { url, options }
      return response({
        access_token: 'rotated-access-token',
        refresh_token: 'rotated-refresh-token',
        expires_in: 7200,
        refresh_expires_in: 30 * 24 * 60 * 60,
        token_type: 'Bearer',
        scope: ['shipping-calculate'],
      })
    },
  })

  const body = new URLSearchParams(request.options.body)
  assert.equal(request.url, 'https://sandbox.melhorenvio.com.br/oauth/token')
  assert.equal(body.get('grant_type'), 'refresh_token')
  assert.equal(body.get('client_id'), config.clientId)
  assert.equal(body.get('client_secret'), config.clientSecret)
  assert.equal(body.get('refresh_token'), 'previous-refresh-token')
  assert.equal(body.has('redirect_uri'), false)
  assert.equal(request.options.headers.Accept, 'application/json')
  assert.equal(request.options.headers['Content-Type'], 'application/x-www-form-urlencoded')
  assert.equal(request.options.headers['User-Agent'], `Poucas Boas Bolsas (${config.supportEmail})`)
  assert.equal(accessToken, 'rotated-access-token')
  assert.equal(DB.token.access_token, 'rotated-access-token')
  assert.equal(DB.token.refresh_token, 'rotated-refresh-token')
  assert.equal(DB.token.expires_at, now + 7200 * 1000)
})

test('a fresh access token is returned without a provider request', async () => {
  const currentTime = Date.now()
  const DB = new FakeD1(tokenRow({ expires_at: currentTime + 60 * 60 * 1000 }))
  let calls = 0

  const accessToken = await getValidAccessToken({ DB }, config, {
    fetchImpl: async () => {
      calls += 1
      return response({})
    },
  })

  assert.equal(accessToken, 'previous-access-token')
  assert.equal(calls, 0)
})

test('an expired refresh token requires a new authorization without a provider request', async () => {
  const DB = new FakeD1(tokenRow({ refresh_expires_at: Date.now() - 1 }))
  let calls = 0

  await assert.rejects(
    getValidAccessToken({ DB }, config, {
      fetchImpl: async () => {
        calls += 1
        return response({})
      },
    }),
    (error) => error instanceof OAuthTokenError && error.code === 'reauthorization_required',
  )
  assert.equal(calls, 0)
})

test('a failed refresh response leaves the stored token pair unchanged', async () => {
  const DB = new FakeD1(tokenRow())
  const previousAccessToken = DB.token.access_token
  const previousRefreshToken = DB.token.refresh_token

  await assert.rejects(
    getValidAccessToken({ DB }, config, {
      fetchImpl: async () => response({
        access_token: 'must-not-be-stored',
        refresh_token: 'must-not-be-stored',
        expires_in: 3600,
      }, false),
    }),
    (error) => error instanceof OAuthTokenError && error.code === 'refresh_failed',
  )
  assert.equal(DB.token.access_token, previousAccessToken)
  assert.equal(DB.token.refresh_token, previousRefreshToken)
  const lock = [...DB.locks.values()][0]
  assert.equal(lock.lock_id, '')
  assert.ok(lock.cooldown_until > Date.now())
})

test('a delayed owner cannot save tokens after its lease expires', async () => {
  const DB = new FakeD1(tokenRow())
  const previousAccessToken = DB.token.access_token
  const previousRefreshToken = DB.token.refresh_token

  await assert.rejects(
    getValidAccessToken({ DB }, config, {
      fetchImpl: async () => {
        const lock = [...DB.locks.values()][0]
        lock.expires_at = Date.now() - 1
        return response({
          access_token: 'late-access-token',
          refresh_token: 'late-refresh-token',
          expires_in: 3600,
        })
      },
    }),
    (error) => error instanceof OAuthTokenError && error.code === 'rotation_not_persisted',
  )
  assert.equal(DB.token.access_token, previousAccessToken)
  assert.equal(DB.token.refresh_token, previousRefreshToken)
})

test('a competing lock holder prevents a delayed owner from saving tokens', async () => {
  const DB = new FakeD1(tokenRow())
  const previousAccessToken = DB.token.access_token
  const previousRefreshToken = DB.token.refresh_token

  await assert.rejects(
    getValidAccessToken({ DB }, config, {
      fetchImpl: async () => {
        const lock = [...DB.locks.values()][0]
        lock.lock_id = 'competing-lock-owner'
        lock.expires_at = Date.now() + 30_000
        return response({
          access_token: 'late-access-token',
          refresh_token: 'late-refresh-token',
          expires_in: 3600,
        })
      },
    }),
    (error) => error instanceof OAuthTokenError && error.code === 'rotation_not_persisted',
  )
  assert.equal(DB.token.access_token, previousAccessToken)
  assert.equal(DB.token.refresh_token, previousRefreshToken)
  assert.equal([...DB.locks.values()][0].lock_id, 'competing-lock-owner')
})

test('a delayed refresh cannot overwrite a newer authorization callback token pair', async () => {
  const DB = new FakeD1(tokenRow())

  await assert.rejects(
    getValidAccessToken({ DB }, config, {
      fetchImpl: async () => {
        DB.token = {
          ...DB.token,
          access_token: 'callback-access-token',
          refresh_token: 'callback-refresh-token',
          expires_at: Date.now() + 60 * 60 * 1000,
        }
        return response({
          access_token: 'stale-refresh-access-token',
          refresh_token: 'stale-refresh-token',
          expires_in: 3600,
        })
      },
    }),
    (error) => error instanceof OAuthTokenError && error.code === 'rotation_not_persisted',
  )

  assert.equal(DB.token.access_token, 'callback-access-token')
  assert.equal(DB.token.refresh_token, 'callback-refresh-token')
})

test('waiting requests do not retry a refresh during the failure cooldown', async () => {
  const DB = new FakeD1(tokenRow())
  let calls = 0
  let releaseFetch
  const fetchGate = new Promise((resolve) => { releaseFetch = resolve })
  const options = {
    maxWaitMs: 1000,
    pollIntervalMs: 1,
    fetchImpl: async () => {
      calls += 1
      await fetchGate
      return response({ error: 'invalid_grant' }, false)
    },
  }

  const firstRequest = getValidAccessToken({ DB }, config, options)
  while (calls === 0) await new Promise((resolve) => setTimeout(resolve, 1))
  const secondRequest = getValidAccessToken({ DB }, config, options)
  await new Promise((resolve) => setTimeout(resolve, 5))
  releaseFetch()

  const results = await Promise.allSettled([firstRequest, secondRequest])
  assert.equal(calls, 1)
  assert.deepEqual(results.map((result) => result.status), ['rejected', 'rejected'])
  assert.ok(results.some((result) => result.reason.code === 'refresh_cooldown'))
  assert.ok([...DB.locks.values()][0].cooldown_until > Date.now())
})

test('a successful refresh clears an expired failure cooldown', async () => {
  const DB = new FakeD1(tokenRow())
  DB.locks.set('melhor-envio:sandbox', {
    lock_id: '',
    expires_at: Date.now() - 1000,
    cooldown_until: Date.now() - 1,
  })

  await getValidAccessToken({ DB }, config, {
    fetchImpl: async () => response({
      access_token: 'recovered-access-token',
      refresh_token: 'recovered-refresh-token',
      expires_in: 3600,
      refresh_expires_in: 45 * 24 * 60 * 60,
    }),
  })

  assert.equal([...DB.locks.values()][0].cooldown_until, 0)
})

test('D1 failure after successful provider rotation reports possible reauthorization', async () => {
  const DB = new FakeD1(tokenRow())
  DB.failRotatedTokenWrite = true
  const previousAccessToken = DB.token.access_token
  const previousRefreshToken = DB.token.refresh_token

  await assert.rejects(
    getValidAccessToken({ DB }, config, {
      fetchImpl: async () => response({
        access_token: 'rotated-but-unsaved-access-token',
        refresh_token: 'rotated-but-unsaved-refresh-token',
        expires_in: 3600,
        refresh_expires_in: 45 * 24 * 60 * 60,
      }),
    }),
    (error) => error instanceof OAuthTokenError
      && error.code === 'rotation_not_persisted'
      && /pode ter renovado os tokens/.test(error.message),
  )
  assert.equal(DB.token.access_token, previousAccessToken)
  assert.equal(DB.token.refresh_token, previousRefreshToken)
  assert.ok([...DB.locks.values()][0].cooldown_until > Date.now())
})

test('concurrent requests sharing D1 perform only one refresh', async () => {
  const DB = new FakeD1(tokenRow())
  let calls = 0
  let releaseFetch
  const fetchGate = new Promise((resolve) => { releaseFetch = resolve })
  const options = {
    maxWaitMs: 1000,
    pollIntervalMs: 1,
    fetchImpl: async () => {
      calls += 1
      await fetchGate
      return response({
        access_token: 'shared-access-token',
        refresh_token: 'shared-refresh-token',
        expires_in: 3600,
        refresh_expires_in: 45 * 24 * 60 * 60,
      })
    },
  }

  const firstRequest = getValidAccessToken({ DB }, config, options)
  while (calls === 0) await new Promise((resolve) => setTimeout(resolve, 1))
  const secondRequest = getValidAccessToken({ DB }, config, options)
  await new Promise((resolve) => setTimeout(resolve, 5))
  releaseFetch()

  const tokens = await Promise.all([firstRequest, secondRequest])
  assert.deepEqual(tokens, ['shared-access-token', 'shared-access-token'])
  assert.equal(calls, 1)
  assert.equal(DB.token.refresh_token, 'shared-refresh-token')
})
