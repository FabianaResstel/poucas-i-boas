const PROVIDER = 'melhor-envio'
const ENVIRONMENT = 'sandbox'
const AUTH_ORIGIN = 'https://sandbox.melhorenvio.com.br'
const TOKEN_ENDPOINT = `${AUTH_ORIGIN}/oauth/token`
const DEFAULT_SCOPE = 'shipping-calculate'
const ACCESS_TOKEN_REFRESH_MARGIN_MS = 5 * 60 * 1000
const REFRESH_TOKEN_LIFETIME_MS = 45 * 24 * 60 * 60 * 1000
const REFRESH_LOCK_LEASE_MS = 30 * 1000
const REFRESH_FAILURE_COOLDOWN_MS = 15 * 1000
const REFRESH_REQUEST_TIMEOUT_MS = 10 * 1000
const REFRESH_WAIT_MS = 12 * 1000
const REFRESH_POLL_INTERVAL_MS = 150

const SAFE_ERRORS = {
  configuration: 'A configuração do Melhor Envio está incompleta.',
  token_exchange_failed: 'Não foi possível concluir a autorização com o Melhor Envio.',
  storage_unavailable: 'Não foi possível acessar o armazenamento da conexão do Melhor Envio.',
  not_connected: 'A conta do Melhor Envio ainda não está conectada. Conecte novamente pelo painel.',
  reauthorization_required: 'A autorização do Melhor Envio expirou. Conecte novamente pelo painel.',
  refresh_failed: 'Não foi possível renovar a conexão com o Melhor Envio. Conecte novamente pelo painel.',
  refresh_in_progress: 'A renovação do Melhor Envio ainda está em andamento. Tente novamente em instantes.',
  refresh_cooldown: 'A renovação falhou há pouco. Aguarde alguns instantes e tente novamente.',
  rotation_not_persisted: 'O Melhor Envio pode ter renovado os tokens, mas não foi possível salvá-los. A conexão pode precisar de nova autorização.',
}

export class OAuthTokenError extends Error {
  constructor(code) {
    super(SAFE_ERRORS[code] ?? SAFE_ERRORS.refresh_failed)
    this.name = 'OAuthTokenError'
    this.code = code
    this.status = code === 'storage_unavailable'
      ? 500
      : code === 'refresh_in_progress' || code === 'refresh_cooldown'
        ? 503
        : 502
  }
}

function makeTokenBody(grantType, config, values) {
  const body = {
    grant_type: grantType,
    client_id: config.clientId,
    client_secret: config.clientSecret,
  }

  if (grantType === 'authorization_code') {
    body.redirect_uri = config.redirectUri
    body.code = values.code
  } else if (grantType === 'refresh_token') {
    body.refresh_token = values.refreshToken
  } else {
    throw new OAuthTokenError('token_exchange_failed')
  }

  return body
}

function getTokenExpirySeconds(value, { optional = false } = {}) {
  if (optional && (value === undefined || value === null || value === '')) return null
  const seconds = Number(value)
  if (!Number.isFinite(seconds) || seconds <= 0) throw new OAuthTokenError('token_exchange_failed')
  return seconds
}

