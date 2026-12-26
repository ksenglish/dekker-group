import { useEffect, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import axios from 'axios';
import { isHtml, safeHtml } from '../../lib/richText';

// The customer's online copy of an invoice, linked from the invoice email
// (server: controllers/publicInvoiceController.js). Read only: what is owed,
// what has been paid, how to pay, and the PDF.

const fmt = cents => (Number(cents || 0) / 100).toLocaleString('en-NZ', { style: 'currency', currency: 'NZD' });
const fmtDate = d => (d ? new Date(d).toLocaleDateString('en-NZ', { day: 'numeric', month: 'long', year: 'numeric' }) : '');

const s = {
  page: { minHeight: '100vh', background: '#f8fafc', padding: '32px 12px', fontFamily: 'Inter, system-ui, sans-serif', color: '#0f172a' },
  card: { maxWidth: 820, margin: '0 auto', background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10, overflow: 'hidden' },
  section: { padding: '24px 28px', borderBottom: '1px solid #e2e8f0' },
  head: { display: 'flex', justifyContent: 'space-between', gap: 20, flexWrap: 'wrap', alignItems: 'flex-start' },
  title: { fontSize: 26, fontWeight: 800, margin: 0, letterSpacing: 0.3 },
  muted: { color: '#64748b', fontSize: 13 },
  label: { fontSize: 11, fontWeight: 700, letterSpacing: 0.6, textTransform: 'uppercase', color: '#475569', marginBottom: 4 },
  grid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 18 },
  table: { width: '100%', borderCollapse: 'collapse', fontSize: 14 },
  th: { textAlign: 'left', fontSize: 11, letterSpacing: 0.6, textTransform: 'uppercase', color: '#475569', padding: '10px 28px', background: '#f8fafc', borderBottom: '1px solid #e2e8f0' },
  td: { padding: '12px 28px', borderBottom: '1px solid #f1f5f9', verticalAlign: 'top' },
  num: { textAlign: 'right', whiteSpace: 'nowrap' },
  totals: { padding: '18px 28px', display: 'grid', gap: 6, justifyContent: 'end', gridTemplateColumns: 'auto 140px', fontSize: 14 },
  owing: { fontSize: 20, fontWeight: 800 },
  banner: { padding: '12px 28px', fontWeight: 600, fontSize: 14 },
  btn: { display: 'inline-block', padding: '10px 18px', borderRadius: 6, background: '#0f172a', color: '#fff', textDecoration: 'none', fontWeight: 600, fontSize: 14 },
};

// Inline styles can't take a media query, so the phone layout is chosen here.
function useNarrow() {
  const query = '(max-width: 560px)';
  const [narrow, setNarrow] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const sync = () => setNarrow(mq.matches);
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);
  return narrow;
}

