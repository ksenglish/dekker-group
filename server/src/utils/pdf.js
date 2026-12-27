const PDFDocument = require('pdfkit');
const { PDFDocument: PdfLib } = require('pdf-lib');
const { toPdfImages } = require('./pdfImage');
const { linkFromTag } = require('./sanitizeHtml');

const LIGHT_GREY = '#f1f5f9';
const MID_GREY = '#94a3b8';
const TEXT = '#0f172a';

const DEFAULT_THEME = {
  companyName: 'DEKKER GROUP',
  contactDetails: 'dekkergroup.co.nz\nkyle@dekkergroup.co.nz\nNew Zealand',
  gstNumber: '',
  brandColour: '#1e40af',
  footerLine1: 'Thank you for your business.',
  footerLine2: 'Dekker Group · New Zealand · GST registered',
  logoBase64: '',
  logoSize: 'medium',
  logoPosition: 'left',
  contactPosition: 'right',
};

function formatNZD(cents) {
  return '$' + (cents / 100).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function formatDate(d) {
  if (!d) return '';
  return new Date(d).toLocaleDateString('en-NZ', { day: 'numeric', month: 'long', year: 'numeric' });
}

// pdfkit's standard fonts (Helvetica etc.) use WinAnsiEncoding, which has no
// glyphs for macron vowels common in NZ place names (e.g. "Ngongotahā") —
// left as-is they corrupt not just that character but everything after it on
// the same line. Fold to plain ASCII rather than risk garbled text.
const COMBINING_MARKS_RE = new RegExp('[\\u0300-\\u036f]', 'g');
function stripDiacritics(value) {
  if (value == null) return value;
  return String(value).normalize('NFD').replace(COMBINING_MARKS_RE, '');
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", apos: "'", nbsp: ' ' };
function decodeEntities(str) {
  return str.replace(/&(#39|amp|lt|gt|quot|apos|nbsp);/g, (m, e) => ENTITIES[e] || m);
}

const LINK = '#1d4ed8';

// An <a> tag's destination, as pdfkit wants it: decoded, and only if it is a
// scheme worth putting in a PDF a customer opens. The judgement is the
// sanitizer's, so that a link the app will not render is not one it prints.
const linkHref = tag => linkFromTag(tag) || null;

// Bespoke parser for the quote description field — NOT a general HTML
// parser. It only needs to understand the small, known tag vocabulary the
// RichTextEditor emits (div/p/br, ul/ol/li, b/strong/i/em/u, a, and span with
// a handful of style props), already narrowed by sanitizeHtml.js server-side.
// Produces paragraphs of styled text runs for renderDescriptionHtml to lay
// out with pdfkit.
function parseDescriptionHtml(html) {
  if (!html) return [];
  const tokens = html.match(/<[^>]+>|[^<]+/g) || [];
  const paragraphs = [];
  let curParagraph = null;
  const styleStack = [{ bold: false, italic: false, underline: false, color: null, fontSize: null, link: null }];
  const listStack = []; // { type: 'ul' | 'ol', n: number }
  const currentStyle = () => styleStack[styleStack.length - 1];

  function bulletFor() {
    if (!listStack.length) return null;
    const list = listStack[listStack.length - 1];
    if (list.type !== 'ol') return '•';
    list.n += 1;
    return `${list.n}.`;
  }
  function startParagraph(align) {
    curParagraph = { align: align || 'left', bullet: bulletFor(), runs: [] };
    paragraphs.push(curParagraph);
  }
  function pushText(text) {
    const decoded = decodeEntities(text).replace(/\s+/g, ' ');
    if (!decoded.trim() && !decoded) return;
    if (!curParagraph) startParagraph();
    curParagraph.runs.push({ text: decoded, ...currentStyle() });
  }
  function parseStyleAttr(tag) {
    const st = {};
    const m = tag.match(/style\s*=\s*"([^"]*)"/i);
    if (!m) return st;
    m[1].split(';').forEach(rule => {
      const idx = rule.indexOf(':');
      if (idx < 0) return;
      const k = rule.slice(0, idx).trim().toLowerCase();
      const v = rule.slice(idx + 1).trim().toLowerCase();
      if (!k || !v) return;
      if (k === 'font-weight' && (v === 'bold' || /^[7-9]00$/.test(v))) st.bold = true;
      if (k === 'font-style' && v === 'italic') st.italic = true;
      if (k === 'text-decoration' && v.includes('underline')) st.underline = true;
      if (k === 'color') st.color = v;
      if (k === 'font-size') { const n = parseFloat(v); if (!Number.isNaN(n)) st.fontSize = n; }
      if (k === 'text-align' && ['left', 'center', 'right'].includes(v)) st.align = v;
    });
    return st;
  }

  for (const tok of tokens) {
    if (tok[0] !== '<') { pushText(tok); continue; }
    const closing = tok[1] === '/';
    const tagMatch = tok.match(/^<\/?([a-zA-Z0-9]+)/);
    const tag = tagMatch ? tagMatch[1].toLowerCase() : '';
    if (!closing) {
      if (tag === 'br') { curParagraph = null; continue; }
      if (tag === 'div' || tag === 'p') { const st = parseStyleAttr(tok); startParagraph(st.align); continue; }
      if (tag === 'ul' || tag === 'ol') { listStack.push({ type: tag, n: 0 }); continue; }
      if (tag === 'li') { startParagraph(); continue; }
      const st = { ...currentStyle() };
      if (tag === 'b' || tag === 'strong') st.bold = true;
      if (tag === 'i' || tag === 'em') st.italic = true;
      if (tag === 'u') st.underline = true;
      if (tag === 'span') Object.assign(st, parseStyleAttr(tok));
      // A link is a run that carries a destination. pdfkit makes the text
      // clickable from it; blue and underlined is so it reads as a link on the
      // printed page too, where clicking is not an option.
      if (tag === 'a') {
        const href = linkHref(tok);
        if (href) { st.link = href; st.underline = true; if (!st.color) st.color = LINK; }
      }
      styleStack.push(st);
    } else {
      if (['b', 'strong', 'i', 'em', 'u', 'span', 'a'].includes(tag) && styleStack.length > 1) styleStack.pop();
      if (tag === 'ul' || tag === 'ol') listStack.pop();
    }
  }
  return paragraphs;
}

// Lays out parsed paragraphs with pdfkit, using its `continued` text-run
// feature for inline mixed formatting (bold/italic/underline/colour/size)
// within a wrapped paragraph. Centre/right alignment is approximated by
// measuring the whole line and shifting the start x — fine for the short,
// heading-like lines quote descriptions actually use that way; longer
// wrapped lines fall back to left alignment rather than risk broken layout.
// Whether a value came out of the rich text editor or is plain text typed
// before it existed. Both have to keep working: themes saved years ago are
// still plain, and re-saving one through the editor turns it into HTML.
function isHtml(value) {
  return typeof value === 'string' && /<(p|div|br|ul|ol|li|b|strong|i|em|u|span|a)\b[^>]*>/i.test(value);
}

// The laying-out half, taking paragraphs that have already been parsed.
//
// Split out for the Work Programme, which prints one block of a scope at a
// time — the subcontractor's own part in bold and black, everybody else's in
// grey — and so cannot hand the whole description over in one call.
//
// options.forceBold and options.forceColour override what the markup asked
// for, which is the only way a block already written in bold can be told
// apart from the block that is actually this person's.
function renderParagraphs(doc, paragraphs, x, y, width, ensureSpace, options = {}) {
  const BASE_SIZE = options.baseSize || 9;
  const TEXT_COLOUR = options.colour || TEXT;
  const fontFor = (bold, italic) => {
    if (options.forceBold) bold = true;
    if (bold && italic) return 'Helvetica-BoldOblique';
    if (bold) return 'Helvetica-Bold';
    if (italic) return 'Helvetica-Oblique';
    return 'Helvetica';
  };
  const colourFor = run => (options.forceColour || run.color || TEXT_COLOUR);

  for (const para of paragraphs) {
    if (!para.runs.length && !para.bullet) { y = ensureSpace(y, BASE_SIZE + 4) + BASE_SIZE + 4; continue; }
    const indent = para.bullet ? 14 : 0;
    const runs = para.runs.length ? para.runs : [{ text: '', bold: false, italic: false, underline: false, color: null, fontSize: null, link: null }];
    const plainText = (para.bullet ? para.bullet + ' ' : '') + runs.map(r => r.text).join('');
    const maxSize = Math.max(BASE_SIZE, ...runs.map(r => (r.fontSize ? r.fontSize * 0.75 : BASE_SIZE)));
    doc.fontSize(maxSize).font('Helvetica');
    const estHeight = doc.heightOfString(plainText, { width: width - indent }) + 4;
    y = ensureSpace(y, estHeight);

    // Measure total width to see if this line fits on one row (needed to
    // approximate centre/right alignment).
    let totalW = 0;
    if (para.bullet) { doc.fontSize(BASE_SIZE).font('Helvetica'); totalW += doc.widthOfString(para.bullet + ' '); }
    runs.forEach(run => {
      doc.fontSize(run.fontSize ? run.fontSize * 0.75 : BASE_SIZE).font(fontFor(run.bold, run.italic));
      totalW += doc.widthOfString(run.text);
    });
    let startX = x + indent;
    const fits = totalW < width - indent;
    if (fits && para.align === 'center') startX = x + indent + (width - indent - totalW) / 2;
    else if (fits && para.align === 'right') startX = x + width - totalW;

    if (para.bullet) {
      doc.fontSize(BASE_SIZE).font(fontFor(false, false)).fillColor(TEXT_COLOUR)
        .text(para.bullet + ' ', startX, y, { continued: true, width: width - indent, lineBreak: !fits });
    }
    runs.forEach((run, i) => {
      const size = run.fontSize ? run.fontSize * 0.75 : BASE_SIZE;
      const isFirst = i === 0 && !para.bullet;
      const opts = {
        continued: i < runs.length - 1,
        underline: !!run.underline,
        link: run.link || null,
        width: width - indent,
        lineBreak: !fits,
      };
      doc.fontSize(size).font(fontFor(run.bold, run.italic)).fillColor(colourFor(run));
      if (isFirst) doc.text(run.text, startX, y, opts);
      else doc.text(run.text, opts);
    });
    y = doc.y + 4;
  }
  return y;
}

function renderDescriptionHtml(doc, html, x, y, width, ensureSpace, options = {}) {
  return renderParagraphs(doc, parseDescriptionHtml(html), x, y, width, ensureSpace, options);
}

const LOGO_SIZES = { small: 36, medium: 58, large: 78 };

// Plain text as the rich-text paragraphs the quote layout prints.
function plainToHtml(text) {
  const esc = v => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return String(text).split(/\r?\n/).map(l => `<p>${esc(l)}</p>`).join('');
}

const STATUS_COLOURS = {
  draft: '#6b7280', approved: '#7c3aed', sent: '#0891b2', accepted: '#16a34a', declined: '#dc2626',
  cancelled: '#6b7280', paid: '#16a34a', overdue: '#dc2626',
};

// appendixPdfs are whole documents (a spec sheet, a council form) merged in
// after the quote; appendixImages are drawn onto their own Proposal page.
// They're separate because pdfkit's doc.image() only understands JPEG and PNG.
//
// photoPages are site photographs — [{ buffer, caption }] — laid two to a row
// on pages of their own after the document body. Used by the service report to
// carry the crew's post-install photos to the customer.
async function buildPDF({ type, title, number, customer, jobNumber, jobAddress, items, subtotal, gst, total, status, dueDate, expiresAt, notes, terms, paymentTerms, issuedAt, theme = {}, appendixImages = [], appendixPdfs = [], photoPages = [], photoPagesTitle = 'Photos', partyLabel = 'BILL TO', amountPaid = 0 }) {
  const t = { ...DEFAULT_THEME, ...theme };
  t.companyName = stripDiacritics(t.companyName);
  t.contactDetails = stripDiacritics(t.contactDetails);
  t.gstNumber = stripDiacritics(t.gstNumber);
  const BRAND = t.brandColour || '#1e40af';
  const logoH = LOGO_SIZES[t.logoSize] || 58;
  const logoOnLeft  = (t.logoPosition  || 'left')  === 'left';
  const contactOnLeft = (t.contactPosition || 'right') === 'left';
  // An Estimate is a quote by another name — same three-column layout, same
  // terms page, no internal status badge. Only the heading differs, and that
  // comes straight from `type`.
  const isQuote = type === 'Quote' || type === 'Estimate';
  // A customer's invoice is laid out the way a quote is, so the two look like
  // they came from the same business: same detail columns, same table, same
  // totals, payment terms, and Terms & Conditions on their own last page.
  // The other documents that share this builder (the service report, a
  // buyer created invoice) keep the older single-column layout below.
  const isInvoice = type === 'Invoice';
  const quoteLayout = isQuote || isInvoice;
  // Invoice notes are typed in a plain box; the quote layout prints rich
  // text, so plain lines are turned into paragraphs of it first.
  if (isInvoice && notes && !isHtml(notes)) notes = plainToHtml(notes);

  // Sanitize every free-text field once, up front, rather than at each call
  // site — covers customer/job data (often sourced from geocoded addresses)
  // and quote notes/terms/line-item descriptions.
  notes = stripDiacritics(notes);
  terms = stripDiacritics(terms);
  paymentTerms = stripDiacritics(paymentTerms);
  jobNumber = stripDiacritics(jobNumber);
  jobAddress = stripDiacritics(jobAddress);
  customer = {
    ...customer,
    name: stripDiacritics(customer?.name),
    company: stripDiacritics(customer?.company),
    email: stripDiacritics(customer?.email),
    phone: stripDiacritics(customer?.phone),
    address: stripDiacritics(customer?.address),
    gstNumber: stripDiacritics(customer?.gstNumber),
  };
  items = (items || []).map(i => ({ ...i, description: stripDiacritics(i.description) }));

  // Every picture turned into something pdfkit can draw, before any drawing
  // starts. doc.image() is synchronous and understands only JPEG and PNG, so
  // a WebP has to be converted here or not at all — and since the draw calls
  // below swallow their own errors, an unconvertible image would silently
  // leave a blank space on a quote that goes to a customer.
  const readyImages = await toPdfImages(items.map(i => i.media_base64));
  items = items.map((i, n) => ({ ...i, pdfImage: readyImages[n] }));
  const readyAppendix = await toPdfImages(appendixImages);
  // Same conversion as the drawings: doc.image() understands JPEG and PNG and
  // nothing else, and a phone may well have produced something else.
  const readyPhotos = (await toPdfImages((photoPages || []).map(x => x.buffer)))
    .map((buffer, i) => ({ buffer, caption: (photoPages[i] || {}).caption || '' }))
    .filter(x => x.buffer);

  // Whether to make room for a thumbnail column — asked of the converted
  // image, not the stored one, so a row whose picture could not be used does
  // not reserve a column that stays empty.
  const hasImages = items.some(i => i.pdfImage);
  const IMG_COL = 36; // thumbnail width
  const IMG_PAD = hasImages ? IMG_COL + 8 : 0;

  const mainBuf = await new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 50, size: 'A4' });
    const chunks = [];
    doc.on('data', c => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const MARGIN = 50;
    const W = doc.page.width - 100;
    const PAGE_H = doc.page.height;

    // Guarantees `needed` points of room below `y`, adding a fresh page if not —
    // used throughout the quote layout instead of pdfkit's own implicit
    // auto-pagination, which was the source of the stray blank pages before
    // (a fixed-to-page-bottom footer drawn after content had already silently
    // overflowed onto a next page it didn't know about).
    function ensureSpace(y, needed) {
      if (y + needed > PAGE_H - MARGIN) {
        doc.addPage();
        return MARGIN;
      }
      return y;
    }

    // ── Header bar ──────────────────────────────────────────────
    const headerSubColour = t.transparentHeader ? MID_GREY : 'rgba(255,255,255,0.85)';

    if (!t.transparentHeader) {
      doc.rect(50, 50, W, 70).fill(BRAND);
    } else {
      doc.rect(50, 50, W, 70).fill('#ffffff');
      doc.moveTo(50, 120).lineTo(50 + W, 120).strokeColor('#e2e8f0').lineWidth(1).stroke();
    }

    // Logo / company name block
    const logoFit  = [Math.round(logoH * 2.8), logoH]; // max width proportional to height
    const logoTopY = 50 + Math.round((70 - logoH) / 2);
    const logoX    = logoOnLeft ? 60 : 50 + W - logoFit[0] - 10;
    const textX    = logoOnLeft ? 66 : 50 + W - 220;
    // Leave room for the contact block when they're on opposite sides — a
    // long trading name (e.g. "Dekker Group Limited T/A Dekker Air") would
    // otherwise run straight under it.
    const nameMaxWidth = logoOnLeft !== contactOnLeft ? W * 0.55 : W - 20;

    function drawCompanyName() {
      let size = 22;
      doc.font('Helvetica-Bold');
      while (size > 11 && doc.fontSize(size).widthOfString(t.companyName) > nameMaxWidth) size -= 1;
      doc.fillColor(t.transparentHeader ? BRAND : 'white').fontSize(size).font('Helvetica-Bold')
        .text(t.companyName, textX, 78, { width: nameMaxWidth, lineBreak: false, ellipsis: true });
    }

    if (t.logoBase64) {
      try {
        const buf = Buffer.from(t.logoBase64.replace(/^data:image\/\w+;base64,/, ''), 'base64');
        doc.image(buf, logoX, logoTopY, { height: logoH, fit: logoFit });
      } catch {
        drawCompanyName();
      }
    } else {
      drawCompanyName();
    }

    // Contact details block — one free-text field, printed as-is line by
    // line, so the trading entity can order/format it however they want.
    const contactLines = (t.contactDetails || '').split('\n').map(l => l.trim()).filter(Boolean);
    doc.fillColor(headerSubColour).fontSize(8).font('Helvetica');
    if (contactOnLeft) {
      contactLines.forEach((line, i) => doc.text(line, 60, 63 + i * 13, { width: W / 2 }));
    } else {
      contactLines.forEach((line, i) => {
        doc.text(line, 50, 63 + i * 13, { width: W - 16, align: 'right' });
      });
    }

    doc.fillColor(TEXT);

    // ── Document type + number ───────────────────────────────────
    const docY = 140;
    doc.fontSize(26).font('Helvetica-Bold').fillColor(BRAND).text((title || type).toUpperCase(), 50, docY);

    const numText = `#${number}`;
    doc.fontSize(11).font('Helvetica-Bold').fillColor(TEXT).text(numText, 50, docY + 34);

    // Status badge — internal-status noise a customer doesn't need to see
    // on a quote or an invoice ("draft", "sent"). The one status worth
    // printing on an invoice is that it has been paid.
    if (isInvoice && status === 'paid') {
      const badgeX = 50 + doc.widthOfString(numText) + 10;
      doc.roundedRect(badgeX, docY + 30, 50, 18, 4).fill('#16a34a');
      doc.fontSize(9).font('Helvetica-Bold').fillColor('white')
        .text('PAID', badgeX + 4, docY + 34, { width: 42, align: 'center' });
    } else if (!quoteLayout) {
      const statusColour = STATUS_COLOURS[status] || '#6b7280';
      const badgeX = 50 + doc.widthOfString(numText) + 10;
      doc.roundedRect(badgeX, docY + 30, 62, 18, 4).fill(statusColour);
      doc.fontSize(9).font('Helvetica-Bold').fillColor('white')
        .text(status.toUpperCase(), badgeX + 4, docY + 34, { width: 54, align: 'center' });
    }

    if (quoteLayout) {
      // ══════════════════════════════════════════════════════════
      // Quote (and customer invoice) layout — Tradify-style 3-column detail block, notes
      // above the line items, drawing + terms near the end.
      // ══════════════════════════════════════════════════════════

      // ── Bill To / Job Details / Quote Details (3 columns) ────────
      const colGap = 20;
      const colW = (W - colGap * 2) / 3;
      const col1X = 50, col2X = 50 + colW + colGap, col3X = 50 + (colW + colGap) * 2;
      let y = docY + 70;

      // Column 1: customer
      let c1y = y;
      doc.fillColor(TEXT).fontSize(11).font('Helvetica-Bold').text(customer.name || '', col1X, c1y, { width: colW });
      c1y += doc.heightOfString(customer.name || '', { width: colW }) + 4;
      doc.fontSize(9).font('Helvetica').fillColor(TEXT);
      [customer.company, customer.address, customer.email, customer.phone].filter(Boolean).forEach(line => {
        doc.text(line, col1X, c1y, { width: colW });
        c1y += doc.heightOfString(line, { width: colW }) + 2;
      });

      // Column 2: job
      let c2y = y;
      [['Job Number', jobNumber], ['Job Address', jobAddress]].forEach(([label, value]) => {
        if (!value) return;
        doc.fontSize(8).font('Helvetica-Bold').fillColor(TEXT).text(label, col2X, c2y, { width: colW });
        c2y += 12;
        doc.fontSize(9).font('Helvetica').fillColor(TEXT).text(value, col2X, c2y, { width: colW });
        c2y += doc.heightOfString(value, { width: colW }) + 8;
      });

      // Column 3: quote dates + GST number
      let c3y = y;
      doc.fontSize(8).font('Helvetica-Bold').fillColor(TEXT).text('Issue Date', col3X, c3y, { width: colW });
      c3y += 12;
      doc.fontSize(9).font('Helvetica-Bold').fillColor(TEXT).text(formatDate(issuedAt || new Date()), col3X, c3y, { width: colW });
      c3y += 16;
      if (isInvoice && dueDate) {
        doc.fontSize(8).font('Helvetica-Bold').fillColor(TEXT).text('Due Date', col3X, c3y, { width: colW });
        c3y += 12;
        doc.fontSize(9).font('Helvetica-Bold').fillColor(BRAND).text(formatDate(dueDate), col3X, c3y, { width: colW });
        c3y += 16;
      }
      if (!isInvoice && expiresAt) {
        doc.fontSize(8).font('Helvetica-Bold').fillColor(TEXT).text('Expiry Date', col3X, c3y, { width: colW });
        c3y += 12;
        doc.fontSize(9).font('Helvetica-Bold').fillColor(TEXT).text(formatDate(expiresAt), col3X, c3y, { width: colW });
        c3y += 16;
      }
      if (t.gstNumber) {
        doc.fontSize(8).font('Helvetica-Bold').fillColor(TEXT).text('GST Number', col3X, c3y, { width: colW });
        c3y += 12;
        doc.fontSize(9).font('Helvetica').fillColor(TEXT).text(t.gstNumber, col3X, c3y, { width: colW });
      }

      y = Math.max(c1y, c2y, c3y) + 16;

      // ── Description — above the line items ──────────────────────────
      if (notes) {
        y = renderDescriptionHtml(doc, notes, 50, y, W, ensureSpace);
        y += 10;
      }

      // ── Line items table ─────────────────────────────────────────
      y = ensureSpace(y, 22);
      const colDesc  = 50 + IMG_PAD;
      const colQty   = 340;
      const colUnit  = 390;
      const colTotal = 460;
      const descWidth = colQty - colDesc - 10;
      const ROW_H = hasImages ? 42 : 20;

      doc.rect(50, y, W, 22).fill(BRAND);
      doc.fillColor('white').fontSize(9).font('Helvetica-Bold');
      doc.text('DESCRIPTION', colDesc, y + 7);
      doc.text('QTY',         colQty,  y + 7, { width: 45, align: 'right' });
      doc.text('UNIT PRICE',  colUnit, y + 7, { width: 65, align: 'right' });
      doc.text('TOTAL',       colTotal, y + 7, { width: 65, align: 'right' });
      y += 22;

      doc.fillColor(TEXT).font('Helvetica');
      (items || []).forEach((item, i) => {
        y = ensureSpace(y, ROW_H);
        const lineTotal = item.unit_price * item.quantity;
        if (i % 2 === 1) doc.rect(50, y, W, ROW_H).fill(LIGHT_GREY);

        if (hasImages && item.pdfImage) {
          try {
            doc.image(item.pdfImage, 52, y + 3, { width: IMG_COL, height: IMG_COL, fit: [IMG_COL, IMG_COL] });
          } catch { /* skip bad image */ }
        }

        const textY = hasImages ? y + 8 : y + 6;
        doc.fillColor(TEXT).fontSize(9)
          .text(item.description || '', colDesc, textY, { width: descWidth })
          .text(String(item.quantity), colQty,   textY, { width: 45, align: 'right' })
          .text(formatNZD(item.unit_price), colUnit, textY, { width: 65, align: 'right' })
          .text(formatNZD(lineTotal), colTotal,  textY, { width: 65, align: 'right' });
        y += ROW_H;
      });

      y = ensureSpace(y, 10);
      doc.moveTo(50, y + 8).lineTo(50 + W, y + 8).strokeColor(LIGHT_GREY).lineWidth(1).stroke();
      y += 20;

      // ── Totals ───────────────────────────────────────────────────
      y = ensureSpace(y, 60);
      const totX = 380;
      doc.fontSize(9).font('Helvetica-Bold').fillColor(TEXT);
      doc.text('Subtotal',   totX, y);
      doc.text('GST (15%)',  totX, y + 18);
      doc.fillColor(TEXT).font('Helvetica-Bold').fontSize(11);
      doc.text('Total (NZD)', totX, y + 40);

      doc.font('Helvetica').fontSize(9).fillColor(TEXT);
      doc.text(formatNZD(subtotal), totX, y,      { width: W - totX + 50, align: 'right' });
      doc.text(formatNZD(gst),      totX, y + 18, { width: W - totX + 50, align: 'right' });
      doc.font('Helvetica-Bold').fontSize(11).fillColor(BRAND);
      doc.text(formatNZD(total),    totX, y + 40, { width: W - totX + 50, align: 'right' });
      y += 70;

      // Part paid: what has come in, and what is still owed.
      const paid = Math.max(0, Math.round(Number(amountPaid) || 0));
      if (isInvoice && paid > 0) {
        y = ensureSpace(y - 10, 44);
        doc.font('Helvetica').fontSize(9).fillColor(TEXT);
        doc.text('Paid', totX, y);
        doc.text(`-${formatNZD(paid)}`, totX, y, { width: W - totX + 50, align: 'right' });
        doc.font('Helvetica-Bold').fontSize(11).fillColor(TEXT).text('Balance Due', totX, y + 18);
        doc.fillColor(BRAND).text(formatNZD(Math.max(0, total - paid)), totX, y + 18, { width: W - totX + 50, align: 'right' });
        y += 50;
      }

      // ── Payment Terms — same spot Terms & Conditions used to occupy,
      // before the drawing. Terms & Conditions itself now lives at the very
      // end of the document, after the brochures (see below). ───────────
      if (paymentTerms) {
        const ptH = doc.fontSize(9).font('Helvetica').heightOfString(paymentTerms, { width: W });
        y = ensureSpace(y, 14 + ptH + 10);
        doc.fontSize(8).font('Helvetica-Bold').fillColor(TEXT).text('PAYMENT TERMS', 50, y);
        doc.fontSize(9).font('Helvetica').fillColor(TEXT).text(paymentTerms, 50, y + 14, { width: W });
        y += 14 + ptH + 20;
      }

      // The theme's footer lines (often bank details or a thank-you), on an
      // invoice printed under the payment terms rather than pinned to the
      // bottom of the page, where they used to spill onto pages of their own.
      if (isInvoice) {
        const footer = [t.footerLine1, t.footerLine2].map(l => stripDiacritics(l || '').trim()).filter(Boolean);
        if (footer.length) {
          y = ensureSpace(y, footer.length * 12 + 10);
          doc.rect(50, y, W, 1).fill(LIGHT_GREY);
          doc.fontSize(8).font('Helvetica').fillColor(MID_GREY);
          footer.forEach((line, i) => doc.text(line, 50, y + 8 + i * 12, { width: W, align: 'center' }));
          y += footer.length * 12 + 16;
        }
      }

      // ── Drawing(s) — each on its own full page, titled "Proposal" ──
      // No footer follows: a full-page drawing leaves no room for one, and
      // forcing a fresh page just to print a footer line left a near-blank
      // page between the Proposal and the brochures. The quote ends here;
      // Terms & Conditions still gets its own page, appended after
      // brochures below.
      for (const buf of readyAppendix) {
        if (!buf) continue;   // nothing drawable came of it
        try {
          doc.addPage();
          doc.fontSize(18).font('Helvetica-Bold').fillColor(BRAND).text('Proposal', MARGIN, MARGIN);
          const imgTop = MARGIN + 18 + 16;
          doc.image(buf, MARGIN, imgTop, { fit: [W, PAGE_H - imgTop - MARGIN], align: 'center', valign: 'center' });
        } catch { /* skip bad drawing */ }
      }
    } else {
      // ══════════════════════════════════════════════════════════
      // Service report and buyer created invoice layout.
      // ══════════════════════════════════════════════════════════

      // ── Dates block (right) ──────────────────────────────────────
      doc.fillColor(TEXT).fontSize(9).font('Helvetica');
      const dateX = 380;
      let dateRowY = docY;
      doc.text('Issue Date:', dateX, dateRowY);
      doc.font('Helvetica-Bold').text(formatDate(issuedAt || new Date()), dateX + 70, dateRowY);
      dateRowY += 16;
      if (dueDate) {
        doc.font('Helvetica').text('Due Date:', dateX, dateRowY);
        doc.font('Helvetica-Bold').text(formatDate(dueDate), dateX + 70, dateRowY);
        dateRowY += 16;
      }

      // ── Party block (Bill To, or the supplier on a buyer created invoice) ──
      const billY = docY + 70;
      doc.fontSize(8).font('Helvetica-Bold').fillColor(MID_GREY).text(partyLabel, 50, billY);
      doc.fillColor(TEXT).fontSize(11).font('Helvetica-Bold').text(customer.name || '', 50, billY + 14);
      doc.fontSize(9).font('Helvetica');
      let cy = billY + 30;
      if (customer.company) { doc.text(customer.company, 50, cy); cy += 14; }
      // Multi-line addresses are common — advance past however many lines it takes
      if (customer.address) {
        const addrW = 240;
        doc.text(customer.address, 50, cy, { width: addrW });
        cy += doc.heightOfString(customer.address, { width: addrW }) + 2;
      }
      if (customer.email)   { doc.text(customer.email, 50, cy); cy += 14; }
      if (customer.phone)   { doc.text(customer.phone, 50, cy); cy += 14; }
      if (customer.gstNumber) { doc.text(`GST No: ${customer.gstNumber}`, 50, cy); cy += 14; }

      // ── Line items table ─────────────────────────────────────────
      // Keep the original 90pt gap for short party blocks, but push down if
      // an address/GST number made it taller, so the two never collide.
      const tableY = Math.max(billY + 90, cy + 12);
      const colDesc  = 50 + IMG_PAD;
      const colQty   = 340;
      const colUnit  = 390;
      const colTotal = 460;
      const descWidth = colQty - colDesc - 10;
      const ROW_H = hasImages ? 42 : 20;

      doc.rect(50, tableY, W, 22).fill(BRAND);
      doc.fillColor('white').fontSize(9).font('Helvetica-Bold');
      doc.text('DESCRIPTION', colDesc,  tableY + 7);
      doc.text('QTY',         colQty,   tableY + 7, { width: 45, align: 'right' });
      doc.text('UNIT PRICE',  colUnit,  tableY + 7, { width: 65, align: 'right' });
      doc.text('TOTAL',       colTotal, tableY + 7, { width: 65, align: 'right' });

      doc.fillColor(TEXT).font('Helvetica');
      let rowY = tableY + 22;

      (items || []).forEach((item, i) => {
        // A section label — "LABOUR", "MATERIALS" — rather than a priced line.
        // The service report groups its lines this way; a quote or invoice
        // passes none and is unaffected.
        if (item._heading) {
          doc.rect(50, rowY, W, ROW_H).fill('#eef2f7');
          doc.fillColor(MID_GREY).fontSize(8).font('Helvetica-Bold')
            .text(String(item.description || '').toUpperCase(), colDesc, rowY + 7, { width: descWidth });
          doc.fillColor(TEXT).font('Helvetica').fontSize(9);
          rowY += ROW_H;
          return;
        }
        const lineTotal = item.unit_price * item.quantity;
        if (i % 2 === 1) doc.rect(50, rowY, W, ROW_H).fill(LIGHT_GREY);

        // Product thumbnail
        if (hasImages && item.pdfImage) {
          try {
            doc.image(item.pdfImage, 52, rowY + 3, { width: IMG_COL, height: IMG_COL, fit: [IMG_COL, IMG_COL] });
          } catch { /* skip bad image */ }
        }

        const textY = hasImages ? rowY + 8 : rowY + 6;
        doc.fillColor(TEXT).fontSize(9)
          .text(item.description || '', colDesc, textY, { width: descWidth })
          .text(String(item.quantity), colQty,   textY, { width: 45, align: 'right' })
          .text(formatNZD(item.unit_price), colUnit, textY, { width: 65, align: 'right' })
          .text(formatNZD(lineTotal), colTotal,  textY, { width: 65, align: 'right' });
        rowY += ROW_H;
      });

      doc.moveTo(50, rowY + 8).lineTo(50 + W, rowY + 8).strokeColor(LIGHT_GREY).lineWidth(1).stroke();
      rowY += 20;

      // ── Totals ───────────────────────────────────────────────────
      const totX = 380;
      doc.fontSize(9).font('Helvetica').fillColor(MID_GREY);
      doc.text('Subtotal',   totX, rowY);
      doc.text('GST (15%)',  totX, rowY + 18);
      doc.fillColor(TEXT).font('Helvetica-Bold').fontSize(11);
      doc.text('Total (NZD)', totX, rowY + 40);

      doc.font('Helvetica').fontSize(9).fillColor(TEXT);
      doc.text(formatNZD(subtotal), totX, rowY,      { width: W - totX + 50, align: 'right' });
      doc.text(formatNZD(gst),      totX, rowY + 18, { width: W - totX + 50, align: 'right' });
      doc.font('Helvetica-Bold').fontSize(11).fillColor(BRAND);
      doc.text(formatNZD(total),    totX, rowY + 40, { width: W - totX + 50, align: 'right' });

      // ── Notes ────────────────────────────────────────────────────
      let afterTotalsY = rowY + 80;
      if (notes) {
        doc.fontSize(8).font('Helvetica-Bold').fillColor(MID_GREY).text('NOTES', 50, afterTotalsY);
        doc.fontSize(9).font('Helvetica').fillColor(TEXT).text(notes, 50, afterTotalsY + 14, { width: W });
        afterTotalsY += 14 + doc.heightOfString(notes, { width: W }) + 20;
      }

      // ── Terms & Conditions ───────────────────────────────────────
      if (terms) {
        doc.fontSize(8).font('Helvetica-Bold').fillColor(MID_GREY).text('TERMS & CONDITIONS', 50, afterTotalsY);
        if (isHtml(terms)) {
          renderDescriptionHtml(doc, terms, 50, afterTotalsY + 14, W, ensureSpace, { baseSize: 8, colour: MID_GREY });
        } else {
          doc.fontSize(8).font('Helvetica').fillColor(MID_GREY).text(terms, 50, afterTotalsY + 14, { width: W });
        }
      }

      // ── Footer ───────────────────────────────────────────────────
      // Drawn inside the bottom margin, which pdfkit takes as running off the
      // page: each line used to start a page of its own. The margin is let
      // down for the two lines and put back.
      const footY = doc.page.height - 60;
      doc.rect(50, footY, W, 1).fill(LIGHT_GREY);
      const bottomMargin = doc.page.margins.bottom;
      doc.page.margins.bottom = 0;
      doc.fontSize(8).font('Helvetica').fillColor(MID_GREY)
        .text(t.footerLine1 || '', 50, footY + 8,  { width: W, align: 'center', lineBreak: false })
        .text(t.footerLine2 || '', 50, footY + 20, { width: W, align: 'center', lineBreak: false });
      doc.page.margins.bottom = bottomMargin;
    }

    // ── Photos ───────────────────────────────────────────────────────────
    // After everything else, on their own pages, two to a row with the
    // caption the crew were asked for underneath. A photo nobody can draw is
    // skipped rather than taking the document down with it.
    if (readyPhotos.length) {
      const PM = 50;
      const PW = doc.page.width - PM * 2;
      const gap = 16;
      const cellW = (PW - gap) / 2;
      const imgH = cellW * 0.75;
      const capH = 22;
      const rowH = imgH + capH + gap;

      doc.addPage();
      doc.fontSize(18).font('Helvetica-Bold').fillColor(BRAND)
        .text(stripDiacritics(photoPagesTitle), PM, PM);
      let py = PM + 30;

      for (let i = 0; i < readyPhotos.length; i += 2) {
        if (py + rowH > doc.page.height - PM) { doc.addPage(); py = PM; }
        for (let col = 0; col < 2; col++) {
          const ph = readyPhotos[i + col];
          if (!ph) break;
          const x = PM + col * (cellW + gap);
          try {
            doc.image(ph.buffer, x, py, { fit: [cellW, imgH], align: 'center', valign: 'center' });
          } catch { continue; }
          if (ph.caption) {
            doc.fontSize(8).font('Helvetica').fillColor(MID_GREY)
              .text(stripDiacritics(ph.caption), x, py + imgH + 5,
                { width: cellW, align: 'center', height: capH, ellipsis: true });
          }
        }
        py += rowH;
      }
    }

    doc.end();
  });

  // ── Appendix (pdf-lib merge): product brochures, then — for quotes —
  // Terms & Conditions as the very last page(s) of the document. ─────
  // A bundle's line (a calculator's, a kit) can carry several: its unit's and
  // its parts' (utils/quoteLineMedia.js).
  const brochureUrls = (items || []).flatMap(i => [i.brochure_base64, ...(i.more_brochures || []).map(b => b.brochure_base64)])
    .filter(Boolean);
  const needsTermsPage = quoteLayout && !!terms;
  const attachedPdfs = (appendixPdfs || []).filter(Boolean);
  if (!brochureUrls.length && !needsTermsPage && !attachedPdfs.length) return mainBuf;

  const merged = await PdfLib.load(mainBuf);

  // PDFs attached to the quote from the job — plans, spec sheets, consents.
  // Merged whole, ahead of the product brochures, since they're specific to
  // this job while brochures are generic product literature.
  for (const buf of attachedPdfs) {
    try {
      const doc = await PdfLib.load(buf);
      const copied = await merged.copyPages(doc, doc.getPageIndices());
      copied.forEach(p => merged.addPage(p));
    } catch (err) {
      // A PDF we can't parse (encrypted, corrupt) shouldn't cost the whole quote
      console.error('Could not merge an attached PDF into the quote:', err.message);
    }
  }

  const seenBrochures = new Set();
  for (const dataUrl of brochureUrls) {
    // The whole file, not its start: two PDFs from the same maker begin with
    // the same hundred characters, and the second used to be dropped as a copy.
    const key = require('crypto').createHash('md5').update(dataUrl).digest('hex');
    if (seenBrochures.has(key)) continue;
    seenBrochures.add(key);
    try {
      if (dataUrl.startsWith('data:application/pdf')) {
        const raw = dataUrl.replace(/^data:application\/pdf;base64,/, '');
        const brochureDoc = await PdfLib.load(Buffer.from(raw, 'base64'));
        const pageIndices = brochureDoc.getPageIndices();
        const copied = await merged.copyPages(brochureDoc, pageIndices);
        copied.forEach(p => merged.addPage(p));
      } else {
        const raw = dataUrl.replace(/^data:image\/\w+;base64,/, '');
        const imgBuf = Buffer.from(raw, 'base64');
        const img = dataUrl.startsWith('data:image/png') ? await merged.embedPng(imgBuf) : await merged.embedJpg(imgBuf);
        // A4, turned landscape for a wide image such as a technical drawing.
        const [pw, ph] = img.width > img.height ? [842, 595] : [595, 842];
        const page = merged.addPage([pw, ph]);
        const { width, height } = img.scaleToFit(pw - 24, ph - 24);
        page.drawImage(img, { x: (pw - width) / 2, y: (ph - height) / 2, width, height });
      }
    } catch { /* skip bad brochure */ }
  }

  // Terms & Conditions, built as its own small pdfkit document (so its text
  // wraps and paginates using pdfkit's own layout engine rather than
  // reimplementing that by hand in pdf-lib), then spliced on as final pages —
  // always last, after every brochure.
  if (needsTermsPage) {
    const TERMS_MARGIN = 50;
    const termsBuf = await new Promise((resolve, reject) => {
      const termsDoc = new PDFDocument({ margin: TERMS_MARGIN, size: 'A4' });
      const termsW = termsDoc.page.width - TERMS_MARGIN * 2;
      const chunks = [];
      termsDoc.on('data', c => chunks.push(c));
      termsDoc.on('end', () => resolve(Buffer.concat(chunks)));
      termsDoc.on('error', reject);
      termsDoc.fontSize(16).font('Helvetica-Bold').fillColor(BRAND).text('Terms & Conditions', TERMS_MARGIN, TERMS_MARGIN);
      if (isHtml(terms)) {
        // Terms run long, so this needs the same explicit pagination the main
        // document uses — pdfkit's implicit auto-pagination is what produced
        // stray blank pages elsewhere.
        const bottom = termsDoc.page.height - TERMS_MARGIN;
        const ensureTermsSpace = (y, needed) => {
          if (y + needed > bottom) { termsDoc.addPage(); return TERMS_MARGIN; }
          return y;
        };
        renderDescriptionHtml(termsDoc, terms, TERMS_MARGIN, TERMS_MARGIN + 30, termsW, ensureTermsSpace);
      } else {
        termsDoc.fontSize(9).font('Helvetica').fillColor(TEXT).text(terms, TERMS_MARGIN, TERMS_MARGIN + 30, { width: termsW });
      }
      termsDoc.end();
    });
    const termsPdf = await PdfLib.load(termsBuf);
    const copiedTerms = await merged.copyPages(termsPdf, termsPdf.getPageIndices());
    copiedTerms.forEach(p => merged.addPage(p));
  }

  return Buffer.from(await merged.save());
}

// renderDescriptionHtml and its companions are shared with the Work Programme
// builder, which prints the same rich-text quote description. Exported rather
// than copied: a second parser would drift from this one, and the first
// anybody would hear of it is a subbie reading a scope that differs from the
// quote the customer signed.
module.exports = {
  buildPDF, renderDescriptionHtml, renderParagraphs, parseDescriptionHtml,
  isHtml, stripDiacritics,
};