export async function exchangeToken({
  config,
  grantType,
  code,
  refreshToken,
  fallbackScope = DEFAULT_SCOPE,
  fetchImpl = fetch,
  now = Date.now(),
}) {
  if (!config?.clientId || !config?.clientSecret || !config?.supportEmail) {
    throw new OAuthTokenError('configuration')
  }

  let body
  try {
    body = makeTokenBody(grantType, config, { code, refreshToken })
  } catch {
    throw new OAuthTokenError('token_exchange_failed')
  }
  if ((grantType === 'authorization_code' && !code)
    || (grantType === 'refresh_token' && !refreshToken)) {
    throw new OAuthTokenError('token_exchange_failed')
  }

  let response
  try {
    response = await fetchImpl(TOKEN_ENDPOINT, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': `Poucas Boas Bolsas (${config.supportEmail})`,
      },
      body: new URLSearchParams(body),
      ...(grantType === 'refresh_token' ? { signal: AbortSignal.timeout(REFRESH_REQUEST_TIMEOUT_MS) } : {}),
    })
  } catch {
    throw new OAuthTokenError('token_exchange_failed')
  }

  let data
  try {
    data = await response.json()
  } catch {
    throw new OAuthTokenError('token_exchange_failed')
  }

  const expiresIn = getTokenExpirySeconds(data?.expires_in)
  const refreshExpiresIn = getTokenExpirySeconds(data?.refresh_expires_in, { optional: true })
    ?? REFRESH_TOKEN_LIFETIME_MS / 1000
  if (!response.ok || typeof data?.access_token !== 'string' || !data.access_token
    || typeof data?.refresh_token !== 'string' || !data.refresh_token) {
    throw new OAuthTokenError('token_exchange_failed')
  }

  const scope = Array.isArray(data.scope)
    ? data.scope.join(' ')
    : String(data.scope ?? fallbackScope)

  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    tokenType: typeof data.token_type === 'string' ? data.token_type : 'Bearer',
    scope,
    expiresAt: now + expiresIn * 1000,
    refreshExpiresAt: now + refreshExpiresIn * 1000,
  }
}

export async function storeTokenPair(env, tokenPair, authorizedByUserId) {
  if (!env.DB) throw new OAuthTokenError('storage_unavailable')

  try {
    await env.DB.prepare(`
      INSERT INTO shipping_provider_tokens (
        provider, environment, access_token, refresh_token, token_type, scope,
        expires_at, refresh_expires_at, authorized_by_user_id, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (provider, environment) DO UPDATE SET
        access_token = excluded.access_token,
        refresh_token = excluded.refresh_token,
        token_type = excluded.token_type,
        scope = excluded.scope,
        expires_at = excluded.expires_at,
        refresh_expires_at = excluded.refresh_expires_at,
        authorized_by_user_id = excluded.authorized_by_user_id,
        updated_at = excluded.updated_at
    `).bind(
      PROVIDER,
      ENVIRONMENT,
      tokenPair.accessToken,
      tokenPair.refreshToken,
      tokenPair.tokenType,
      tokenPair.scope,
      tokenPair.expiresAt,
      tokenPair.refreshExpiresAt,
      authorizedByUserId,
      tokenPair.storedAt,
    ).run()
  } catch {
    throw new OAuthTokenError('storage_unavailable')
  }
}

async function storeRefreshedTokenPair(env, tokenPair, authorizedByUserId, lockId, expectedRefreshToken) {
  if (!env.DB) throw new OAuthTokenError('rotation_not_persisted')

  try {
    const result = await env.DB.prepare(`
      INSERT INTO shipping_provider_tokens (
        provider, environment, access_token, refresh_token, token_type, scope,
        expires_at, refresh_expires_at, authorized_by_user_id, updated_at
      )
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      WHERE EXISTS (
        SELECT 1 FROM shipping_provider_oauth_refresh_locks
        WHERE provider = ? AND environment = ? AND lock_id = ?
          AND expires_at > CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)
      )
      AND EXISTS (
        SELECT 1 FROM shipping_provider_tokens
        WHERE provider = ? AND environment = ? AND refresh_token = ?
      )
      ON CONFLICT (provider, environment) DO UPDATE SET
        access_token = excluded.access_token,
        refresh_token = excluded.refresh_token,
        token_type = excluded.token_type,
        scope = excluded.scope,
        expires_at = excluded.expires_at,
        refresh_expires_at = excluded.refresh_expires_at,
        authorized_by_user_id = excluded.authorized_by_user_id,
        updated_at = excluded.updated_at
      WHERE EXISTS (
        SELECT 1 FROM shipping_provider_oauth_refresh_locks
        WHERE provider = ? AND environment = ? AND lock_id = ?
          AND expires_at > CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)
      )
      AND EXISTS (
        SELECT 1 FROM shipping_provider_tokens
        WHERE provider = ? AND environment = ? AND refresh_token = ?
      )
      RETURNING provider
    `).bind(
      PROVIDER,
      ENVIRONMENT,
      tokenPair.accessToken,
      tokenPair.refreshToken,
      tokenPair.tokenType,
      tokenPair.scope,
      tokenPair.expiresAt,
      tokenPair.refreshExpiresAt,
      authorizedByUserId,
      tokenPair.storedAt,
      PROVIDER,
      ENVIRONMENT,
      lockId,
      PROVIDER,
      ENVIRONMENT,
      expectedRefreshToken,
      PROVIDER,
      ENVIRONMENT,
      lockId,
      PROVIDER,
      ENVIRONMENT,
      expectedRefreshToken,
    ).first()
    if (!result) throw new OAuthTokenError('rotation_not_persisted')
  } catch {
    throw new OAuthTokenError('rotation_not_persisted')
  }
}

