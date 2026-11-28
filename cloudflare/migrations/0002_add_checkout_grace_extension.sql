ALTER TABLE bag_reservations
ADD COLUMN checkout_grace_extended INTEGER NOT NULL DEFAULT 0
CHECK (checkout_grace_extended IN (0, 1));
