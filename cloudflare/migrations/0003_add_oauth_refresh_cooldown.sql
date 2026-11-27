ALTER TABLE shipping_provider_oauth_refresh_locks
ADD COLUMN cooldown_until INTEGER NOT NULL DEFAULT 0;