export default function PublicInvoice() {
  const { token } = useParams();
  const [params] = useSearchParams();
  const [inv, setInv] = useState(null);
  const [error, setError] = useState('');

  const [paying, setPaying] = useState(false);
  const [payErr, setPayErr] = useState('');
  const backFromCard = params.get('paid') === '1';

  useEffect(() => {
    const load = () => axios.get(`/api/invoices/public/${token}`, { params: params.get('preview') === '1' ? { preview: 1 } : {} })
      .then(r => setInv(r.data))
      .catch(() => setError('This invoice link is no longer valid. Please contact us for a copy.'));
    load();
    // Back from paying by card: Stripe tells us a moment later, so look again.
    const again = backFromCard ? setTimeout(load, 5000) : null;
    return () => { if (again) clearTimeout(again); };
  }, [token, params, backFromCard]);

  // Pay by card (Kyle, 27/12/2026): off to a page hosted by Stripe.
  async function payByCard() {
    setPaying(true); setPayErr('');
    try {
      const { data } = await axios.post(`/api/invoices/public/${token}/pay`);
      window.location.assign(data.url);
    } catch (err) {
      setPayErr(err.response?.data?.error || 'Could not open the card payment. Please try again, or use the payment details below.');
      setPaying(false);
    }
  }

  if (error) return <div style={s.page}><div style={{ ...s.card, padding: 32, textAlign: 'center' }}>{error}</div></div>;
  if (!inv) return <div style={s.page}><div style={{ ...s.card, padding: 32, textAlign: 'center', ...s.muted }}>Loading…</div></div>;
  return (
    <div style={s.page}>
      <InvoiceView inv={inv}
        thanks={backFromCard && inv.status !== 'paid' ? 'Thank you, your card payment has gone through. It will show here as paid shortly.' : null}
        card={inv.card && !backFromCard && (
          <div>
            <div style={s.label}>Pay by card</div>
            <p style={{ fontSize: 14, margin: '0 0 10px' }}>
              {inv.card.surcharge > 0
                ? <>A card surcharge of {[inv.card.surcharge_percent ? `${inv.card.surcharge_percent}%` : '', inv.card.surcharge_fixed ? `$${Number(inv.card.surcharge_fixed).toFixed(2)}` : ''].filter(Boolean).join(' + ')} ({fmt(inv.card.surcharge)}) applies, so it comes to <strong>{fmt(inv.card.total)}</strong> by card. Bank transfer has no surcharge.</>
                : <>Pay the {fmt(inv.card.owing)} owing by credit or debit card.</>}
            </p>
            <button type="button" onClick={payByCard} disabled={paying}
              style={{ ...s.btn, background: '#1e40af', color: '#fff', border: 'none', cursor: 'pointer', fontSize: 15, padding: '10px 22px' }}>
              {paying ? 'Opening…' : `Pay ${fmt(inv.card.total)} by card`}
            </button>
            <div style={{ ...s.muted, marginTop: 6 }}>Secure payment through Stripe.</div>
            {payErr && <p style={{ color: '#b91c1c', fontSize: 14 }}>{payErr}</p>}
          </div>
        )}
        pdf={<a href={`/api/invoices/public/${token}/pdf`} target="_blank" rel="noreferrer" style={s.btn}>Download PDF</a>} />
    </div>
  );
}

