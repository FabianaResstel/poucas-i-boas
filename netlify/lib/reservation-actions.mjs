export function getReservationWorkerEndpoint(path, env = process.env) {
  try {
    const workerUrl = new URL(env.RESERVATION_WORKER_URL)
    const localContext = env.CONTEXT === 'dev'
      || env.CONTEXT === 'deploy-preview'
      || env.CONTEXT === 'branch-deploy'
      || env.NETLIFY_DEV === 'true'
      || (!env.CONTEXT && env.NODE_ENV !== 'production')
    const localHost = ['localhost', '127.0.0.1', '::1'].includes(workerUrl.hostname)
    if ((localContext && !localHost) || (!localHost && workerUrl.protocol !== 'https:')) {
      throw new Error('Invalid reservation Worker target.')
    }
    return new URL(path, workerUrl)
  } catch {
    return null
  }
}

export async function forwardReservationAction(response, {
  env = process.env,
  fetchImpl = fetch,
} = {}) {
  let body
  try {
    body = await response.clone().json()
  } catch {
    return response
  }
  const action = body?.reservationAction
  if (action?.type !== 'release') return response

  const endpoint = getReservationWorkerEndpoint('/api/internal/reservations/release', env)
  if (!endpoint) return Response.json({ error: 'Não foi possível liberar a reserva agora.' }, { status: 503 })
  if (!env.WORKER_SHARED_SECRET) {
    return Response.json({ error: 'Não foi possível liberar a reserva agora.' }, { status: 503 })
  }

  let released
  try {
    released = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Worker-Secret': env.WORKER_SHARED_SECRET,
      },
      body: JSON.stringify({
        orderId: action.orderId,
        productIds: action.productIds,
      }),
      signal: AbortSignal.timeout(8000),
    })
  } catch {
    return Response.json({ error: 'Não foi possível liberar a reserva agora.' }, { status: 503 })
  }
  if (!released.ok) return Response.json({ error: 'Não foi possível liberar a reserva agora.' }, { status: 503 })
  return response
}