export async function exchangeAndStoreToken({
  env,
  config,
  grantType,
  code,
  refreshToken,
  authorizedByUserId,
  fetchImpl = fetch,
  now = Date.now(),
}) {
  const tokenPair = await exchangeToken({ config, grantType, code, refreshToken, fetchImpl, now })
  tokenPair.storedAt = now
  await storeTokenPair(env, tokenPair, authorizedByUserId)
  return tokenPair
}

async function readTokenPair(env) {
  if (!env.DB) throw new OAuthTokenError('storage_unavailable')
  try {
    return await env.DB.prepare(`
      SELECT access_token, refresh_token, token_type, scope, expires_at,
        refresh_expires_at, authorized_by_user_id, updated_at
      FROM shipping_provider_tokens
      WHERE provider = ? AND environment = ?
    `).bind(PROVIDER, ENVIRONMENT).first()
  } catch {
    throw new OAuthTokenError('storage_unavailable')
  }
}

function hasValidAccessToken(tokenPair, now) {
  return typeof tokenPair?.access_token === 'string'
    && tokenPair.access_token.length > 0
    && Number(tokenPair.expires_at) > now + ACCESS_TOKEN_REFRESH_MARGIN_MS
}

function hasExpiredRefreshToken(tokenPair, now) {
  const expiresAt = tokenPair.refresh_expires_at == null
    ? Number(tokenPair.updated_at) + REFRESH_TOKEN_LIFETIME_MS
    : Number(tokenPair.refresh_expires_at)
  return !Number.isFinite(expiresAt) || expiresAt <= now
}

async function claimRefreshLock(env, lockId) {
  try {
    const lock = await env.DB.prepare(`
      INSERT INTO shipping_provider_oauth_refresh_locks
        (provider, environment, lock_id, expires_at, cooldown_until)
      VALUES (?, ?, ?, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) + ?, 0)
      ON CONFLICT (provider, environment) DO UPDATE SET
        lock_id = excluded.lock_id,
        expires_at = excluded.expires_at,
        cooldown_until = 0
      WHERE shipping_provider_oauth_refresh_locks.expires_at <= CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)
        AND shipping_provider_oauth_refresh_locks.cooldown_until <= CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)
      RETURNING lock_id
    `).bind(
      PROVIDER,
      ENVIRONMENT,
      lockId,
      REFRESH_LOCK_LEASE_MS,
    ).first()
    return lock?.lock_id === lockId
  } catch {
    throw new OAuthTokenError('storage_unavailable')
  }
}

async function readRefreshLockState(env) {
  try {
    return await env.DB.prepare(`
      SELECT lock_id, expires_at, cooldown_until,
        expires_at > CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) AS lock_active,
        cooldown_until > CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) AS cooldown_active
      FROM shipping_provider_oauth_refresh_locks
      WHERE provider = ? AND environment = ?
    `).bind(PROVIDER, ENVIRONMENT).first()
  } catch {
    throw new OAuthTokenError('storage_unavailable')
  }
}

