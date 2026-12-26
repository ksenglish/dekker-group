-- The build of 26/12/2026 (Kyle's list from the call). One migration for the
-- lot; each part says what it is for.

-- ── Email templates: invoices, deposits and booking confirmations ──────────
-- Invoices are emailed from an editable template, like quotes
-- (services/invoiceEmail.js), and the booking confirmation has its own
-- (services/bookingConfirm.js).
ALTER TABLE email_templates DROP CONSTRAINT IF EXISTS email_templates_category_check;
ALTER TABLE email_templates ADD CONSTRAINT email_templates_category_check
  CHECK (category IN ('quote', 'invoice', 'deposit_invoice', 'booking_confirmation', 'job'));

INSERT INTO email_templates (category, name, subject, body, is_default)
SELECT 'invoice', 'Invoice', 'Invoice {{invoice_number}} from {{company_name}}',
  E'Hi {{customer_first_name}},\n\nPlease find attached invoice {{invoice_number}}.\n\nAmount due: {{amount_due}} (incl. GST), due by {{due_date}}.\n\n{{online_link}}\n\nPayment details are on the invoice. Please use {{invoice_number}} as the reference.\n\nIf you have any questions, just reply to this email.\n\nKind regards,\n{{company_name}}',
  true
WHERE NOT EXISTS (SELECT 1 FROM email_templates WHERE category = 'invoice');

INSERT INTO email_templates (category, name, subject, body, is_default)
SELECT 'deposit_invoice', 'Deposit invoice', 'Deposit invoice {{invoice_number}} from {{company_name}}',
  E'Hi {{customer_first_name}},\n\nThank you for accepting our quote. Please find attached deposit invoice {{invoice_number}}.\n\nDeposit due: {{amount_due}} (incl. GST), by {{due_date}}.\n\n{{online_link}}\n\nPayment details are on the invoice. Please use {{invoice_number}} as the reference. The balance is invoiced when the job is complete, less this deposit.\n\nIf you have any questions, just reply to this email.\n\nKind regards,\n{{company_name}}',
  true
WHERE NOT EXISTS (SELECT 1 FROM email_templates WHERE category = 'deposit_invoice');

-- ── Day-before reminders asked for by the office ────────────────────────────
-- Automatic reminders go only before a job's first day; the office can ask
-- for one before any later visit day (services/jobReminders.js).
CREATE TABLE IF NOT EXISTS job_reminder_requests (
  job_id       UUID NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  visit_date   DATE NOT NULL,
  requested_by UUID REFERENCES users(id) ON DELETE SET NULL,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (job_id, visit_date)
);

-- ── Online bookings confirmed by the office ─────────────────────────────────
-- A date the customer picks is pencilled in; the office confirms it by phone
-- or with the booking confirmation email (services/bookingConfirm.js).
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS booking_confirmed_at TIMESTAMPTZ;
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS booking_confirmed_by UUID REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS booking_confirm_method VARCHAR(20);
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS booking_confirm_notified_at TIMESTAMPTZ;
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS booking_start_date DATE;
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS booking_start_time TIME;

INSERT INTO email_templates (category, name, subject, body, is_default)
SELECT 'booking_confirmation', 'Booking confirmation', 'Your start date is confirmed: {{start_date}}',
  E'Hi {{customer_first_name}},\n\nThanks for booking in with us. We are confirming your start date and time:\n\nStart: {{start_date}} at {{start_time}}\n\nWe will see you then. If anything changes, just reply to this email or give us a call.\n\nKind regards,\n{{sender_name}}\n{{company_name}}',
  true
WHERE NOT EXISTS (SELECT 1 FROM email_templates WHERE category = 'booking_confirmation');

-- ── Cost as a % of sell, per product ────────────────────────────────────────
-- For something sold at a fixed price that changes job to job (lawn mowing at
-- $40 or $60): its cost is this % of the price the line charges
-- (services/lineCost.js). NULL: a real supplier cost (cost_price) instead.
ALTER TABLE products ADD COLUMN IF NOT EXISTS cost_pct_of_sell NUMERIC(5,2);
ALTER TABLE products DROP CONSTRAINT IF EXISTS products_cost_pct_of_sell_range;
ALTER TABLE products ADD CONSTRAINT products_cost_pct_of_sell_range
  CHECK (cost_pct_of_sell IS NULL OR (cost_pct_of_sell > 0 AND cost_pct_of_sell <= 100));

-- ── A proposal's own pictures ───────────────────────────────────────────────
-- A fence style's real install photo (the quote line's thumbnail) and its
-- technical drawing (the first brochure), from Presenter Setup. NULL: the
-- dearest product's, as before (utils/quoteLineMedia.js).
ALTER TABLE job_proposals ADD COLUMN IF NOT EXISTS media_product_id UUID REFERENCES products(id) ON DELETE SET NULL;

-- ── Supplier bills to Xero by themselves ────────────────────────────────────
-- A scanned bill on a job goes to Xero once its lines add up to the total on
-- the document; one that doesn't is flagged in Reports > Costs with a
-- suggested fix (services/billAutoSend.js). Only bills scanned from now on.
ALTER TABLE job_cost_scans ADD COLUMN IF NOT EXISTS document_total NUMERIC(12,2);
ALTER TABLE job_cost_scans ADD COLUMN IF NOT EXISTS total_incl_gst NUMERIC(12,2);
ALTER TABLE job_cost_scans ADD COLUMN IF NOT EXISTS total_check VARCHAR(20);
ALTER TABLE job_cost_scans ADD COLUMN IF NOT EXISTS total_check_note TEXT;
ALTER TABLE job_cost_scans ADD COLUMN IF NOT EXISTS total_checked_at TIMESTAMPTZ;
ALTER TABLE job_cost_scans ADD COLUMN IF NOT EXISTS auto_sent_at TIMESTAMPTZ;
ALTER TABLE job_cost_scans ADD COLUMN IF NOT EXISTS auto_send_tried_at TIMESTAMPTZ;
ALTER TABLE job_cost_scans ADD COLUMN IF NOT EXISTS auto_send_error TEXT;

INSERT INTO settings (key, value)
VALUES ('supplier_bill_auto_send', jsonb_build_object('enabled', true, 'since', to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')))
ON CONFLICT (key) DO NOTHING;