// What the customer sees online. `pdf` is the download button: a link for the
// customer, a signed-in download in the staff preview (InvoicePreview.jsx).
// card: the Pay by card box, when the invoice can be paid that way; thanks:
// the line shown on coming back from paying.
export function InvoiceView({ inv, pdf, card = null, thanks = null }) {
  const narrow = useNarrow();

  const banner = thanks
    ? { text: thanks, bg: '#dcfce7', fg: '#166534' }
    : inv.status === 'paid'
    ? { text: 'Paid in full. Thank you.', bg: '#dcfce7', fg: '#166534' }
    : inv.status === 'cancelled'
      ? { text: 'This invoice has been cancelled. Nothing is owed on it.', bg: '#f1f5f9', fg: '#334155' }
      : inv.is_overdue
        ? { text: `Overdue: ${fmt(inv.amount_owing)} was due ${fmtDate(inv.due_date)}.`, bg: '#fee2e2', fg: '#991b1b' }
        : null;
  const pad = narrow ? { paddingLeft: 18, paddingRight: 18 } : null;
  const logoHeight = { small: 36, medium: 52, large: 72 }[inv.company?.logoSize || 'medium'] || 52;

  return (
      <div style={s.card}>
        <div style={{ ...s.section, ...pad }}>
          <div style={s.head}>
            <div>
              {inv.company?.logo && <img src={inv.company.logo} alt={inv.company.name || ''} style={{ height: logoHeight, marginBottom: 12 }} />}
              <h1 style={s.title}>{inv.is_deposit ? 'DEPOSIT INVOICE' : 'TAX INVOICE'} <span style={{ fontSize: 15, fontWeight: 700 }}>{inv.number}</span></h1>
              {inv.company?.gstNumber && <div style={s.muted}>GST No. {inv.company.gstNumber}</div>}
            </div>
            <div style={{ ...s.muted, whiteSpace: 'pre-line', textAlign: narrow ? 'left' : 'right' }}>
              {inv.company?.name && <div style={{ fontWeight: 700, color: '#0f172a' }}>{inv.company.name}</div>}
              {inv.company?.contactDetails}
            </div>
          </div>
        </div>

        {banner && <div style={{ ...s.banner, ...pad, background: banner.bg, color: banner.fg }}>{banner.text}</div>}

        <div style={{ ...s.section, ...pad }}>
          <div style={s.grid}>
            <div>
              <div style={s.label}>Billed to</div>
              <div style={{ fontWeight: 700 }}>{inv.customer_name}</div>
              {inv.customer_company && <div style={s.muted}>{inv.customer_company}</div>}
              {inv.customer_address && <div style={s.muted}>{inv.customer_address}</div>}
            </div>
            {inv.job_number && (
              <div>
                <div style={s.label}>Job</div>
                <div>{inv.job_number}</div>
                {inv.job_address && <div style={s.muted}>{inv.job_address}</div>}
              </div>
            )}
            <div>
              <div style={s.label}>Issued</div>
              <div>{fmtDate(inv.issued_at)}</div>
            </div>
            {inv.due_date && (
              <div>
                <div style={s.label}>Due</div>
                <div>{fmtDate(inv.due_date)}</div>
              </div>
            )}
          </div>
        </div>

        <table style={s.table}>
          <thead>
            <tr>
              <th style={{ ...s.th, ...pad }}>Description</th>
              {!narrow && <th style={{ ...s.th, ...s.num }}>Qty</th>}
              {!narrow && <th style={{ ...s.th, ...s.num }}>Unit price</th>}
              <th style={{ ...s.th, ...s.num, ...pad }}>Total</th>
            </tr>
          </thead>
          <tbody>
            {inv.line_items.map((l, i) => (
              <tr key={i}>
                <td style={{ ...s.td, ...pad, whiteSpace: 'pre-line' }}>
                  {l.description}
                  {narrow && <div style={{ ...s.muted, marginTop: 2 }}>{l.quantity} × {fmt(l.unit_price)}</div>}
                </td>
                {!narrow && <td style={{ ...s.td, ...s.num }}>{l.quantity}</td>}
                {!narrow && <td style={{ ...s.td, ...s.num }}>{fmt(l.unit_price)}</td>}
                <td style={{ ...s.td, ...s.num, ...pad }}>{fmt(Math.round(l.quantity * l.unit_price))}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <div style={{ ...s.totals, ...pad, ...(narrow ? { gridTemplateColumns: '1fr auto', justifyContent: 'stretch' } : null) }}>
          <span>Subtotal (excl. GST)</span><span style={s.num}>{fmt(inv.subtotal)}</span>
          <span>GST (15%)</span><span style={s.num}>{fmt(inv.gst)}</span>
          <span style={{ fontWeight: 700 }}>Total (incl. GST)</span><span style={{ ...s.num, fontWeight: 700 }}>{fmt(inv.total)}</span>
          {inv.amount_paid > 0 && <><span>Paid</span><span style={s.num}>−{fmt(inv.amount_paid)}</span></>}
          {inv.status !== 'cancelled' && <><span style={s.owing}>Amount due</span><span style={{ ...s.num, ...s.owing }}>{fmt(inv.amount_owing)}</span></>}
        </div>

        {card && inv.status !== 'cancelled' && inv.amount_owing > 0 && (
          <div style={{ ...s.section, ...pad }}>{card}</div>
        )}

        {inv.payment_terms && inv.status !== 'cancelled' && inv.amount_owing > 0 && (
          <div style={{ ...s.section, ...pad }}>
            <div style={s.label}>How to pay</div>
            {isHtml(inv.payment_terms)
              ? <div style={{ fontSize: 14 }} dangerouslySetInnerHTML={{ __html: safeHtml(inv.payment_terms) }} />
              : <p style={{ fontSize: 14, whiteSpace: 'pre-wrap', margin: 0 }}>{inv.payment_terms}</p>}
            <p style={{ ...s.muted, marginTop: 8 }}>Please use {inv.number} as the reference.</p>
          </div>
        )}

        {inv.notes && (
          <div style={{ ...s.section, ...pad }}>
            <div style={s.label}>Notes</div>
            {isHtml(inv.notes)
              ? <div style={{ fontSize: 14 }} dangerouslySetInnerHTML={{ __html: safeHtml(inv.notes) }} />
              : <p style={{ fontSize: 14, whiteSpace: 'pre-wrap', margin: 0 }}>{inv.notes}</p>}
          </div>
        )}

        <div style={{ ...s.section, ...pad, borderBottom: 'none', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <span style={s.muted}>Questions about this invoice? Just reply to the email it came with.</span>
          {pdf}
        </div>
      </div>
  );
}
