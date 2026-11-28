CREATE TABLE bag_reservations (
  product_id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL,
  ip_hash TEXT NOT NULL,
  reserved_at_ms INTEGER NOT NULL,
  expires_at_ms INTEGER NOT NULL,
  CHECK (expires_at_ms > reserved_at_ms)
);

CREATE INDEX bag_reservations_customer_expiry_idx
  ON bag_reservations (customer_id, expires_at_ms);

CREATE INDEX bag_reservations_ip_expiry_idx
  ON bag_reservations (ip_hash, expires_at_ms);

CREATE INDEX bag_reservations_expiry_idx
  ON bag_reservations (expires_at_ms);
