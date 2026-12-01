import { getDatabase } from '@netlify/database'
import { dashboardUserGetter } from '../lib/local-admin.mjs'
import { toSettings, validateSettings } from '../lib/payment-settings.mjs'

const db = getDatabase()

function json(data, status = 200) {
  return Response.json(data, {
    status,
    headers: { 'Cache-Control': 'no-store' },
  })
}

async function requireAdmin(request, context) {
  const user = await dashboardUserGetter(request, context)()
  if (!user) return json({ error: 'Entre no painel para continuar.' }, 401)
  if (!user.roles?.includes('admin')) return json({ error: 'Você não tem permissão para alterar as configurações.' }, 403)
  return null
}

export default async function settingsHandler(request, context) {
  try {
    if (request.method === 'GET') {
      const [row] = await db.sql`SELECT * FROM store_settings WHERE id = 1`
      if (!row) return json({ error: 'As configurações da loja ainda não foram criadas.' }, 404)
      return json(toSettings(row))
    }

    if (request.method !== 'PUT') return json({ error: 'Método não permitido.' }, 405)

    const accessError = await requireAdmin(request, context)
    if (accessError) return accessError

    let settings
    try {
      settings = await request.json()
    } catch {
      return json({ error: 'O conteúdo enviado não é um JSON válido.' }, 400)
    }

    const validationError = validateSettings(settings)
    if (validationError) return json({ error: validationError }, 400)

    const [row] = await db.sql`
      UPDATE store_settings SET
        pix_key = ${settings.pixKey.trim()},
        pix_recipient = ${settings.pixRecipient.trim()},
        pix_city = ${settings.pixCity.trim()},
        seller_whatsapp = ${settings.sellerWhatsapp.trim()},
        origin_cep = ${settings.originCep.trim()},
        box_length_cm = ${Number(settings.boxLength)},
        box_width_cm = ${Number(settings.boxWidth)},
        box_height_cm = ${Number(settings.boxHeight)},
        box_weight_grams = ${Number(settings.boxWeight)},
        bags_per_box = ${Number(settings.bagsPerBox)},
        free_pac_item_threshold = ${Number(settings.freePacItems)},
        delivery_min_business_days = ${Number(settings.deliveryMin)},
        delivery_max_business_days = ${Number(settings.deliveryMax)},
        card_link_min_cents = COALESCE(${settings.cardLinkMinCents ?? null}::bigint, card_link_min_cents),
        updated_at = NOW()
      WHERE id = 1
      RETURNING *
    `
    if (!row) return json({ error: 'As configurações da loja não foram encontradas.' }, 404)
    return json(toSettings(row))
  } catch (error) {
    console.error('Settings API error:', error)
    return json({ error: 'Não foi possível carregar ou salvar as configurações.' }, 500)
  }
}

export const config = { path: '/api/settings' }