async function releaseRefreshLock(env, lockId, cooldownMs = 0) {
  try {
    await env.DB.prepare(`
      UPDATE shipping_provider_oauth_refresh_locks
      SET lock_id = '',
        expires_at = CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER),
        cooldown_until = CASE WHEN ? > 0
          THEN CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) + ?
          ELSE 0
        END
      WHERE provider = ? AND environment = ? AND lock_id = ?
    `).bind(cooldownMs, cooldownMs, PROVIDER, ENVIRONMENT, lockId).run()
  } catch {
    // The lease expires automatically if cleanup cannot reach D1.
  }
}

function wait(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

export async function getValidAccessToken(env, config, {
  fetchImpl = fetch,
  now = Date.now,
  sleep = wait,
  maxWaitMs = REFRESH_WAIT_MS,
  pollIntervalMs = REFRESH_POLL_INTERVAL_MS,
} = {}) {
  const initialTokenPair = await readTokenPair(env)
  if (!initialTokenPair) throw new OAuthTokenError('not_connected')

  const initialTime = now()
  if (hasValidAccessToken(initialTokenPair, initialTime)) return initialTokenPair.access_token
  if (hasExpiredRefreshToken(initialTokenPair, initialTime)) {
    throw new OAuthTokenError('reauthorization_required')
  }
  if (!config?.clientId || !config?.clientSecret || !config?.supportEmail) {
    throw new OAuthTokenError('configuration')
  }

  const deadline = initialTime + maxWaitMs
  while (true) {
    const currentTime = now()
    const latestTokenPair = await readTokenPair(env)
    if (!latestTokenPair) throw new OAuthTokenError('not_connected')
    if (hasValidAccessToken(latestTokenPair, currentTime)) return latestTokenPair.access_token
    if (hasExpiredRefreshToken(latestTokenPair, currentTime)) {
      throw new OAuthTokenError('reauthorization_required')
    }
    if (currentTime >= deadline) throw new OAuthTokenError('refresh_in_progress')

    const lockId = crypto.randomUUID()
    const lockAcquired = await claimRefreshLock(env, lockId)
    if (lockAcquired) {
      let cooldownMs = 0
      try {
        const tokenPair = await readTokenPair(env)
        const refreshTime = now()
        if (!tokenPair) throw new OAuthTokenError('not_connected')
        if (hasValidAccessToken(tokenPair, refreshTime)) return tokenPair.access_token
        if (hasExpiredRefreshToken(tokenPair, refreshTime)) {
          throw new OAuthTokenError('reauthorization_required')
        }

        let renewedTokenPair
        try {
          renewedTokenPair = await exchangeToken({
            config,
            grantType: 'refresh_token',
            refreshToken: tokenPair.refresh_token,
            fallbackScope: tokenPair.scope || DEFAULT_SCOPE,
            fetchImpl,
            now: refreshTime,
          })
        } catch {
          cooldownMs = REFRESH_FAILURE_COOLDOWN_MS
          throw new OAuthTokenError('refresh_failed')
        }
        renewedTokenPair.storedAt = refreshTime
        try {
          await storeRefreshedTokenPair(
            env,
            renewedTokenPair,
            tokenPair.authorized_by_user_id,
            lockId,
            tokenPair.refresh_token,
          )
        } catch {
          cooldownMs = REFRESH_FAILURE_COOLDOWN_MS
          throw new OAuthTokenError('rotation_not_persisted')
        }
        return renewedTokenPair.accessToken
      } finally {
        await releaseRefreshLock(env, lockId, cooldownMs)
      }
    }

    const lockState = await readRefreshLockState(env)
    if (lockState?.cooldown_active) throw new OAuthTokenError('refresh_cooldown')

    const remainingWait = deadline - now()
    if (remainingWait <= 0) continue
    await sleep(Math.min(pollIntervalMs, remainingWait))
  }
}
