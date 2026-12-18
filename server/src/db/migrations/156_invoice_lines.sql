-- The lines an invoice went out with. Until an invoice is sent to the
-- customer or pushed to Xero it follows its job's line items (and its totals
-- follow them); from then on it keeps the lines it was sent with here, so a
-- later change to the job can't change an invoice the customer already has.
-- See services/invoiceDocument.js.
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS line_items_snapshot JSONB;
