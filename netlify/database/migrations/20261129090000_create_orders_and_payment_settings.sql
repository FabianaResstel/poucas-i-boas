ALTER TABLE store_settings
  ADD COLUMN pix_city TEXT NOT NULL DEFAULT '',
  ADD COLUMN seller_whatsapp TEXT NOT NULL DEFAULT '';

CREATE TABLE orders (
  id TEXT PRIMARY KEY,
  order_number BIGINT GENERATED ALWAYS AS IDENTITY UNIQUE,
  customer_name TEXT NOT NULL,
  customer_email TEXT NOT NULL,
  customer_phone TEXT NOT NULL,
  shipping_address JSONB NOT NULL CHECK (jsonb_typeof(shipping_address) = 'object'),
  shipping_option TEXT NOT NULL,
  shipping_amount_cents BIGINT NOT NULL CHECK (shipping_amount_cents >= 0),
  bags_subtotal_cents BIGINT NOT NULL CHECK (bags_subtotal_cents >= 0),
  pix_discount_cents BIGINT NOT NULL DEFAULT 0 CHECK (pix_discount_cents >= 0),
  total_cents BIGINT NOT NULL CHECK (total_cents >= 0),
  payment_method TEXT NOT NULL CHECK (payment_method IN ('card', 'pix')),
  payment_status TEXT NOT NULL CHECK (payment_status IN (
    'aguardando_pix', 'aguardando_cartao', 'pago', 'expirado', 'cancelado'
  )),
  order_status TEXT NOT NULL CHECK (order_status IN (
    'Aguardando pagamento', 'Em preparação', 'Enviado', 'Entregue', 'Cancelado'
  )),
  items JSONB NOT NULL CHECK (jsonb_typeof(items) = 'array'),
  stripe_session_id TEXT UNIQUE,
  payment_expires_at TIMESTAMPTZ,
  reservation_expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (total_cents = bags_subtotal_cents - pix_discount_cents + shipping_amount_cents),
  CHECK (pix_discount_cents <= bags_subtotal_cents)
);

CREATE INDEX orders_created_at_idx ON orders (created_at DESC);
CREATE INDEX orders_payment_status_idx ON orders (payment_status);
