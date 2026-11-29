ALTER TABLE bag_reservations ADD COLUMN cancelled_order_id TEXT;

CREATE INDEX bag_reservations_cancelled_order_idx
  ON bag_reservations (cancelled_order_id)
  WHERE cancelled_order_id IS NOT NULL;
