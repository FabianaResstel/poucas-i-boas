import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import pg from 'pg'
import { formatOrderNumber, toSettings, validateSettings } from '../lib/payment-settings.mjs'
import { reaisToCents } from '../lib/money.mjs'

test('formats sequential identity values as PB order numbers', () => {
  assert.equal(formatOrderNumber(1), 'PB-0001')
  assert.equal(formatOrderNumber(42), 'PB-0042')
  assert.equal(formatOrderNumber(10000), 'PB-10000')
  assert.throws(() => formatOrderNumber(0), /Número do pedido inválido/)
})

test('converts catalog reais to integer centavos without floating point rounding', () => {
  assert.equal(reaisToCents('325'), 32500)
  assert.equal(reaisToCents('325.50'), 32550)
  assert.equal(reaisToCents(0.1), 10)
  assert.throws(() => reaisToCents('12.345'), /Preço inválido/)
  assert.throws(() => reaisToCents('-1.00'), /Preço inválido/)
})

test('settings include Pix city and seller WhatsApp and validate both fields', () => {
  const settings = toSettings({
    pix_key: 'pix@example.com',
    pix_recipient: 'Francita Collistet',
    pix_city: 'Vitoria',
    seller_whatsapp: '5527999999999',
    origin_cep: '29090-030',
    box_length_cm: 30,
    box_width_cm: 28,
    box_height_cm: 5,
    box_weight_grams: 35,
    bags_per_box: 2,
    free_pac_item_threshold: 2,
    delivery_min_business_days: 7,
    delivery_max_business_days: 15,
  })
  assert.equal(settings.pixCity, 'Vitoria')
  assert.equal(settings.sellerWhatsapp, '5527999999999')
  assert.equal(validateSettings(settings), null)
  assert.match(validateSettings({ ...settings, pixCity: undefined }), /dados do Pix e do WhatsApp/)
  assert.match(validateSettings({ ...settings, sellerWhatsapp: null }), /dados do Pix e do WhatsApp/)
})

test('5K: settings expose cardLinkMinCents (default 0) and validate it', () => {
  const row = {
    pix_key: '', pix_recipient: '', pix_city: '', seller_whatsapp: '5527999999999',
    origin_cep: '29090-030', box_length_cm: 30, box_width_cm: 28, box_height_cm: 5, box_weight_grams: 35,
    bags_per_box: 2, free_pac_item_threshold: 2, delivery_min_business_days: 7, delivery_max_business_days: 15,
  }
  assert.equal(toSettings(row).cardLinkMinCents, 0)
  // PostgreSQL returns BIGINT as a string.
  const settings = toSettings({ ...row, card_link_min_cents: '15000' })
  assert.equal(settings.cardLinkMinCents, 15000)
  assert.equal(validateSettings(settings), null)
  // Optional on save (the current dashboard does not send it yet).
  const { cardLinkMinCents, ...withoutMin } = settings
  assert.equal(validateSettings(withoutMin), null)
  for (const bad of [-1, 1.5, '100', null]) {
    assert.match(validateSettings({ ...settings, cardLinkMinCents: bad }), /valor mínimo para cartão em 3x/)
  }
})

