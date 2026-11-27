CREATE TABLE IF NOT EXISTS shipping_provider_oauth_refresh_locks (
  provider TEXT NOT NULL,
  environment TEXT NOT NULL CHECK (environment IN ('sandbox', 'production')),
  lock_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (provider, environment)
);
