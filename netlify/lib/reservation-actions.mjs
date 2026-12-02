export function getReservationWorkerEndpoint(path, env = process.env) {
  try {
    const workerUrl = new URL(env.RESERVATION_WORKER_URL)
    // Local ONLY under Netlify Dev. Netlify does not give functions CONTEXT (or NODE_ENV) at
    // runtime, so "no CONTEXT" must NOT mean local: on the live site that refused every
    // release / late-Pix call to the https Worker (bug found in 5I step 7, 2026-12-02).
    const localContext = env.NETLIFY_DEV === 'true' || env.CONTEXT === 'dev'
    const localHost = ['localhost', '127.0.0.1', '::1'].includes(workerUrl.hostname)
    if ((localContext && !localHost) || (!localHost && workerUrl.protocol !== 'https:')) {
      throw new Error('Invalid reservation Worker target.')
    }
    return new URL(path, workerUrl)
  } catch {
    return null
  }
}

// Asks the Worker whether a late Pix order's bags are still free (and claims them briefly).
// Missing configuration or Worker errors throw, so confirmation fails closed with 503.
export async function checkLatePixAvailability({ orderId, productIds }, {
  env = process.env,
  fetchImpl = fetch,
} = {}) {
  const endpoint = getReservationWorkerEndpoint('/api/internal/reservations/late-pix-check', env)
  const workerSecret = env.WORKER_SHARED_SECRET
  if (!endpoint || !workerSecret) throw new Error('Late Pix availability check is not configured.')
  const response = await fetchImpl(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Worker-Secret': workerSecret,
    },
    body: JSON.stringify({ orderId, productIds }),
    signal: AbortSignal.timeout(5000),
  })
  if (!response.ok) throw new Error('Late Pix availability check failed.')
  const result = await response.json()
  return result?.available === true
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