test('Netlify orders migration allocates unique sequential identity numbers on local PostgreSQL', async (t) => {
  const statePath = path.resolve('.netlify/state.json')
  let state
  try {
    state = JSON.parse(await readFile(statePath, 'utf8'))
  } catch {
    t.skip('No local Netlify database state is available.')
    return
  }

  const connectionString = process.env.NETLIFY_DB_URL ?? state.dbConnectionString
  let databaseUrl
  try {
    databaseUrl = new URL(connectionString)
  } catch {
    t.skip('No valid local Netlify database connection is available.')
    return
  }
  if (!['localhost', '127.0.0.1', '::1'].includes(databaseUrl.hostname)) {
    t.skip('Safety check: refusing to connect anywhere except a local database.')
    return
  }

  const pool = new pg.Pool({ connectionString })
  const ids = [crypto.randomUUID(), crypto.randomUUID()]
  let previousSettings
  let connected = false
  try {
    try {
      await pool.query('SELECT 1')
      connected = true
    } catch {
      t.skip('The localhost database is not running.')
      return
    }
    const { rows: settingsRows } = await pool.query(
      'SELECT pix_city, seller_whatsapp FROM store_settings WHERE id = 1',
    )
    assert.equal(settingsRows.length, 1)
    previousSettings = settingsRows[0]
    await pool.query(
      'UPDATE store_settings SET pix_city = $1, seller_whatsapp = $2 WHERE id = 1',
      ['Local Test City', '15550000000'],
    )
    const { rows: updatedSettings } = await pool.query(
      'SELECT pix_city, seller_whatsapp FROM store_settings WHERE id = 1',
    )
    assert.deepEqual(updatedSettings[0], { pix_city: 'Local Test City', seller_whatsapp: '15550000000' })
    const insert = (id) => pool.query(`
      INSERT INTO orders (
        id, customer_name, customer_email, customer_phone, shipping_address,
        shipping_option, shipping_amount_cents, bags_subtotal_cents,
        pix_discount_cents, total_cents, payment_method, payment_status,
        order_status, items
      ) VALUES ($1, 'Local test', 'local@example.invalid', '0000000000', '{}',
        'PAC', 1234, 5000, 0, 6234, 'card', 'aguardando_cartao',
        'Aguardando pagamento', '[]')
      RETURNING order_number, shipping_amount_cents, bags_subtotal_cents, total_cents,
        payment_status, order_status
    `, [id])
    const results = await Promise.all(ids.map(insert))
    const numbers = results.map(({ rows }) => Number(rows[0].order_number)).sort((a, b) => a - b)
    assert.equal(numbers[1], numbers[0] + 1)
    assert.equal(formatOrderNumber(numbers[0]), `PB-${String(numbers[0]).padStart(4, '0')}`)
    assert.deepEqual(results[0].rows[0] && {
      shipping: Number(results[0].rows[0].shipping_amount_cents),
      bags: Number(results[0].rows[0].bags_subtotal_cents),
      total: Number(results[0].rows[0].total_cents),
      paymentStatus: results[0].rows[0].payment_status,
      orderStatus: results[0].rows[0].order_status,
    }, {
      shipping: 1234,
      bags: 5000,
      total: 6234,
      paymentStatus: 'aguardando_cartao',
      orderStatus: 'Aguardando pagamento',
    })
    await assert.rejects(pool.query(`
      INSERT INTO orders (
        id, customer_name, customer_email, customer_phone, shipping_address,
        shipping_option, shipping_amount_cents, bags_subtotal_cents,
        pix_discount_cents, total_cents, payment_method, payment_status,
        order_status, items
      ) VALUES ($1, 'Local test', 'local@example.invalid', '0000000000', '{}',
        'PAC', -1, 5000, 0, 4999, 'card', 'aguardando_cartao',
        'Aguardando pagamento', '[]')
    `, [crypto.randomUUID()]))
    await assert.rejects(pool.query(`
      INSERT INTO orders (
        id, customer_name, customer_email, customer_phone, shipping_address,
        shipping_option, shipping_amount_cents, bags_subtotal_cents,
        pix_discount_cents, total_cents, payment_method, payment_status,
        order_status, items
      ) VALUES ($1, 'Local test', 'local@example.invalid', '0000000000', '{}',
        'PAC', 0, 5000, 0, 5000, 'pix', 'unknown',
        'Aguardando pagamento', '[]')
    `, [crypto.randomUUID()]))
  } finally {
    if (connected) {
      await pool.query('DELETE FROM orders WHERE id = ANY($1::text[])', [ids])
      const { rows: settingsRows } = await pool.query(
        'SELECT id FROM store_settings WHERE id = 1',
      )
      if (settingsRows.length && previousSettings) {
        await pool.query(
          'UPDATE store_settings SET pix_city = $1, seller_whatsapp = $2 WHERE id = 1',
          [previousSettings.pix_city, previousSettings.seller_whatsapp],
        )
      }
    }
    await pool.end()
  }
})

