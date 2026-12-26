// Reading line items off an invoice, whether it arrived as a photo of a receipt
// or as a supplier PDF. The two differ only in the content block the API wants,
// so the prompt and the cleanup live here once and both callers share them.
const Anthropic = require('@anthropic-ai/sdk');

const MODEL = 'claude-sonnet-4-6';
const IMAGE_MIMES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];

const PROMPT = `Extract all line items from this invoice or receipt.

STEP 1 — Determine GST treatment. Do the ARITHMETIC first; the wording on the
document decides only when the arithmetic cannot.
- Add up the line item prices. If that sum ALREADY EQUALS the grand total,
  the GST is inside those prices: they are GST-INCLUSIVE. Divide by 1.15.
- If that sum PLUS a GST amount equals the grand total, the prices are
  GST-EXCLUSIVE. Use them as-is.
- A line reading "GST content", "GST included", "includes GST", "GST incl",
  "Total includes GST" or similar is NOT a GST-exclusive breakdown. It is
  telling you how much GST is already inside the total, so the prices are
  GST-INCLUSIVE. Divide by 1.15. This is how supermarket and retail till
  receipts are printed, and getting it wrong makes every line 15% too high.
- A separate "GST" or "GST (15%)" line ADDED to a subtotal to reach the total
  means the prices are GST-EXCLUSIVE. Use them as-is.
- A till receipt from a shop (supermarket, hardware, petrol station, cafe) is
  GST-INCLUSIVE unless it plainly shows a subtotal with GST added to it.
- If only a grand total is shown with no breakdown, assume GST-INCLUSIVE and divide by 1.15.
Set "gst_treatment" to "exclusive" or "inclusive" to record which case the
document was — not what you did to the numbers. Either way the unit_price you
return is ex-GST.

STEP 2 — Extract each line item with these fields:
- "description": string (item name/description)
- "sku": string — the supplier's own code for the item, if the line shows one.
  Trade invoices usually print it beside or above the description, in a column
  headed Item, Code, SKU, Product, Part No or similar. Copy it exactly,
  including letters and punctuation. Use null when the line has no code — do
  not invent one, and do not use a line number, an order number or a quantity.
- "quantity": number (default 1 if not specified)
- "unit_price": number — always the GST-EXCLUSIVE (ex-GST) price after applying Step 1
- "line_total": number — the amount printed at the END of that line (its TOTAL
  or AMOUNT column), EXACTLY as shown including any minus sign or brackets, or
  null if the line shows no total. Do not work it out yourself and do not tidy
  the sign: a line reading "-1  42.05  -48.36" has a line_total of -48.36.

STEP 3 — Also read off the supplier name, the invoice or receipt number, and
the date printed on the document as "invoice_date" in YYYY-MM-DD form. Use null
for any you cannot find.

Also read when payment is due as "due_date", YYYY-MM-DD: the due date printed
on the document ("Due date", "Payment due", "Due by"), or, where it gives terms
in days from the invoice date instead ("Due in 7 days", "Net 14"), that date
worked out. Use null if it shows neither, or only general terms such as "20th
of the month following", and always null on a till receipt.

The supplier is who SENT this document, not who it was sent to. Their name is
often only in the logo at the top rather than written out, so read the logo. If
the logo is the only place it appears, use it.

Their GST number matters as much as their name, and more often than not it is
the only part of "who sent this" printed as plain text — a logo cannot be read
back later, a GST number can. Look for it everywhere before giving up: the
header, the footer, the small print beside the address, and the line near the
total on a till receipt. It is labelled "GST No", "GST Number", "GST Reg",
"GST Registration", "IRD", "IRD No" or sometimes nothing at all, and in New
Zealand it is 8 or 9 digits, usually written 00-000-000 or 000-000-000. Return
it as "supplier_gst_number" exactly as printed, dashes and all, or null if it
genuinely is not on the document. Do not return the customer's GST number, an
account number, an invoice number, a phone number or a store number — if the
document shows numbers for both parties, the supplier's is the one beside the
name and address of whoever SENT it.

STEP 4 — Decide what kind of document this is and set "document_type":
- "credit_note" if the document calls itself a CREDIT NOTE, CREDIT, REFUND,
  RETURN or ADJUSTMENT NOTE anywhere — most often as a heading at the top —
  or if its grand total is negative.
- "invoice" otherwise.
A credit note gives money back, so EVERY line on it is money off the job.

STEP 5 — Read the document's grand total into "document_total", as a number,
keeping its sign. On a credit note this is negative (e.g. -48.36). Use the
GST-exclusive total where the document shows one, otherwise the inclusive one.
Use null if you genuinely cannot find a total.
Also read the total INCLUDING GST (the amount the document asks to be paid,
before any payments already made) into "total_incl_gst", keeping its sign, or
null if it is not printed.

Credits, returns, refunds and discounts are real line items — keep them, and
keep the minus sign. A line showing -50.00, (50.00), a quantity of -1, "CREDIT
50.00" or "RETURN 50.00" must come back as a negative unit_price of -50.00 so
it comes off the job's costs. Never turn a credit into a positive number.

Ignore totals, subtotals, GST lines, freight/delivery charges, and payment terms.
If you cannot find any line items, return an empty "items" array.

Return ONLY a JSON object, no markdown fences, no explanation:
{"supplier":"Bunnings","supplier_gst_number":"24-882-403","invoice_number":"INV-1234","gst_treatment":"exclusive","invoice_date":"2026-09-29","due_date":null,"document_type":"invoice","document_total":37.00,"total_incl_gst":42.55,"items":[{"description":"Filter replacement","sku":"0123456","quantity":2,"unit_price":18.50,"line_total":37.00}]}`;

