import { useState, useEffect } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import axios from 'axios';
import { isHtml, safeHtml } from '../../lib/richText';

const API = '/api';

function fmt(cents) {
  return (cents / 100).toLocaleString('en-NZ', { style: 'currency', currency: 'NZD' });
}

function fmtDate(d) {
  return d ? new Date(d).toLocaleDateString('en-NZ', { day: 'numeric', month: 'long', year: 'numeric' }) : '';
}

// This page is styled with inline style objects, and an inline style beats any
// stylesheet rule — so a media query could never override one. The breakpoint
// has to be read in JS instead, and the style object picked to match.
function useIsMobile(query = '(max-width: 640px)') {
  const [isMobile, setIsMobile] = useState(
    () => typeof window !== 'undefined' && window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const sync = () => setIsMobile(mq.matches);
    sync();
    // resize as well as the query's own event: turning a phone sideways is a
    // resize that some browsers don't report as a media query change, and the
    // layout has to follow it either way.
    mq.addEventListener('change', sync);
    window.addEventListener('resize', sync);
    return () => {
      mq.removeEventListener('change', sync);
      window.removeEventListener('resize', sync);
    };
  }, [query]);
  return isMobile;
}

// Phone styling is a set of overrides on the shared look, merged key by key, so
// anything the mobile block doesn't mention stays as it is on a desktop.
function stylesFor(isMobile) {
  if (!isMobile) return base;
  const out = { ...base };
  for (const key of Object.keys(mobile)) out[key] = { ...base[key], ...mobile[key] };
  return out;
}

function jobNumberDisplay(quote) {
  if (quote.job_external_ref) return quote.job_external_ref;
  if (quote.job_number != null) return 'JB' + String(quote.job_number).padStart(5, '0');
  return '';
}

