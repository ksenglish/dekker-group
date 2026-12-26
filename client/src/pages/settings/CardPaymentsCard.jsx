import { useEffect, useState } from 'react';
import api from '../../lib/api';
import styles from './Settings.module.css';

// Card payments on the online invoice through Stripe (Kyle, 27/12/2026;
// server: services/stripePayments.js). The keys live on the server, as
// environment variables; this shows whether they're set, never what they are.
export default function CardPaymentsCard() {
  const [s, setS] = useState(null);
  const [pct, setPct] = useState('');
  const [fixed, setFixed] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');

  const take = d => { setS(d); setPct(d.surcharge_percent == null ? '' : String(d.surcharge_percent)); setFixed(d.surcharge_fixed ? String(d.surcharge_fixed) : ''); };
  useEffect(() => {
    api.get('/settings/card-payments').then(r => take(r.data)).catch(() => setError('Could not load these settings.'));
  }, []);

  async function save(change) {
    setSaving(true); setError(''); setSaved('');
    try {
      take((await api.put('/settings/card-payments', change)).data);
      setSaved('Saved'); setTimeout(() => setSaved(''), 2500);
    } catch (err) {
      setError(err.response?.data?.error || 'Could not save. Please try again.');
    } finally { setSaving(false); }
  }

  const hint = { marginTop: 6, fontSize: 13, color: '#64748b', lineHeight: 1.5 };
  const pill = (bg, fg, text) => <span style={{ background: bg, color: fg, borderRadius: 999, padding: '2px 10px', fontSize: 12, fontWeight: 600 }}>{text}</span>;

  return (
    <div className={styles.card} style={{ marginTop: 20 }}>
      <div className={styles.cardHeader}><h2>Card payments (Stripe)</h2></div>
      <div className={styles.cardBody}>
        <p style={{ ...hint, marginTop: 0 }}>
          A <strong>Pay by card</strong> button on the customer&rsquo;s online invoice opens a secure page hosted by
          Stripe. When they pay, the payment is recorded on the invoice; paid in full, the invoice is marked paid
          and approved in Xero, the same as marking it paid by hand.
        </p>
        {s && (
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', margin: '10px 0' }}>
            <strong style={{ fontSize: 14 }}>Status:</strong>
            {!s.connected
              ? pill('#fef3c7', '#92400e', 'Not connected yet')
              : s.mode === 'live' ? pill('#dcfce7', '#166534', 'Connected (live)') : pill('#e0e7ff', '#3730a3', 'Connected (test mode)')}
            {s.connected && (s.offered ? pill('#dcfce7', '#166534', 'Offered on invoices') : pill('#f1f5f9', '#334155', 'Not offered yet'))}
          </div>
        )}
        {s?.connected && s.needs_rate && s.enabled && (
          <p style={{ ...hint, color: '#92400e' }}>Set the surcharge rate below (or turn the surcharge off) and Pay by card appears on invoices.</p>
        )}

        <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontWeight: 600, marginTop: 10 }}>
          <input type="checkbox" checked={s?.enabled === true} disabled={!s || saving}
            onChange={e => save({ enabled: e.target.checked })} />
          Offer Pay by card on online invoices
        </label>
        <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontWeight: 600, marginTop: 10 }}>
          <input type="checkbox" checked={s?.surcharge === true} disabled={!s || saving}
            onChange={e => save({ surcharge: e.target.checked })} />
          Pass the card surcharge on to the customer
        </label>
        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', marginLeft: 26, marginTop: 6, opacity: s?.surcharge ? 1 : 0.5 }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
            <input type="number" min="0" max="10" step="0.01" value={pct} disabled={!s || saving || !s?.surcharge} style={{ width: 70 }}
              aria-label="Surcharge percent" onChange={e => setPct(e.target.value)}
              onBlur={() => { if (s && String(s.surcharge_percent ?? '') !== pct) save({ surcharge_percent: pct }); }} />
            % of the amount
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
            plus $
            <input type="number" min="0" max="20" step="0.01" value={fixed} disabled={!s || saving || !s?.surcharge} style={{ width: 70 }}
              aria-label="Surcharge fixed amount" onChange={e => setFixed(e.target.value)}
              onBlur={() => { if (s && String(s.surcharge_fixed || '') !== fixed) save({ surcharge_fixed: fixed || 0 }); }} />
            per payment
          </label>
        </div>
        <p style={{ ...hint, marginLeft: 26 }}>
          Shown to the customer before they pay, and added as its own line at Stripe&rsquo;s checkout. The invoice is
          paid with the amount owing; the surcharge isn&rsquo;t added to the invoice.
        </p>

        <details style={{ marginTop: 14 }} open={s ? !s.connected : false}>
          <summary style={{ fontWeight: 600, cursor: 'pointer' }}>How to connect your Stripe account</summary>
          <ol style={{ fontSize: 13, lineHeight: 1.7, paddingLeft: 20 }}>
            <li>Sign in at <strong>dashboard.stripe.com</strong> with your existing Stripe account.</li>
            <li>Go to <strong>Developers › API keys</strong> and copy the <strong>Secret key</strong> (starts <code>sk_live_</code>; use the <code>sk_test_</code> one to try it first).</li>
            <li>Go to <strong>Developers › Webhooks › Add endpoint</strong>. Endpoint URL:{' '}
              <code style={{ userSelect: 'all', background: '#f1f5f9', padding: '1px 4px' }}>{s?.webhook_url || '…/api/stripe/webhook'}</code>.
              Events: <code>checkout.session.completed</code> and <code>checkout.session.async_payment_succeeded</code>. Save, then copy its <strong>Signing secret</strong> (starts <code>whsec_</code>).</li>
            <li>In <strong>Render</strong>, open the server service › <strong>Environment</strong>, add <code>STRIPE_SECRET_KEY</code> and <code>STRIPE_WEBHOOK_SECRET</code> with those two values, and save. Render restarts the server.</li>
            <li>Come back here: the status says Connected. Set the surcharge rate, and Pay by card appears on sent invoices.</li>
          </ol>
          <p style={hint}>The keys stay on the server and are never shown here or stored in the app&rsquo;s database. Test-mode keys only take test cards.</p>
        </details>
        {s?.missing?.length > 0 && s.connected === false && (
          <p style={hint}>Still to add on the server: {s.missing.join(', ')}.</p>
        )}
        {error && <p style={{ color: '#b91c1c', fontSize: 13 }}>{error}</p>}
        {saved && <p style={{ color: '#166534', fontSize: 13 }}>{saved}</p>}
      </div>
    </div>
  );
}
