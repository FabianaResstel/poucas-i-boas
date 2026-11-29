ALTER TABLE orders
  ADD COLUMN customer_access_token_hash CHAR(64)
  CHECK (customer_access_token_hash IS NULL OR customer_access_token_hash ~ '^[0-9a-f]{64}$');