export default function PublicQuote() {
  const { token } = useParams();
  const isMobile = useIsMobile();
  const s = stylesFor(isMobile);
  const [searchParams] = useSearchParams();
  // Staff previewing from the quote editor — don't record it as a customer view.
  const isPreview = searchParams.get('preview') === '1';
  // Per-recipient tracking id from the emailed link, so a view is recorded
  // against whoever's copy it came from rather than assumed to be the customer.
  const recipientId = searchParams.get('r') || '';
  const [quote, setQuote] = useState(null);
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState('');
  const [accepting, setAccepting] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const [declining, setDeclining] = useState(false);
  const [declined, setDeclined] = useState(false);
  const [showDecline, setShowDecline] = useState(false);
  const [declineReason, setDeclineReason] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    const params = isPreview ? { preview: '1' } : (recipientId ? { r: recipientId } : {});
    axios.get(`${API}/quotes/public/${token}`, { params })
      .then(r => setQuote(r.data))
      // Neither state knows the theme yet, so both stay neutral rather than
      // calling it a quote in front of a customer who was sent an estimate.
      //
      // Only a 404 means the link itself is no good. Everything else is our
      // end having a problem, and telling somebody their link has expired
      // sends them to delete it and ask for another — which fixes nothing and
      // hides the fault. One of these turned out to be a server error that
      // nobody could see because the page insisted it was an expired link.
      .catch(err => setError(
        err?.response?.status === 404
          ? 'This link is no longer valid — it may have expired.'
          : 'Sorry — this could not be loaded just now. Please try again in a moment, '
            + 'or get in touch with us and we will send it across.'
      ))
      .finally(() => setLoading(false));
  }, [token, isPreview, recipientId]);

  async function handleAccept(e) {
    e.preventDefault();
    if (!name.trim()) return;
    setAccepting(true); setError('');
    try {
      await axios.post(`${API}/quotes/public/${token}/accept`, { name });
      setAccepted(true);
      setQuote(q => ({ ...q, status: 'accepted' }));
    } catch (e) {
      setError(e.response?.data?.error || 'Something went wrong. Please try again.');
    } finally { setAccepting(false); }
  }

  async function handleDecline(e) {
    e.preventDefault();
    if (!name.trim()) return;
    setDeclining(true); setError('');
    try {
      await axios.post(`${API}/quotes/public/${token}/decline`, { name, reason: declineReason });
      setDeclined(true);
      setQuote(q => ({ ...q, status: 'declined' }));
    } catch (e) {
      setError(e.response?.data?.error || 'Something went wrong. Please try again.');
    } finally { setDeclining(false); }
  }

  if (loading) return <div style={s.center}><p>Loading…</p></div>;
  if (error && !quote) return <div style={s.center}><p style={{ color: '#dc2626' }}>{error}</p></div>;

  // The theme decides whether this document calls itself a Quote or an
  // Estimate, and the whole page follows it so the wording matches the PDF the
  // customer was emailed. Anything unexpected reads as Quote.
  const docType = quote.document_type === 'Estimate' ? 'Estimate' : 'Quote';
  const doc = docType.toLowerCase();
  const alreadyAccepted = quote.status === 'accepted';
  const alreadyDeclined = quote.status === 'declined';
  const isExpired = quote.is_expired;
  const hasThumb = quote.line_items?.some(i => i.media_base64);
  const jobNumber = jobNumberDisplay(quote);
  // A brochure is shown once, however many line items point at it. Deduped on
  // the brochure's content hash rather than its URL: one sheet often covers a
  // whole range (the Mitsubishi AP Classic brochure sits on the AP25, AP50,
  // AP71…), and the URL is per product, so quoting two models off one brochure
  // used to render it twice. Falls back to the URL if a hash is unavailable,
  // which is the old behaviour.
  // A bundle's line (a heat pump install off the calculator) brings the
  // brochures of what is in it, headed with that product's name.
  const brochures = (() => {
    const seen = new Set();
    return (quote.line_items || []).flatMap(i => [i, ...(i.more_brochures || [])].map(b => ({
      ...b, description: b.brochure_title || i.description,
    }))).filter(i => {
      if (!i.brochure_url) return false;
      const key = i.brochure_hash || i.brochure_url;
      if (seen.has(key)) return false;
      seen.add(key); return true;
    });
  })();

  return (
    <div style={s.page}>
      <div style={s.container}>

        {/* Header */}
        {(() => {
          const logoSize = { small: 36, medium: 52, large: 72 }[quote.company?.logoSize || 'medium'] || 52;
          const logoOnLeft    = (quote.company?.logoPosition    || 'left')  === 'left';
          const contactOnLeft = (quote.company?.contactPosition || 'right') === 'left';
          const companyBlock = (
            <div style={{ ...s.companyBlock, order: isMobile ? 1 : (logoOnLeft ? 1 : 2) }}>
              {quote.company?.logo
                ? <img src={quote.company.logo} alt="Logo" style={{ ...s.logo, height: logoSize, maxWidth: logoSize * 2.8 }} />
                : <div style={s.companyName}>{quote.company?.name}</div>
              }
            </div>
          );
          const contactLines = (quote.company?.contactDetails || '').split('\n').map(l => l.trim()).filter(Boolean);
          // The theme's left/right placement is a two-column idea. Stacked on
          // a phone there are no columns, so both blocks read from the left.
          const contactBlock = (
            <div style={{ textAlign: isMobile ? 'left' : (contactOnLeft ? 'left' : 'right'),
                          order: isMobile ? 2 : (contactOnLeft ? 1 : 2) }}>
              {contactLines.map((line, i) => <div key={i} style={s.companyContact}>{line}</div>)}
            </div>
          );
          return (
            <div style={s.header}>
              <div style={s.headerRow}>
                {companyBlock}
                {contactBlock}
              </div>
            </div>
          );
        })()}

        {/* Title row — quote name + number, its own row above Bill To, matching the PDF */}
        <div style={s.titleRow}>
          <div style={s.quoteTitle}>{docType}</div>
          <div style={s.quoteNumber}>{quote.number}</div>
        </div>

        {/* Bill To / Job Details / Quote Details */}
        <div style={s.detailGrid}>
          <div>
            <div style={s.customerName}>{quote.customer_name}</div>
            {quote.customer_company && <div style={s.customerDetail}>{quote.customer_company}</div>}
            {quote.customer_address && <div style={s.customerDetail}>{quote.customer_address}</div>}
            {quote.customer_email && <div style={s.customerDetail}>{quote.customer_email}</div>}
            {quote.customer_phone && <div style={s.customerDetail}>{quote.customer_phone}</div>}
          </div>
          <div>
            {jobNumber && (
              <div style={s.detailField}>
                <div style={s.detailFieldLabel}>Job Number</div>
                <div style={s.detailFieldValue}>{jobNumber}</div>
              </div>
            )}
            {quote.job_address && (
              <div style={s.detailField}>
                <div style={s.detailFieldLabel}>Job Address</div>
                <div style={s.detailFieldValue}>{quote.job_address}</div>
              </div>
            )}
          </div>
          <div>
            <div style={s.detailField}>
              <div style={s.detailFieldLabel}>Issue Date</div>
              <div style={s.detailFieldValue}>{fmtDate(quote.quote_date || quote.created_at)}</div>
            </div>
            {quote.expires_at && (
              <div style={s.detailField}>
                <div style={s.detailFieldLabel}>Expiry Date</div>
                <div style={{ ...s.detailFieldValue, color: quote.is_expired ? '#dc2626' : undefined }}>{fmtDate(quote.expires_at)}</div>
              </div>
            )}
            {quote.company?.gstNumber && (
              <div style={s.detailField}>
                <div style={s.detailFieldLabel}>GST Number</div>
                <div style={s.detailFieldValue}>{quote.company.gstNumber}</div>
              </div>
            )}
          </div>
        </div>

        {/* Description — above the line items */}
        {quote.notes && (
          <div style={s.notes}>
            <div style={{ fontSize: 14 }} dangerouslySetInnerHTML={{ __html: quote.notes }} />
          </div>
        )}

        {/* Line items. Four columns cannot fit a phone without either scrolling
            sideways or squeezing the description down to one word per line, so
            a phone gets the same figures stacked as a card per item instead. */}
        {isMobile ? (
          <div style={s.itemList}>
            {quote.line_items?.map((item, i) => (
              <div key={i} style={s.itemCard}>
                {item.media_base64 && <img src={item.media_base64} alt="" style={s.itemThumb} />}
                <div style={s.itemBody}>
                  <div style={s.itemDesc}>{item.description}</div>
                  <div style={s.itemMeta}>
                    <span style={s.itemMetaText}>{item.quantity} × {fmt(item.unit_price)}</span>
                    <span style={s.itemTotal}>{fmt(item.unit_price * item.quantity)}</span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        ) : (
        <table style={s.table}>
          <thead>
            <tr style={s.tableHead}>
              {hasThumb && <th style={s.th} />}
              <th style={{ ...s.th, textAlign: 'left', paddingLeft: 16 }}>Description</th>
              <th style={{ ...s.th, textAlign: 'right' }}>Qty</th>
              <th style={{ ...s.th, textAlign: 'right' }}>Unit Price</th>
              <th style={{ ...s.th, textAlign: 'right', paddingRight: 16 }}>Total</th>
            </tr>
          </thead>
          <tbody>
            {quote.line_items?.map((item, i) => (
              <tr key={i} style={i % 2 === 0 ? s.rowEven : s.rowOdd}>
                {hasThumb && (
                  <td style={{ ...s.td, width: 52, paddingLeft: 12 }}>
                    {item.media_base64
                      ? <img src={item.media_base64} alt="" style={s.thumb} />
                      : <div style={s.thumbEmpty} />}
                  </td>
                )}
                <td style={{ ...s.td, paddingLeft: 16 }}>{item.description}</td>
                <td style={{ ...s.td, textAlign: 'right' }}>{item.quantity}</td>
                <td style={{ ...s.td, textAlign: 'right' }}>{fmt(item.unit_price)}</td>
                <td style={{ ...s.td, textAlign: 'right', paddingRight: 16 }}>{fmt(item.unit_price * item.quantity)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        )}

        {/* Totals */}
        <div style={s.totals}>
          <div style={s.totalRow}><span>Subtotal (excl. GST)</span><span>{fmt(quote.subtotal)}</span></div>
          <div style={s.totalRow}><span>GST (15%)</span><span>{fmt(quote.gst)}</span></div>
          <div style={{ ...s.totalRow, ...s.totalFinal }}><span>Total (incl. GST)</span><span>{fmt(quote.total)}</span></div>
        </div>

        {/* Payment Terms — same spot Terms & Conditions used to occupy,
        before the drawing. Terms & Conditions itself now lives at the very
        end, after the brochures. */}
        {quote.payment_terms && (
          <div style={s.notes}>
            <div style={s.label}>Payment Terms</div>
            <p style={{ fontSize: 14, whiteSpace: 'pre-wrap', margin: 0 }}>{quote.payment_terms}</p>
          </div>
        )}

        {/* Proposal — drawings and photos from the job, then any PDFs attached
            to the quote. PDFs are embedded rather than put in an <img>, which
            is what produced a broken image icon. */}
        {(quote.arcsite_drawings?.length > 0 || quote.proposal_pdfs?.length > 0) && (
          <div style={s.brochureSection}>
            <div style={s.label}>Proposal</div>
            {quote.arcsite_drawings?.map((src, i) => (
              <div key={i} style={s.brochureBlock}>
                <img src={src} alt="Proposal drawing" style={s.proposalImg} />
              </div>
            ))}
            {quote.proposal_pdfs?.map((pdf, i) => (
              <div key={`pdf-${i}`} style={s.brochureBlock}>
                <div style={s.brochureTitle}>{pdf.filename}</div>
                {/* Same treatment as the brochures — the link inside is the
                    fallback for a browser that won't embed a PDF, which is
                    most phones. */}
                <object data={pdf.url} type="application/pdf" style={s.brochurePdf} aria-label={pdf.filename}>
                  <a href={pdf.url} target="_blank" rel="noreferrer">Open {pdf.filename}</a>
                </object>
              </div>
            ))}
          </div>
        )}

        {/* Accept section */}
        <div style={s.acceptSection}>
          {isExpired && !alreadyAccepted ? (
            <div style={{ ...s.acceptedBanner, background: '#fef2f2', border: '1px solid #fecaca', color: '#dc2626' }}>
              ✕ This {doc} expired on {fmtDate(quote.expires_at)}. Please contact us for an updated {doc}.
            </div>
          ) : alreadyAccepted ? (
            <div style={s.acceptedBanner}>
              ✓ This {doc} was accepted{quote.accepted_name ? ` by ${quote.accepted_name}` : ''}
              {quote.accepted_at ? ` on ${fmtDate(quote.accepted_at)}` : ''}.
            </div>
          ) : alreadyDeclined ? (
            <div style={s.declinedBanner}>
              This {doc} was declined{quote.declined_name ? ` by ${quote.declined_name}` : ''}
              {quote.declined_at ? ` on ${fmtDate(quote.declined_at)}` : ''}.
            </div>
          ) : accepted ? (
            <div style={s.acceptedBanner}>
              ✓ Thank you, {name}! Your acceptance has been recorded. We'll be in touch shortly.
            </div>
          ) : declined ? (
            <div style={s.declinedBanner}>
              Thank you, {name}. We've recorded that you've declined this {doc} and someone will be in touch.
            </div>
          ) : (
            <>
              <form onSubmit={handleAccept} style={s.acceptForm}>
                <div style={s.acceptTitle}>Accept this {doc}</div>
                <p style={s.acceptHint}>
                  {quote.acceptance_declaration
                    || `By entering my name and clicking Accept, I agree to proceed with the work described above and accept the Terms & Conditions of Sale set out in this ${doc}.`}
                </p>
                {error && <p style={{ color: '#dc2626', fontSize: 13 }}>{error}</p>}
                <div style={s.acceptRow}>
                  <input value={name} onChange={e => setName(e.target.value)}
                    placeholder="Your full name" required style={s.acceptInput} />
                  <button type="submit" disabled={accepting || !name.trim()} style={s.acceptBtn}>
                    {accepting ? 'Accepting…' : `Accept ${docType}`}
                  </button>
                </div>
              </form>

              {!showDecline ? (
                <button type="button" onClick={() => setShowDecline(true)} style={s.declineLink}>
                  Not proceeding? Decline this {doc}
                </button>
              ) : (
                <form onSubmit={handleDecline} style={s.declineForm}>
                  <div style={s.declineTitle}>Decline this {doc}</div>
                  <p style={s.acceptHint}>Let us know why if you'd like — it's optional, and it helps us improve.</p>
                  <textarea value={declineReason} onChange={e => setDeclineReason(e.target.value)}
                    placeholder="Reason (optional)" rows={2} style={s.declineTextarea} />
                  <div style={s.acceptRow}>
                    <button type="submit" disabled={declining || !name.trim()} style={s.declineBtn}>
                      {declining ? 'Declining…' : `Decline ${docType}`}
                    </button>
                    <button type="button" onClick={() => setShowDecline(false)} style={s.cancelDeclineBtn}>
                      Cancel
                    </button>
                  </div>
                  {!name.trim() && <p style={s.acceptHint}>Please enter your name above first.</p>}
                </form>
              )}
            </>
          )}
        </div>

        {/* Product Brochures */}
        {brochures.length > 0 && (
          <div style={s.brochureSection}>
            <div style={s.label}>Product Information</div>
            {brochures.map((item, i) => (
              <div key={i} style={s.brochureBlock}>
                <div style={s.brochureTitle}>{item.description}</div>
                {/* An image brochure gets an <img> so it scales to the page,
                    the way it does in the price list and the downloaded PDF.
                    Inside an <object> the browser lays it out at full size in
                    a scrolling box instead, which showed a magnified crop.
                    PDFs still need the <object> viewer, with the link inside
                    as the fallback for a browser that won't embed one. */}
                {(item.brochure_mime || '').startsWith('image/') ? (
                  <img src={item.brochure_url} alt={item.description} style={s.brochureImg} />
                ) : (
                  <>
                    <object data={item.brochure_url} style={s.brochurePdf} aria-label={item.description}>
                      <a href={item.brochure_url} target="_blank" rel="noreferrer">
                        View the {item.description} brochure
                      </a>
                    </object>
                    {/* Most phones won't embed a PDF and show an empty box
                        rather than triggering the fallback above, so on a phone
                        the link sits under it regardless. */}
                    {isMobile && (
                      <a href={item.brochure_url} target="_blank" rel="noreferrer" style={s.brochureLink}>
                        Open this brochure ↗
                      </a>
                    )}
                  </>
                )}
              </div>
            ))}
          </div>
        )}

        {/* Terms & Conditions — the very end, after everything including brochures */}
        {quote.terms && (
          <div style={s.notes}>
            <div style={s.label}>Terms & Conditions</div>
            {/* Formatted terms carry their own line breaks; terms written
                before the editor existed are plain text and still need
                pre-wrap to keep theirs. */}
            {isHtml(quote.terms) ? (
              <div style={{ fontSize: 13, color: '#0f172a' }}
                dangerouslySetInnerHTML={{ __html: safeHtml(quote.terms) }} />
            ) : (
              <p style={{ fontSize: 13, color: '#0f172a', whiteSpace: 'pre-wrap', margin: 0 }}>{quote.terms}</p>
            )}
          </div>
        )}

      </div>
    </div>
  );
}

const base = {
  page: { minHeight: '100vh', background: '#f8fafc', display: 'flex', justifyContent: 'center', padding: '32px 16px', fontFamily: 'system-ui, -apple-system, sans-serif' },
  center: { display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: '100vh', fontFamily: 'system-ui, sans-serif' },
  container: { background: 'white', borderRadius: 8, boxShadow: '0 1px 3px rgba(0,0,0,0.1)', width: '100%', maxWidth: 760, overflow: 'hidden' },
  header: { background: 'white', color: '#0f172a', padding: '24px 32px 12px', display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' },
  headerRow: { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', width: '100%', flexWrap: 'wrap', gap: 16 },
  companyBlock: {},
  logo: { height: 52, maxWidth: 180, objectFit: 'contain', marginBottom: 8, display: 'block' },
  companyName: { fontSize: 20, fontWeight: 700, marginBottom: 4 },
  companyContact: { fontSize: 12, color: '#0f172a', marginTop: 2 },
  titleRow: { padding: '4px 32px 20px', display: 'flex', alignItems: 'baseline', gap: 10, borderBottom: '2px solid #e2e8f0' },
  quoteTitle: { fontSize: 22, fontWeight: 700, color: '#0f172a', textTransform: 'uppercase' },
  quoteNumber: { fontSize: 14, fontWeight: 700, color: '#0f172a' },
  detailGrid: { padding: '20px 32px', borderBottom: '1px solid #e2e8f0', display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 20 },
  label: { fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: '#0f172a', marginBottom: 8 },
  customerName: { fontSize: 15, fontWeight: 700 },
  customerDetail: { fontSize: 12, color: '#0f172a', marginTop: 3 },
  detailField: { marginBottom: 8 },
  detailFieldLabel: { fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: '#0f172a' },
  detailFieldValue: { fontSize: 12, color: '#0f172a', marginTop: 2 },
  table: { width: '100%', borderCollapse: 'collapse' },
  tableHead: { background: '#f8fafc' },
  th: { padding: '10px 8px', fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: '#0f172a', borderBottom: '1px solid #e2e8f0', borderTop: '1px solid #e2e8f0' },
  td: { padding: '12px 8px', fontSize: 13, verticalAlign: 'middle', color: '#0f172a' },
  rowEven: { background: 'white' },
  rowOdd: { background: '#fafafa' },
  thumb: { width: 40, height: 40, objectFit: 'contain', borderRadius: 4, display: 'block' },
  thumbEmpty: { width: 40, height: 40 },
  // The phone-only card list that stands in for the table.
  itemList: { borderTop: '1px solid #e2e8f0' },
  itemCard: { display: 'flex', gap: 12, alignItems: 'flex-start', padding: '14px 16px', borderBottom: '1px solid #e2e8f0' },
  itemThumb: { width: 48, height: 48, objectFit: 'contain', borderRadius: 4, flexShrink: 0 },
  // minWidth:0 lets a long description wrap instead of stretching the row.
  itemBody: { flex: 1, minWidth: 0 },
  itemDesc: { fontSize: 14, fontWeight: 600, color: '#0f172a', lineHeight: 1.35, overflowWrap: 'anywhere' },
  itemMeta: { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 10, marginTop: 6 },
  itemMetaText: { fontSize: 13, color: '#475569' },
  itemTotal: { fontSize: 14, fontWeight: 700, color: '#0f172a', whiteSpace: 'nowrap' },
  brochureLink: { display: 'inline-block', marginTop: 10, fontSize: 14, color: '#0f172a', fontWeight: 600 },
  totals: { padding: '16px 32px', borderTop: '2px solid #e2e8f0', display: 'flex', flexDirection: 'column', gap: 6 },
  totalRow: { display: 'flex', justifyContent: 'space-between', fontSize: 14, color: '#0f172a', fontWeight: 700 },
  totalFinal: { fontSize: 16, fontWeight: 700, color: '#0f172a', borderTop: '1px solid #e2e8f0', paddingTop: 8, marginTop: 4 },
  notes: { padding: '16px 32px', borderTop: '1px solid #e2e8f0', color: '#0f172a' },
  acceptSection: { padding: '24px 32px', borderTop: '2px solid #e2e8f0', background: '#fafafa' },
  acceptedBanner: { background: '#f0fdf4', border: '1px solid #bbf7d0', color: '#15803d', padding: '14px 20px', borderRadius: 6, fontSize: 14 },
  acceptForm: {},
  acceptTitle: { fontSize: 16, fontWeight: 700, marginBottom: 8 },
  acceptHint: { fontSize: 13, color: '#0f172a', margin: '0 0 12px' },
  acceptRow: { display: 'flex', gap: 10, flexWrap: 'wrap' },
  acceptInput: { flex: 1, minWidth: 200, padding: '10px 14px', border: '1px solid #e2e8f0', borderRadius: 6, fontSize: 14, fontFamily: 'inherit', outline: 'none' },
  acceptBtn: { padding: '10px 20px', background: '#0f172a', color: 'white', border: 'none', borderRadius: 6, fontSize: 14, fontWeight: 600, cursor: 'pointer' },
  declinedBanner: { background: '#fef2f2', border: '1px solid #fecaca', color: '#b91c1c', padding: '14px 20px', borderRadius: 6, fontSize: 14 },
  declineLink: { marginTop: 14, background: 'none', border: 'none', padding: 0, color: '#64748b', fontSize: 13, textDecoration: 'underline', cursor: 'pointer', fontFamily: 'inherit' },
  declineForm: { marginTop: 16, paddingTop: 16, borderTop: '1px solid #e2e8f0' },
  declineTitle: { fontSize: 15, fontWeight: 700, marginBottom: 6 },
  declineTextarea: { width: '100%', padding: '10px 14px', border: '1px solid #e2e8f0', borderRadius: 6, fontSize: 14, fontFamily: 'inherit', outline: 'none', resize: 'vertical', marginBottom: 10, boxSizing: 'border-box' },
  declineBtn: { padding: '10px 20px', background: '#b91c1c', color: 'white', border: 'none', borderRadius: 6, fontSize: 14, fontWeight: 600, cursor: 'pointer' },
  cancelDeclineBtn: { padding: '10px 20px', background: 'white', color: '#0f172a', border: '1px solid #e2e8f0', borderRadius: 6, fontSize: 14, cursor: 'pointer', fontFamily: 'inherit' },
  brochureSection: { padding: '24px 32px', borderTop: '2px solid #e2e8f0' },
  brochureBlock: { marginTop: 20 },
  brochureTitle: { fontSize: 13, fontWeight: 600, color: '#0f172a', marginBottom: 10 },
  brochurePdf: { width: '100%', height: 800, border: 'none', borderRadius: 6 },
  proposalImg: { width: '90%', margin: '0 auto', borderRadius: 6, display: 'block' },
  // height:auto so a wide brochure shrinks to fit rather than being cropped.
  brochureImg: { width: '100%', height: 'auto', borderRadius: 6, display: 'block' },
};

// Phones. Mostly: use the full width of the screen rather than a floating card
// inside 32px gutters, and stack anything laid out in columns.
const mobile = {
  page: { padding: 0, background: 'white' },
  container: { borderRadius: 0, boxShadow: 'none', maxWidth: '100%' },
  header: { padding: '20px 16px 10px' },
  headerRow: { flexDirection: 'column', gap: 12 },
  titleRow: { padding: '4px 16px 16px' },
  quoteTitle: { fontSize: 20 },
  // Three columns on a 360px screen gives each about 100px, which broke the
  // dates and addresses onto one word per line.
  detailGrid: { padding: 16, gridTemplateColumns: '1fr', gap: 16 },
  customerDetail: { fontSize: 13, overflowWrap: 'anywhere' },
  detailFieldValue: { fontSize: 13, overflowWrap: 'anywhere' },
  totals: { padding: '14px 16px' },
  notes: { padding: 16, overflowWrap: 'anywhere' },
  acceptSection: { padding: '20px 16px' },
  acceptedBanner: { padding: '12px 14px' },
  declinedBanner: { padding: '12px 14px' },
  // Full-width stacked controls, the way a phone form is normally laid out.
  acceptRow: { flexDirection: 'column', alignItems: 'stretch' },
  // 16px because anything smaller makes iOS Safari zoom in on focus.
  acceptInput: { minWidth: 0, width: '100%', boxSizing: 'border-box', fontSize: 16 },
  acceptBtn: { width: '100%', padding: '13px 20px', fontSize: 15 },
  declineBtn: { width: '100%', padding: '13px 20px' },
  cancelDeclineBtn: { width: '100%', padding: '13px 20px' },
  declineTextarea: { fontSize: 16 },
  brochureSection: { padding: '20px 16px' },
  // A phone screen is shorter than 800px, so a PDF box that tall is a whole
  // screen of nothing to scroll past.
  brochurePdf: { height: 420 },
  proposalImg: { width: '100%' },
};
