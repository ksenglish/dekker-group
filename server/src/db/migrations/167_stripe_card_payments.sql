-- Card payments on the online invoice through Stripe (Kyle, 27/12/2026).
-- Ready to connect: nothing is taken until STRIPE_SECRET_KEY and
-- STRIPE_WEBHOOK_SECRET are set on the server.

-- A card payment is recorded once, whichever way Stripe tells us about it
-- (it retries webhooks), keyed on its Checkout Session.
ALTER TABLE invoice_payments ADD COLUMN IF NOT EXISTS stripe_session_id TEXT;
ALTER TABLE invoice_payments ADD COLUMN IF NOT EXISTS surcharge_cents INTEGER NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX IF NOT EXISTS idx_invoice_payments_stripe_session
  ON invoice_payments (stripe_session_id) WHERE stripe_session_id IS NOT NULL;

-- On, with the card surcharge passed on to the customer by default. No rate
-- was given: until one is set, Pay by card isn't offered, so a card payment
-- never goes through without the surcharge Kyle wants on it.
INSERT INTO settings (key, value)
VALUES ('card_payments', '{"enabled": true, "surcharge": true, "surcharge_percent": null, "surcharge_fixed": 0}')
ON CONFLICT (key) DO NOTHING;
