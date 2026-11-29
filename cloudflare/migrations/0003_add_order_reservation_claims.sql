ALTER TABLE bag_reservations
  ADD COLUMN order_id TEXT;

ALTER TABLE bag_reservations
  ADD COLUMN order_payment_method TEXT
  CHECK (order_payment_method IS NULL OR order_payment_method IN ('card', 'pix'));

ALTER TABLE bag_reservations
  ADD COLUMN order_previous_expires_at_ms INTEGER;

CREATE INDEX bag_reservations_order_id_idx ON bag_reservations (order_id);
