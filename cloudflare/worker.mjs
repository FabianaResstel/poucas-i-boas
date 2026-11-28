import { handleShippingQuote } from './shipping-quote.mjs'

const STORE_ORIGIN = 'https://poucas-i-boas.netlify.app'
const QUOTE_PATH = '/api/shipping/quote'
const LOCAL_DEV_ORIGIN = 'http://localhost:5173'

function isAllowedOrigin(origin, env) {
  return origin === STORE_ORIGIN
    || (env.LOCAL_DEV_ORIGIN === LOCAL_DEV_ORIGIN && origin === LOCAL_DEV_ORIGIN)
}

function corsHeaders(origin) {
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '86400',
    'Cache-Control': 'no-store',
    'Vary': 'Origin',
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    const origin = request.headers.get('Origin')

    if (url.pathname === QUOTE_PATH && request.method === 'OPTIONS') {
      if (!isAllowedOrigin(origin, env)) return new Response(null, { status: 403 })
      return new Response(null, { status: 204, headers: corsHeaders(origin) })
    }

    if (url.pathname === QUOTE_PATH) {
      if (origin && !isAllowedOrigin(origin, env)) return new Response(null, { status: 403 })
      return handleShippingQuote(request, env)
    }

    return new Response('Não encontrado.', { status: 404 })
  },
}