// The suppliers already on file. Giving them to the scan stops one business
// arriving under four spellings, and gives it something to match a logo
// against. Left out entirely when there are none, rather than sending an
// empty list for the model to puzzle over.
function knownSupplierNote(names) {
  if (!Array.isArray(names) || !names.length) return '';
  return `\n\nThese suppliers are already on file:\n${names.map(n => `- ${n}`).join('\n')}\n`
    + 'If this document is from one of them, return that name EXACTLY as written '
    + 'above, whatever spelling or branch name the document itself uses. If it is '
    + 'from someone else, return the name as printed.';
}

// A PDF goes in a document block and an image in an image block. Anything we
// don't recognise is treated as a JPEG, which is what the old scan route did.
function sourceBlock(mimeType, data) {
  if (mimeType === 'application/pdf') {
    return { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data } };
  }
  const media_type = IMAGE_MIMES.includes(mimeType) ? mimeType : 'image/jpeg';
  return { type: 'image', source: { type: 'base64', media_type, data } };
}

async function extractLineItems({ base64, mimeType, knownSuppliers = [] }) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw Object.assign(new Error('ANTHROPIC_API_KEY is not configured on this server'), { status: 503 });

  const data = String(base64).replace(/^data:[^;]+;base64,/, '');
  const client = new Anthropic({ apiKey });

  const message = await client.messages.create({
    model: MODEL,
    max_tokens: 2048,
    messages: [{
      role: 'user',
      content: [sourceBlock(mimeType, data), { type: 'text', text: PROMPT + knownSupplierNote(knownSuppliers) }],
    }],
  });

  const raw = (message.content.find(b => b.type === 'text')?.text || '').trim();
  const objMatch = raw.match(/\{[\s\S]*\}/);
  let parsed = {};
  try { parsed = objMatch ? JSON.parse(objMatch[0]) : {}; } catch { parsed = {}; }

  const rawItems = Array.isArray(parsed.items) ? parsed.items : [];
  let items = rawItems
    .filter(i => i.description && typeof i.unit_price === 'number')
    .map(i => {
      // A credit can arrive either way round — a negative price, or a negative
      // quantity against a positive price — so what matters is the sign of the
      // line total. That sign is carried on unit_price and the quantity kept
      // positive, which is the shape the costs table and its totals expect.
      // (Both negative multiplies out positive, and is left that way.)
      const qtyRaw = parseFloat(i.quantity);
      const priceRaw = parseFloat(i.unit_price);
      const qty = Number.isFinite(qtyRaw) && qtyRaw !== 0 ? qtyRaw : 1;
      const price = Number.isFinite(priceRaw) ? priceRaw : 0;
      // The minus can sit anywhere on the line: on the quantity, on the price,
      // or — as on a Bunnings credit note — only on the amount printed at the
      // end of the row. Any one of them is enough to make the line a credit.
      const totalRaw = parseFloat(i.line_total);
      const isCredit = qty * price < 0 || (Number.isFinite(totalRaw) && totalRaw < 0);
      // A code is only worth keeping if it looks like one. Models read a
      // quantity or a line number into this field often enough that a bare
      // number of one or two digits is more likely to be noise than a code,
      // and a wrong code is worse than none — it merges two products.
      const rawSku = i.sku == null ? '' : String(i.sku).trim();
      // What a model writes when the line had no code. Stored it would show
      // on screen as though it were one.
      const placeholder = /^(n\/a|na|none|null|nil|-+)$/i.test(rawSku);
      const looksLikeCode = !placeholder && /^[A-Za-z0-9][A-Za-z0-9._/-]{2,}$/.test(rawSku);
      // A bare one or two digit number is a line number or a quantity far
      // more often than it is a product code.
      const tooShortToBeACode = /^[0-9]{1,2}$/.test(rawSku);
      const sku = looksLikeCode && !tooShortToBeACode ? rawSku.slice(0, 64) : null;
      return {
        description: String(i.description).slice(0, 255),
        sku,
        quantity: Math.max(0.01, Math.abs(qty)),
        unit_price: isCredit ? -Math.abs(price) : Math.abs(price),
      };
    });

  // ── Make the sign depend on more than one minus character ────────────────
  //
  // A credit note was coming through as a positive cost. The sign was on a
  // quantity of -1 in a table cell — easy to miss, and once missed the money
  // was added to the job instead of taken off it.
  //
  // So it is cross-checked against two things that are hard to miss: the word
  // CREDIT NOTE printed across the top, and the grand total. Either one saying
  // "this is money back" is enough.
  const totalRaw = parseFloat(parsed.document_total);
  const documentTotal = Number.isFinite(totalRaw) ? totalRaw : null;
  const saysCredit = parsed.document_type === 'credit_note';
  const totalIsNegative = documentTotal != null && documentTotal < 0;
  const isCreditNote = saysCredit || totalIsNegative;

  const lineSum = items.reduce((s, i) => s + i.quantity * i.unit_price, 0);
  let signCorrected = false;

  if (isCreditNote) {
    // Every line on a credit note comes off the job, whatever the model made
    // of the individual minus signs.
    if (items.some(i => i.unit_price > 0)) signCorrected = true;
    items = items.map(i => ({ ...i, unit_price: -Math.abs(i.unit_price) }));
  } else if (documentTotal != null && documentTotal > 0 && lineSum < 0 && items.length) {
    // The other way round, and rarer: a positive invoice whose lines came back
    // negative. Trust the printed total.
    signCorrected = true;
    items = items.map(i => ({ ...i, unit_price: Math.abs(i.unit_price) }));
  }

  return {
    items,
    gst_treatment: parsed.gst_treatment === 'inclusive' ? 'inclusive' : 'exclusive',
    supplier: parsed.supplier ? String(parsed.supplier).slice(0, 255) : null,
    supplier_gst_number: parsed.supplier_gst_number ? String(parsed.supplier_gst_number).slice(0, 50) : null,
    invoice_number: parsed.invoice_number ? String(parsed.invoice_number).slice(0, 100) : null,
    // Only a real date gets through — anything else would be stored as null by
    // Postgres anyway, and a half-parsed date is worse than none.
    invoice_date: /^\d{4}-\d{2}-\d{2}$/.test(String(parsed.invoice_date || '')) ? parsed.invoice_date : null,
    due_date: /^\d{4}-\d{2}-\d{2}$/.test(String(parsed.due_date || '')) ? parsed.due_date : null,
    document_type: isCreditNote ? 'credit_note' : 'invoice',
    document_total: documentTotal,
    total_incl_gst: Number.isFinite(parseFloat(parsed.total_incl_gst)) ? parseFloat(parsed.total_incl_gst) : null,
    // So the screen can say "read as a credit note — every line comes off the
    // job" rather than leaving someone to notice the minus signs themselves.
    is_credit_note: isCreditNote,
    sign_corrected: signCorrected,
    raw_count: rawItems.length,
  };
}

module.exports = { extractLineItems, IMAGE_MIMES };
