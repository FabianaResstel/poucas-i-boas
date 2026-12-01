-- Task 5K: manual card link ("Cartão em até 3x sem juros").
-- New payment method `card_link` and its waiting status `aguardando_link_cartao`.
-- The old CHECKs were created inline in 20261129090000, so PostgreSQL named them
-- orders_payment_method_check and orders_payment_status_check.
ALTER TABLE orders DROP CONSTRAINT orders_payment_method_check;
ALTER TABLE orders ADD CONSTRAINT orders_payment_method_check
  CHECK (payment_method IN ('card', 'pix', 'card_link'));

ALTER TABLE orders DROP CONSTRAINT orders_payment_status_check;
ALTER TABLE orders ADD CONSTRAINT orders_payment_status_check
  CHECK (payment_status IN (
    'aguardando_pix', 'aguardando_cartao', 'aguardando_link_cartao',
    'pago', 'expirado', 'cancelado'
  ));

-- Minimum order total (bags + shipping, in centavos) for the card link option.
-- 0 = no minimum.
ALTER TABLE store_settings
  ADD COLUMN card_link_min_cents BIGINT NOT NULL DEFAULT 0
  CHECK (card_link_min_cents >= 0);