async function openLocalPool(t) {
  let state
  try {
    state = JSON.parse(await readFile(path.resolve('.netlify/state.json'), 'utf8'))
  } catch {
    t.skip('No local Netlify database state is available.')
    return null
  }
  const connectionString = process.env.NETLIFY_DB_URL ?? state.dbConnectionString
  let databaseUrl
  try {
    databaseUrl = new URL(connectionString)
  } catch {
    t.skip('No valid local Netlify database connection is available.')
    return null
  }
  if (!['localhost', '127.0.0.1', '::1'].includes(databaseUrl.hostname)) {
    t.skip('Safety check: refusing to connect anywhere except a local database.')
    return null
  }
  const pool = new pg.Pool({ connectionString })
  try {
    await pool.query('SELECT 1')
  } catch {
    await pool.end()
    t.skip('The localhost database is not running.')
    return null
  }
  return pool
}

const insertTestOrder = (pool, id, { method, status, discount = 0 }) => pool.query(`
  INSERT INTO orders (
    id, customer_name, customer_email, customer_phone, shipping_address,
    shipping_option, shipping_amount_cents, bags_subtotal_cents,
    pix_discount_cents, total_cents, payment_method, payment_status,
    order_status, items
  ) VALUES ($1, 'Local test', 'local@example.invalid', '0000000000', '{}',
    'PAC', 1000, 5000, $2, $3, $4, $5, 'Aguardando pagamento', '[]')
  RETURNING payment_method, payment_status, total_cents
`, [id, discount, 5000 - discount + 1000, method, status])

test('5K migration: card_link method, aguardando_link_cartao status and card_link_min_cents on local PostgreSQL', async (t) => {
  const pool = await openLocalPool(t)
  if (!pool) return
  const ids = []
  const newId = () => {
    const id = crypto.randomUUID()
    ids.push(id)
    return id
  }
  let previousMin
  try {
    // New method + new status are accepted; total = bags + shipping, no discount.
    const { rows } = await insertTestOrder(pool, newId(), {
      method: 'card_link', status: 'aguardando_link_cartao',
    })
    assert.deepEqual(
      { method: rows[0].payment_method, status: rows[0].payment_status, total: Number(rows[0].total_cents) },
      { method: 'card_link', status: 'aguardando_link_cartao', total: 6000 },
    )

    // Reused statuses still work for card_link.
    for (const status of ['pago', 'expirado', 'cancelado']) {
      await insertTestOrder(pool, newId(), { method: 'card_link', status })
    }

    // Old pix / card orders are still valid.
    await insertTestOrder(pool, newId(), { method: 'pix', status: 'aguardando_pix', discount: 500 })
    await insertTestOrder(pool, newId(), { method: 'card', status: 'aguardando_cartao' })

    // Unknown method / status are still refused.
    await assert.rejects(
      insertTestOrder(pool, crypto.randomUUID(), { method: 'boleto', status: 'aguardando_link_cartao' }),
      /orders_payment_method_check/,
    )
    await assert.rejects(
      insertTestOrder(pool, crypto.randomUUID(), { method: 'card_link', status: 'aguardando_boleto' }),
      /orders_payment_status_check/,
    )

    // card_link_min_cents: exists, defaults to 0, refuses negatives.
    const { rows: columnRows } = await pool.query(`
      SELECT column_default, is_nullable, data_type
      FROM information_schema.columns
      WHERE table_name = 'store_settings' AND column_name = 'card_link_min_cents'
    `)
    assert.equal(columnRows.length, 1)
    assert.equal(columnRows[0].data_type, 'bigint')
    assert.equal(columnRows[0].is_nullable, 'NO')
    assert.equal(columnRows[0].column_default, '0')

    const { rows: settingsRows } = await pool.query(
      'SELECT card_link_min_cents FROM store_settings WHERE id = 1',
    )
    assert.equal(settingsRows.length, 1)
    previousMin = settingsRows[0].card_link_min_cents
    await assert.rejects(
      pool.query('UPDATE store_settings SET card_link_min_cents = -1 WHERE id = 1'),
      /check constraint/,
    )
    await pool.query('UPDATE store_settings SET card_link_min_cents = 15000 WHERE id = 1')
    const { rows: updated } = await pool.query(
      'SELECT card_link_min_cents FROM store_settings WHERE id = 1',
    )
    assert.equal(Number(updated[0].card_link_min_cents), 15000)
  } finally {
    await pool.query('DELETE FROM orders WHERE id = ANY($1::text[])', [ids])
    if (previousMin !== undefined) {
      await pool.query('UPDATE store_settings SET card_link_min_cents = $1 WHERE id = 1', [previousMin])
    }
    await pool.end()
  }
})
