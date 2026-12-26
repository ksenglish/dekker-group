import { useState, useEffect, useRef, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { DndContext, closestCenter, PointerSensor, useSensor, useSensors } from '@dnd-kit/core';
import { SortableContext, verticalListSortingStrategy, useSortable, arrayMove } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import api from '../../lib/api';
import { useMayDelete } from '../../lib/useMayDelete';
import { useAuth } from '../../context/AuthContext';
import { isAdmin, canEditCustomer } from '../../lib/permissions';
import { compressImage } from '../../lib/image';
import FormsTab from './FormsTab';
import ProposalTemplatesTab from './ProposalTemplatesTab';
import SuppliersTab from './SuppliersTab';
import SubcontractorsTab from './SubcontractorsTab';
import styles from './Settings.module.css';
import JobRemindersCard from './JobRemindersCard';
import QuoteAcceptanceCard from './QuoteAcceptanceCard';
import CardPaymentsCard from './CardPaymentsCard';
import { overlayClose } from '../../lib/overlayClose';
import RichTextEditor from '../../components/RichTextEditor';
import { isHtml } from '../../lib/richText';
import { REPEAT_OPTIONS, repeatLabel } from '../../lib/repeat';

const TABS = ['My Account', 'Security', 'Document Themes', 'Email', 'Email Templates', 'Billing Rates', 'Job Types & Templates', 'Forms', 'Website Pricing', 'Integrations'];
// Proposal templates carry cost rates, so the tab is only offered to admins —
// the routes behind it are admin-only too.
const ADMIN_TABS = ['Proposals'];
// Supplier contacts are what an order is sent with, so anyone who can place
// an order can keep them — the routes behind it allow the same people.
const OFFICE_TABS = ['Suppliers', 'Sub-Contractors'];

// ── Sortable job status row (drag to reorder) ─────────────────────────────────
function SortableStatusRow({ s, onLabelChange, onColorChange, onDelete }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: s.key });
  const style = {
    transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.4 : 1,
    display: 'flex', alignItems: 'center', gap: 12, padding: '8px 12px',
    background: '#f8fafc', borderRadius: 6, border: '1px solid var(--color-border)',
  };
  return (
    <div ref={setNodeRef} style={style}>
      <span {...listeners} {...attributes} style={{ cursor: 'grab', color: 'var(--color-text-muted)', fontSize: 16, touchAction: 'none' }} title="Drag to reorder">⠿</span>
      <input type="color" value={s.color} onChange={e => onColorChange(s.key, e.target.value)}
        style={{ width: 36, height: 28, padding: 0, border: '1px solid var(--color-border)', borderRadius: 4, cursor: 'pointer', background: 'none' }} />
      <input value={s.label} onChange={e => onLabelChange(s.key, e.target.value)}
        style={{ flex: 1, padding: '6px 8px', border: '1px solid var(--color-border)', borderRadius: 6, fontSize: 14, fontWeight: 500 }} />
      <input value={s.color} onChange={e => onColorChange(s.key, e.target.value)}
        style={{ width: 90, padding: '6px 8px', border: '1px solid var(--color-border)', borderRadius: 6, fontSize: 12, fontFamily: 'monospace' }} />
      {s.protected
        ? <span style={{ fontSize: 14, width: 20, textAlign: 'center' }} title="Built-in status — drives automation elsewhere, can't be deleted">🔒</span>
        : <button onClick={() => onDelete(s.key)} style={{ background: 'none', border: 'none', color: '#dc2626', cursor: 'pointer', fontSize: 16, lineHeight: 1, width: 20 }}>✕</button>}
    </div>
  );
}

export default function SettingsPage() {
  const { user } = useAuth();
  const tabs = [...TABS, ...(canEditCustomer(user?.role) ? OFFICE_TABS : []), ...(isAdmin(user?.role) ? ADMIN_TABS : [])];
  const [searchParams] = useSearchParams();
  // Supports deep-linking to a tab, e.g. /settings?tab=Integrations from the Xero OAuth callback
  const [activeTab, setActiveTab] = useState(() => searchParams.get('tab') || 'My Account');

  // Email / SMTP state
  const [email, setEmail] = useState({ provider: 'smtp', host: 'smtp-relay.brevo.com', port: 587, user: '', pass: '', from: '', fromName: 'Dekker Group' });
  const [emailSaving, setEmailSaving] = useState(false);
  const [emailSaved, setEmailSaved] = useState(false);
  const [emailTesting, setEmailTesting] = useState(false);
  const [emailStatus, setEmailStatus] = useState(null);
  const setEmailField = (k, v) => setEmail(s => ({ ...s, [k]: v }));

  useEffect(() => {
    api.get('/settings/email').then(r => setEmail(s => ({ ...s, ...r.data }))).catch(() => {});
  }, []);

  async function saveEmail() {
    setEmailSaving(true); setEmailStatus(null);
    try {
      await api.put('/settings/email', email);
      setEmailSaved(true); setTimeout(() => setEmailSaved(false), 3000);
    } catch (e) { setEmailStatus({ ok: false, message: e.response?.data?.error || 'Save failed' }); }
    finally { setEmailSaving(false); }
  }

  async function testEmail() {
    setEmailTesting(true); setEmailStatus(null);
    try {
      const { data } = await api.post('/settings/email/test', email);
      setEmailStatus(data);
    } catch (e) { setEmailStatus({ ok: false, message: e.response?.data?.message || 'Test failed' }); }
    finally { setEmailTesting(false); }
  }

  return (
    <div className={styles.page}>
      <div className={styles.pageHeader}>
        <div>
          <h1 className={styles.pageTitle}>Settings</h1>
          <p className={styles.pageSubtitle}>Manage your company branding and document templates</p>
        </div>
      </div>

      <div className={styles.layout}>
        {/* Tab sidebar */}
        <div className={styles.tabList}>
          {tabs.map(t => (
            <button key={t} onClick={() => setActiveTab(t)}
              className={`${styles.tabBtn} ${activeTab === t ? styles.tabBtnActive : ''}`}>
              {t}
            </button>
          ))}
        </div>

        {/* Content */}
        <div className={styles.content}>
          {activeTab === 'My Account' && <MyAccountTab />}

          {activeTab === 'Security' && <SecurityTab />}

          {activeTab === 'Document Themes' && <DocumentThemesTab />}

          {activeTab === 'Email' && (
            <div className={styles.section}>
              <div className={styles.card}>
                <div className={styles.cardHeader}><h2>Email Settings</h2></div>
                <div className={styles.cardBody}>
                  <div className={styles.resendBanner}>
                    <div className={styles.resendIcon}>✉</div>
                    <div>
                      <strong>SMTP Email — works with Gmail, Brevo, or any SMTP provider</strong>
                      <p style={{ marginTop: 4 }}>
                        <strong>Recommended: Brevo (free, 300 emails/day)</strong> — no DNS setup needed.
                        Sign up at <strong>brevo.com</strong> → SMTP &amp; API → copy the SMTP credentials below.
                      </p>
                      <p style={{ marginTop: 6, fontSize: 12, color: '#64748b' }}>
                        Brevo SMTP host: <code>smtp-relay.brevo.com</code> · Port: <code>587</code> · Username: your Brevo login email · Password: the key from their dashboard.
                      </p>
                    </div>
                  </div>
                  <div className={styles.formGrid} style={{ marginTop: 20 }}>
                    <div className={styles.field}>
                      <label>SMTP Host</label>
                      <input value={email.host} onChange={e => setEmailField('host', e.target.value)} placeholder="smtp-relay.brevo.com" />
                    </div>
                    <div className={styles.field}>
                      <label>Port</label>
                      <select value={email.port} onChange={e => setEmailField('port', parseInt(e.target.value))}>
                        <option value={587}>587 (TLS — recommended)</option>
                        <option value={465}>465 (SSL)</option>
                        <option value={25}>25</option>
                      </select>
                    </div>
                    <div className={styles.field}>
                      <label>Username / Login</label>
                      <input type="email" value={email.user} onChange={e => setEmailField('user', e.target.value)} placeholder="kyle@dekkergroup.co.nz" />
                    </div>
                    <div className={styles.field}>
                      <label>Password / API Key</label>
                      <input type="password" value={email.pass} onChange={e => setEmailField('pass', e.target.value)} placeholder="SMTP password or API key" style={{ fontFamily: 'monospace' }} />
                    </div>
                    <div className={styles.field}>
                      <label>From Name</label>
                      <input value={email.fromName} onChange={e => setEmailField('fromName', e.target.value)} placeholder="Dekker Group" />
                    </div>
                    <div className={styles.field}>
                      <label>From Email</label>
                      <input type="email" value={email.from} onChange={e => setEmailField('from', e.target.value)} placeholder="kyle@dekkergroup.co.nz" />
                    </div>
                  </div>
                  {emailStatus && (
                    <div className={emailStatus.ok ? styles.successMsg : styles.errorMsg} style={{ marginTop: 16 }}>
                      {emailStatus.message}
                    </div>
                  )}
                  <div style={{ display: 'flex', gap: 8, marginTop: 20 }}>
                    <button className={styles.btnSecondary} onClick={testEmail} disabled={emailTesting || !email.user}>
                      {emailTesting ? 'Testing…' : 'Test Connection'}
                    </button>
                    <button className={styles.btnPrimary} onClick={saveEmail} disabled={emailSaving}>
                      {emailSaving ? 'Saving…' : emailSaved ? '✓ Saved' : 'Save'}
                    </button>
                  </div>
                </div>
              </div>
              {isAdmin(user?.role) && <JobRemindersCard />}
            </div>
          )}

          {activeTab === 'Email Templates' && <EmailTemplatesTab />}

          {activeTab === 'Billing Rates' && <BillingRatesTab />}

          {activeTab === 'Proposals' && isAdmin(user?.role) && <ProposalTemplatesTab />}

          {activeTab === 'Suppliers' && canEditCustomer(user?.role) && <SuppliersTab />}
          {activeTab === 'Sub-Contractors' && canEditCustomer(user?.role) && <SubcontractorsTab />}

          {activeTab === 'Website Pricing' && <WebsitePricingTab />}

          {activeTab === 'Integrations' && <IntegrationsTab />}
          {activeTab === 'Integrations' && isAdmin(user?.role) && <QuoteAcceptanceCard />}
          {activeTab === 'Integrations' && isAdmin(user?.role) && <CardPaymentsCard />}

          {activeTab === 'Forms' && <FormsTab />}

          {activeTab === 'Job Types & Templates' && (
            <JobTypesTab />
          )}

        </div>
      </div>
    </div>
  );
}

const THEME_COLOUR_PRESETS = [
  { label: 'Blue',   hex: '#1e40af' },
  { label: 'Navy',   hex: '#1e3a5f' },
  { label: 'Green',  hex: '#166534' },
  { label: 'Slate',  hex: '#334155' },
  { label: 'Red',    hex: '#991b1b' },
  { label: 'Orange', hex: '#c2410c' },
  { label: 'Black',  hex: '#000000' },
  { label: 'White',  hex: '#ffffff' },
];

const EMPTY_DOC_THEME = {
  name: '', documentType: 'Quote', emailTemplateId: '',
  companyName: 'DEKKER GROUP', gstNumber: '', contactDetails: '',
  paymentTerms: '', termsAndConditions: '', quoteDescription: '',
  brandColour: '#1e40af', logoBase64: '', logoSize: 'medium', logoPosition: 'left',
  contactPosition: 'right', transparentHeader: false,
};

// Terms written before the editor existed are plain text, and dropping that
// straight into a contentEditable would run every line together. Each line
// becomes its own block so the wording survives the switch untouched; anything
// already formatted is left exactly as it is.
function termsToHtml(value) {
  if (!value) return '';
  if (isHtml(value)) return value;
  return String(value)
    .split(/\r?\n/)
    .map(line => `<div>${line.trim() ? escapeHtml(line) : '<br>'}</div>`)
    .join('');
}

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Full branding form for one theme — used both to create a new theme and to
// edit an existing one. Quotes/invoices pick a theme by id at creation time.
function ThemeModal({ theme, onClose, onSaved, onSilentSave }) {
  const isNew = !theme;
  const [form, setForm] = useState(theme ? { ...theme } : { ...EMPTY_DOC_THEME });
  // Tracks the persisted row once this (originally-new) theme has been saved
  // at least once — e.g. via Preview — so a later Save updates it instead of
  // creating a second duplicate theme.
  const [savedId, setSavedId] = useState(theme?.id || null);
  const [saving, setSaving] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [err, setErr] = useState('');
  // For the "Default Email Template" picker. Only quote-category templates —
  // they're the ones the Email to Customer button on a quote can use.
  const [emailTemplates, setEmailTemplates] = useState([]);
  const fileRef = useRef();
  const set = (k, v) => setForm(f => ({ ...f, [k]: v }));
  const docType = form.documentType === 'Estimate' ? 'Estimate' : 'Quote';

  useEffect(() => {
    api.get('/email-templates', { params: { category: 'quote' } })
      .then(r => setEmailTemplates(r.data)).catch(() => {});
  }, []);
  // Converted once rather than on every render — the editor writes the value
  // back as HTML, so after the first edit this passes straight through.
  const termsHtml = useMemo(() => termsToHtml(form.termsAndConditions), [form.termsAndConditions]);

  // Logos only ever render at header size, so a large upload is downscaled
  // rather than rejected. compressImage keeps PNG (and its transparency) when
  // the source has an alpha channel.
  async function handleLogoUpload(e) {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    const { dataUrl, bytes } = await compressImage(file, { maxEdge: 600 });
    if (bytes > 500 * 1024) { alert('Logo must be under 500KB'); return; }
    set('logoBase64', dataUrl);
  }

  // Create-or-update against whatever's already been persisted, without
  // touching the parent's editing state — shared by Save and Preview.
  async function persist() {
    const { data } = savedId
      ? await api.put(`/settings/themes/${savedId}`, form)
      : await api.post('/settings/themes', form);
    setSavedId(data.id);
    return data;
  }

  async function handleSave() {
    if (!form.name.trim()) { setErr('Theme name is required'); return; }
    setSaving(true); setErr('');
    try {
      const data = await persist();
      onSaved(data);
    } catch (e) { setErr(e.response?.data?.error || 'Save failed'); }
    finally { setSaving(false); }
  }

  async function handlePreview() {
    if (!form.name.trim()) { setErr('Theme name is required before previewing'); return; }
    setPreviewing(true); setErr('');
    try {
      const data = await persist();
      onSilentSave();
      const res = await api.get(`/settings/preview-pdf?theme_id=${data.id}`, { responseType: 'blob' });
      const url = URL.createObjectURL(res.data);
      window.open(url, '_blank');
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch (e) { setErr(e.response?.data?.error || 'Preview failed'); }
    finally { setPreviewing(false); }
  }

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', zIndex: 100, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}
      {...overlayClose(onClose)}>
      <div style={{ background: 'white', borderRadius: 10, width: 640, maxWidth: '95vw', maxHeight: '90vh', overflowY: 'auto', boxShadow: '0 20px 60px rgba(0,0,0,0.2)' }}>
        <div style={{ padding: '20px 28px', borderBottom: '1px solid var(--color-border)' }}>
          <h3 style={{ fontSize: 17, fontWeight: 700 }}>{isNew ? 'New Document Theme' : 'Edit Theme'}</h3>
        </div>
        <div style={{ padding: '20px 28px', display: 'flex', flexDirection: 'column', gap: 18 }}>
          {err && <div style={{ background: '#fef2f2', border: '1px solid #fecaca', color: '#dc2626', padding: '10px 14px', borderRadius: 6, fontSize: 13 }}>{err}</div>}

          <div className={styles.field}>
            <label>Theme Name</label>
            <input value={form.name} onChange={e => set('name', e.target.value)} placeholder="e.g. Dekker Group, Dekker Air" />
            <span className={styles.hint}>Internal label only — not shown on the document itself</span>
          </div>

          <div className={styles.field}>
            <label>Document Type</label>
            <div className={styles.segmentedControl}>
              {['Quote', 'Estimate'].map(dt => (
                <button key={dt} type="button"
                  className={`${styles.segmentBtn} ${docType === dt ? styles.segmentBtnActive : ''}`}
                  onClick={() => set('documentType', dt)}>{dt}</button>
              ))}
            </div>
            <span className={styles.hint}>
              The word printed at the top of the document, and used everywhere the customer sees it —
              the PDF, the page they accept on, and the email. Set this to Estimate when the Terms &
              Conditions below are written as an estimate. It's wording only: it stays a quote inside
              the app, with the same numbering and reporting.
            </span>
          </div>

          <div className={styles.field}>
            <label>Default Email Template</label>
            <select value={form.emailTemplateId || ''} onChange={e => set('emailTemplateId', e.target.value || null)}>
              <option value="">Use the default quote template</option>
              {emailTemplates.map(t => (
                <option key={t.id} value={t.id}>{t.name}{t.is_default ? ' (default)' : ''}</option>
              ))}
            </select>
            <span className={styles.hint}>
              What “Email to Customer” opens with for documents on this theme — useful when an
              Estimate needs different wording. Whoever sends it can still switch template or edit
              the message before it goes. Edit the templates themselves under Email Templates.
            </span>
          </div>

          <div className={styles.field}>
            <label>Company Name</label>
            <input value={form.companyName} onChange={e => set('companyName', e.target.value)} placeholder="DEKKER GROUP" />
            <span className={styles.hint}>Shown when no logo is uploaded; also used in email subject lines</span>
          </div>

          <div className={styles.field}>
            <label>GST Number</label>
            <input value={form.gstNumber || ''} onChange={e => set('gstNumber', e.target.value)} placeholder="123-456-789" />
          </div>

          <div className={styles.field}>
            <label>Contact Details</label>
            <textarea rows={5} value={form.contactDetails || ''} onChange={e => set('contactDetails', e.target.value)}
              placeholder={'Dekker Group Limited\n15 Dekker Road, Omanawa, 3173, New Zealand\nEmail: office@dekkergroup.co.nz\nPhone: 0800 477 123'}
              className={styles.termsArea} style={{ minHeight: 100 }} />
            <span className={styles.hint}>Printed exactly as typed, one line at a time, in the document header</span>
          </div>

          <div className={styles.field}>
            <label>Default {docType} Description</label>
            <RichTextEditor
              value={form.quoteDescription || ''}
              onChange={html => set('quoteDescription', html)}
              placeholder={`Wording that should start every ${docType.toLowerCase()} on this theme…`}
            />
            <span className={styles.hint}>
              Fills the Description box on every new {docType.toLowerCase()} using this theme. Products
              added from the Sales Presenter add their own wording underneath it.
            </span>
            <PlaceholderList
              placeholders={QUOTE_DESCRIPTION_PLACEHOLDERS}
              note="Filled in once, as the quote is created — the result is ordinary text you can edit."
            />
          </div>

          <div className={styles.field}>
            <label>Payment Terms</label>
            <textarea rows={6} value={form.paymentTerms || ''} onChange={e => set('paymentTerms', e.target.value)}
              placeholder="e.g. Deposit/payment split, bank account details…"
              className={styles.termsArea} />
            <span className={styles.hint}>Shown on the {docType.toLowerCase()} right after the line items, before the job drawing</span>
          </div>

          <div className={styles.field}>
            <label>Terms & Conditions</label>
            <RichTextEditor
              value={termsHtml}
              onChange={html => set('termsAndConditions', html)}
              placeholder="Enter your standard terms and conditions…"
            />
            <span className={styles.hint}>Shown at the very end of the {docType.toLowerCase()} (after brochures) and on invoice PDFs</span>
          </div>

          <div className={styles.field}>
            <label>Logo</label>
            {form.logoBase64 ? (
              <div className={styles.logoPreview}>
                <img src={form.logoBase64} alt="Logo preview" />
                <button className={styles.removeLogo} onClick={() => set('logoBase64', '')}>Remove</button>
              </div>
            ) : (
              <div className={styles.logoPlaceholder}>No logo — company name text will be used</div>
            )}
            <div style={{ marginTop: 8 }}>
              <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/svg+xml" style={{ display: 'none' }} onChange={handleLogoUpload} />
              <button type="button" className={styles.btnSecondary} onClick={() => fileRef.current.click()}>
                {form.logoBase64 ? 'Replace Logo' : 'Upload Logo'}
              </button>
              <p className={styles.hint}>PNG or JPG, max 500KB</p>
            </div>
          </div>

          <div className={styles.formGrid}>
            <div className={styles.field}>
              <label>Logo Size</label>
              <div className={styles.segmentedControl}>
                {['small', 'medium', 'large'].map(sz => (
                  <button key={sz} type="button"
                    className={`${styles.segmentBtn} ${(form.logoSize || 'medium') === sz ? styles.segmentBtnActive : ''}`}
                    onClick={() => set('logoSize', sz)}>
                    {sz.charAt(0).toUpperCase() + sz.slice(1)}
                  </button>
                ))}
              </div>
            </div>
            <div className={styles.field}>
              <label>Logo Position</label>
              <div className={styles.segmentedControl}>
                {[['left', 'Left'], ['right', 'Right']].map(([val, lbl]) => (
                  <button key={val} type="button"
                    className={`${styles.segmentBtn} ${(form.logoPosition || 'left') === val ? styles.segmentBtnActive : ''}`}
                    onClick={() => set('logoPosition', val)}>{lbl}</button>
                ))}
              </div>
            </div>
            <div className={styles.field}>
              <label>Contact Details Position</label>
              <div className={styles.segmentedControl}>
                {[['left', 'Left'], ['right', 'Right']].map(([val, lbl]) => (
                  <button key={val} type="button"
                    className={`${styles.segmentBtn} ${(form.contactPosition || 'right') === val ? styles.segmentBtnActive : ''}`}
                    onClick={() => set('contactPosition', val)}>{lbl}</button>
                ))}
              </div>
            </div>
          </div>

          <div className={styles.field}>
            <label>Brand Colour</label>
            <div className={styles.colourRow}>
              <input type="color" value={form.brandColour} onChange={e => set('brandColour', e.target.value)} className={styles.colourPicker} />
              <input value={form.brandColour} onChange={e => set('brandColour', e.target.value)} className={styles.colourHex} maxLength={7} />
              <div className={styles.colourSwatch} style={{ background: form.brandColour }} />
            </div>
            <div className={styles.colourPresets}>
              <span className={styles.hint}>Presets:</span>
              {THEME_COLOUR_PRESETS.map(p => (
                <button key={p.hex} type="button" className={styles.presetBtn}
                  style={{ background: p.hex, outline: form.brandColour === p.hex ? '2px solid #6366f1' : 'none',
                    border: p.hex === '#ffffff' ? '1px solid #d1d5db' : 'none' }}
                  onClick={() => { set('brandColour', p.hex); if (p.hex === '#ffffff') set('transparentHeader', true); }}
                  title={p.label} />
              ))}
            </div>
            <div className={styles.toggleRow} style={{ marginTop: 12 }}>
              <label className={styles.toggleLabel}>
                <input type="checkbox" checked={!!form.transparentHeader} onChange={e => set('transparentHeader', e.target.checked)} />
                <span>Transparent header</span>
              </label>
            </div>
          </div>
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, padding: '16px 28px', borderTop: '1px solid var(--color-border)' }}>
          <button className={styles.btnSecondary} onClick={handlePreview} disabled={previewing}>
            {previewing ? 'Generating…' : '👁 Preview PDF'}
          </button>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className={styles.btnSecondary} onClick={onClose}>Cancel</button>
            <button className={styles.btnPrimary} onClick={handleSave} disabled={saving}>
              {saving ? 'Saving…' : isNew ? 'Create Theme' : 'Save Changes'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// The one quote-wide setting that isn't per-theme — how many days a new
// quote stays valid for. Self-contained (own fetch/save) since it uses the
// old global settings blob, unrelated to the document_themes table.
function QuoteExpiryCard() {
  const [days, setDays] = useState(30);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    api.get('/settings').then(r => setDays(r.data.quoteExpiryDays ?? 30)).finally(() => setLoading(false));
  }, []);

  async function save() {
    setSaving(true);
    try {
      await api.put('/settings', { quoteExpiryDays: days });
      setSaved(true); setTimeout(() => setSaved(false), 3000);
    } catch { alert('Save failed'); }
    finally { setSaving(false); }
  }

  if (loading) return null;

  return (
    <div className={styles.card}>
      <div className={styles.cardHeader}><h2>Quote Expiry</h2></div>
      <div className={styles.cardBody}>
        <div className={styles.field}>
          <label>Default Expiry (days)</label>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <input type="number" min="0" max="365" step="1" value={days}
              onChange={e => { setDays(Math.max(0, parseInt(e.target.value) || 0)); setSaved(false); }}
              style={{ width: 90 }} />
            <span style={{ fontSize: 13, color: '#64748b' }}>
              {days === 0 ? 'No expiry date will be set' : `Quotes expire ${days} days after creation`}
            </span>
          </div>
          <span className={styles.hint}>Set to 0 to create quotes with no expiry date. The expiry date is shown on the PDF and the customer's quote link.</span>
        </div>
        <div style={{ marginTop: 16 }}>
          <button className={styles.btnPrimary} onClick={save} disabled={saving}>
            {saving ? 'Saving…' : saved ? '✓ Saved' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  );
}

function DocumentThemesTab() {
  const [themes, setThemes] = useState([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(null); // theme object | 'new' | null
  const [busyId, setBusyId] = useState(null);

  function load() {
    return api.get('/settings/themes').then(r => setThemes(r.data)).finally(() => setLoading(false));
  }
  useEffect(() => { load(); }, []);

  async function setDefault(id) {
    setBusyId(id);
    try { await api.post(`/settings/themes/${id}/set-default`); await load(); }
    catch (e) { alert(e.response?.data?.error || 'Failed'); }
    finally { setBusyId(null); }
  }

  async function toggleArchive(t) {
    setBusyId(t.id);
    try { await api.patch(`/settings/themes/${t.id}/archive`, { archived: !t.archived }); await load(); }
    catch (e) { alert(e.response?.data?.error || 'Failed'); }
    finally { setBusyId(null); }
  }

  function onSaved() {
    setEditing(null);
    load();
  }

  if (loading) return <div className={styles.loading}>Loading…</div>;

  return (
    <div className={styles.section}>
      <div className={styles.card}>
        <div className={styles.cardHeader} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h2>Document Themes</h2>
          <button className={styles.btnPrimary} onClick={() => setEditing('new')}>+ Add Theme</button>
        </div>
        <div className={styles.cardBody}>
          <p className={styles.hint} style={{ marginBottom: 16 }}>
            Each theme is a full set of branding — logo, trading name, contact details, and colour — that a quote or invoice picks when it's created. Useful if you trade under more than one name.
          </p>
          {themes.length === 0 ? (
            <p className={styles.hint}>No themes yet — add one to get started.</p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {themes.map(t => (
                <div key={t.id} style={{
                  display: 'flex', alignItems: 'center', gap: 14, padding: '12px 16px',
                  background: t.archived ? '#f8fafc' : 'white', border: '1px solid var(--color-border)', borderRadius: 8,
                  opacity: t.archived ? 0.6 : 1,
                }}>
                  <div style={{ width: 36, height: 36, borderRadius: 6, background: t.brandColour, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
                    {t.logoBase64 && <img src={t.logoBase64} alt="" style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }} />}
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 14, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 8 }}>
                      {t.name}
                      {t.isDefault && <span style={{ fontSize: 10, fontWeight: 700, color: 'white', background: '#16a34a', padding: '2px 8px', borderRadius: 99 }}>DEFAULT</span>}
                      {/* Only flagged when it isn't a Quote — that's the one worth spotting from the list */}
                      {t.documentType === 'Estimate' && <span style={{ fontSize: 10, fontWeight: 700, color: 'white', background: '#7c3aed', padding: '2px 8px', borderRadius: 99 }}>ESTIMATE</span>}
                      {t.archived && <span style={{ fontSize: 10, fontWeight: 700, color: 'var(--color-text-muted)', background: '#e2e8f0', padding: '2px 8px', borderRadius: 99 }}>ARCHIVED</span>}
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>{t.companyName}</div>
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
                    <button className={styles.btnSecondary} onClick={() => setEditing(t)}>Edit</button>
                    {!t.isDefault && !t.archived && (
                      <button className={styles.btnSecondary} onClick={() => setDefault(t.id)} disabled={busyId === t.id}>Set Default</button>
                    )}
                    {!t.isDefault && (
                      <button className={styles.btnSecondary} onClick={() => toggleArchive(t)} disabled={busyId === t.id}>
                        {t.archived ? 'Unarchive' : 'Archive'}
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <QuoteExpiryCard />

      {editing !== null && (
        <ThemeModal theme={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={onSaved} onSilentSave={load} />
      )}
    </div>
  );
}

function MyAccountTab() {
  const { user } = useAuth();
  const [form, setForm] = useState({ currentPassword: '', newPassword: '', confirmPassword: '' });
  const [status, setStatus] = useState(''); // '' | 'saving' | 'saved' | 'error'
  const [msg, setMsg] = useState('');
  const set = (k, v) => setForm(f => ({ ...f, [k]: v }));

  async function handleSubmit(e) {
    e.preventDefault();
    if (!form.currentPassword) { setMsg('Enter your current password.'); setStatus('error'); return; }
    if (form.newPassword.length < 8) { setMsg('New password must be at least 8 characters.'); setStatus('error'); return; }
    if (form.newPassword !== form.confirmPassword) { setMsg('New passwords do not match.'); setStatus('error'); return; }
    setStatus('saving'); setMsg('');
    try {
      await api.post('/auth/change-password', { currentPassword: form.currentPassword, newPassword: form.newPassword });
      setStatus('saved'); setMsg('Password updated successfully.');
      setForm({ currentPassword: '', newPassword: '', confirmPassword: '' });
    } catch (err) {
      setStatus('error'); setMsg(err.response?.data?.error || 'Failed to update password.');
    }
  }

  return (
    <div className={styles.section}>
      <div className={styles.card}>
        <div className={styles.cardHeader}><h2>Your Profile</h2></div>
        <div className={styles.cardBody}>
          <div className={styles.formGrid}>
            <div className={styles.field}>
              <label>Name</label>
              <input value={user?.name || ''} disabled style={{ background: '#f8fafc' }} />
            </div>
            <div className={styles.field}>
              <label>Email</label>
              <input value={user?.email || ''} disabled style={{ background: '#f8fafc' }} />
            </div>
            <div className={styles.field}>
              <label>Role</label>
              <input value={{ admin: 'Admin', sales: 'Sales', operations: 'Operations', subcontractor: 'Subcontractor', office: 'Office', field_tech: 'Field Tech' }[user?.role] || user?.role || ''} disabled style={{ background: '#f8fafc' }} />
            </div>
          </div>
          <p className={styles.hint} style={{ marginTop: 8 }}>Contact an Admin to update your name, email, or role.</p>
        </div>
      </div>

      <div className={styles.card}>
        <div className={styles.cardHeader}><h2>Change Password</h2></div>
        <div className={styles.cardBody}>
          {status === 'error' && <div className={styles.error} style={{ marginBottom: 16 }}>{msg}</div>}
          {status === 'saved' && <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', color: '#166534', padding: '10px 14px', borderRadius: 'var(--radius)', fontSize: 13, marginBottom: 16 }}>{msg}</div>}
          <form onSubmit={handleSubmit}>
            <div className={styles.formGrid} style={{ maxWidth: 480 }}>
              <div className={styles.field} style={{ gridColumn: '1/-1' }}>
                <label>Current Password</label>
                <input type="password" value={form.currentPassword} onChange={e => set('currentPassword', e.target.value)} placeholder="Enter your current password" />
              </div>
              <div className={styles.field}>
                <label>New Password</label>
                <input type="password" value={form.newPassword} onChange={e => set('newPassword', e.target.value)} placeholder="At least 8 characters" />
              </div>
              <div className={styles.field}>
                <label>Confirm New Password</label>
                <input type="password" value={form.confirmPassword} onChange={e => set('confirmPassword', e.target.value)} placeholder="Repeat new password" />
              </div>
            </div>
            <button type="submit" className={styles.btnPrimary} disabled={status === 'saving'} style={{ marginTop: 16 }}>
              {status === 'saving' ? 'Updating…' : 'Update Password'}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}

function parseDevice(ua = '') {
  if (!ua) return 'Unknown device';
  if (/iPad/.test(ua)) return 'iPad';
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/Android/.test(ua)) return 'Android';
  if (/Windows/.test(ua)) return 'Windows';
  if (/Macintosh|Mac OS/.test(ua)) return 'Mac';
  if (/Linux/.test(ua)) return 'Linux';
  return 'Browser';
}

const STATUS_STYLES = {
  success:          { bg: '#f0fdf4', color: '#166534', label: 'Signed in' },
  failed_password:  { bg: '#fef2f2', color: '#991b1b', label: 'Wrong password' },
  failed_otp:       { bg: '#fef2f2', color: '#991b1b', label: 'Wrong code' },
  locked:           { bg: '#fff7ed', color: '#92400e', label: 'Account locked' },
};

function SecurityTab() {
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api.get('/auth/login-history')
      .then(r => setHistory(Array.isArray(r.data) ? r.data : []))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  function fmt(ts) {
    const d = new Date(ts);
    return d.toLocaleString('en-NZ', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  return (
    <div className={styles.section}>
      <div className={styles.card}>
        <div className={styles.cardHeader}>
          <h2>Two-Factor Authentication</h2>
        </div>
        <div className={styles.cardBody}>
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, padding: '14px 16px', background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: 8 }}>
            <span style={{ fontSize: 20, flexShrink: 0 }}>🔒</span>
            <div>
              <div style={{ fontSize: 14, fontWeight: 600, color: '#15803d' }}>Email OTP is enabled for all accounts</div>
              <div style={{ fontSize: 13, color: '#166534', marginTop: 2, lineHeight: 1.5 }}>
                Every sign-in requires a 6-digit code sent to your email address after your password is verified.
                Codes expire after 10 minutes and accounts lock after {5} failed attempts.
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className={styles.card}>
        <div className={styles.cardHeader}>
          <h2>Recent Sign-in Activity</h2>
          <span style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>Your last 20 login events</span>
        </div>
        <div className={styles.cardBody} style={{ padding: 0 }}>
          {loading && <div style={{ padding: 24, color: 'var(--color-text-muted)', fontSize: 14 }}>Loading…</div>}
          {!loading && history.length === 0 && (
            <div style={{ padding: 24, color: 'var(--color-text-muted)', fontSize: 14 }}>No login history yet.</div>
          )}
          {!loading && history.length > 0 && (
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr style={{ borderBottom: '1px solid var(--color-border)', background: '#f8fafc' }}>
                  {['Date & Time', 'Status', 'Device', 'IP Address'].map(h => (
                    <th key={h} style={{ padding: '10px 16px', textAlign: 'left', fontWeight: 600, color: 'var(--color-text-muted)', fontSize: 12 }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {history.map((row, i) => {
                  const s = STATUS_STYLES[row.status] || STATUS_STYLES.success;
                  return (
                    <tr key={i} style={{ borderBottom: '1px solid var(--color-border)' }}>
                      <td style={{ padding: '10px 16px', whiteSpace: 'nowrap', color: 'var(--color-text)' }}>{fmt(row.created_at)}</td>
                      <td style={{ padding: '10px 16px' }}>
                        <span style={{ background: s.bg, color: s.color, padding: '2px 8px', borderRadius: 99, fontSize: 12, fontWeight: 600 }}>
                          {s.label}
                        </span>
                      </td>
                      <td style={{ padding: '10px 16px', color: 'var(--color-text-muted)' }}>{parseDevice(row.user_agent)}</td>
                      <td style={{ padding: '10px 16px', color: 'var(--color-text-muted)', fontFamily: 'monospace', fontSize: 12 }}>{row.ip_address || '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}

function newRateId() {
  return 'rate_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

// ── Website Pricing ───────────────────────────────────────────────────────────
// Controls the heat pump prices shown by the calculator on dekkerair.co.nz.
// Prices come from the Price List; this decides whether the public site is
// allowed to show them and what installation charge is added on top.
function WebsitePricingTab() {
  const [enabled, setEnabled] = useState(false);
  const [installDollars, setInstallDollars] = useState('0');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    api.get('/settings/website-pricing')
      .then(r => {
        setEnabled(!!r.data.enabled);
        setInstallDollars(((r.data.installCents || 0) / 100).toFixed(2));
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  const install = parseFloat(installDollars) || 0;
  // Worked example so the effect of the install charge is obvious before saving.
  const exampleSupply = 1190;
  const exampleTotal = (exampleSupply + install) * 1.15;

  async function save() {
    setSaving(true);
    try {
      await api.put('/settings/website-pricing', {
        enabled,
        installCents: Math.round(install * 100),
      });
      setSaved(true); setTimeout(() => setSaved(false), 3000);
    } catch (e) { alert(e.response?.data?.error || 'Save failed'); }
    finally { setSaving(false); }
  }

  if (loading) return <div style={{ fontSize: 13, color: 'var(--color-text-muted)' }}>Loading…</div>;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <div style={{ background: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: 'var(--radius)', overflow: 'hidden' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 20px', borderBottom: '1px solid var(--color-border)' }}>
          <h2 style={{ fontSize: 15, fontWeight: 600 }}>Website Pricing</h2>
          <p style={{ fontSize: 13, color: 'var(--color-text-muted)' }}>Heat pump calculator on dekkerair.co.nz</p>
        </div>

        <div style={{ padding: 20 }}>
          <p style={{ fontSize: 13, color: 'var(--color-text-muted)', marginBottom: 20, lineHeight: 1.7 }}>
            The heat pump calculator on the website sizes a room and recommends a Rinnai high wall
            model. Turn this on to let it show a price for that model, taken from your Price List.
            Leave it off and the calculator still sizes the room and takes the enquiry, but shows
            &ldquo;on request&rdquo; instead of a figure.
          </p>

          <label style={{ display: 'flex', gap: 12, alignItems: 'flex-start', padding: '14px 16px', background: '#f8fafc', borderRadius: 8, cursor: 'pointer', marginBottom: 16 }}>
            <input type="checkbox" checked={enabled} style={{ marginTop: 3 }}
              onChange={e => { setEnabled(e.target.checked); setSaved(false); }} />
            <span>
              <span style={{ fontSize: 14, fontWeight: 600, display: 'block' }}>Show prices on the website</span>
              <span style={{ fontSize: 12.5, color: 'var(--color-text-muted)' }}>
                These prices become publicly visible to anyone on the internet. Only the seven
                Rinnai high wall models are ever exposed — never cost prices, suppliers, or the
                rest of the Price List.
              </span>
            </span>
          </label>

          <div style={{ display: 'grid', gridTemplateColumns: '260px 1fr', alignItems: 'center', gap: 16, padding: '12px 16px', background: '#f8fafc', borderRadius: 8 }}>
            <div>
              <div style={{ fontSize: 14, fontWeight: 600 }}>Installation charge</div>
              <div style={{ fontSize: 12.5, color: 'var(--color-text-muted)' }}>Per unit, excl. GST</div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 14, color: 'var(--color-text-muted)' }}>$</span>
              <input type="number" min="0" step="1" value={installDollars}
                onChange={e => { setInstallDollars(e.target.value); setSaved(false); }}
                style={{ width: 160, padding: '8px 10px', border: '1px solid var(--color-border)', borderRadius: 6, fontSize: 14 }} />
            </div>
          </div>

          <div style={{ marginTop: 16, padding: '14px 16px', border: '1px dashed var(--color-border)', borderRadius: 8, fontSize: 13, color: 'var(--color-text-muted)', lineHeight: 1.8 }}>
            <strong style={{ color: 'var(--color-text)' }}>How a price is worked out</strong><br />
            Price List unit price (excl. GST) + installation charge, then GST added.<br />
            A unit at ${exampleSupply.toLocaleString('en-NZ')} with a ${install.toLocaleString('en-NZ')} installation charge
            shows on the website as{' '}
            <strong style={{ color: 'var(--color-text)' }}>
              ${exampleTotal.toLocaleString('en-NZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} incl. GST, installed
            </strong>.
          </div>

          {enabled && (
            <div style={{ marginTop: 16, padding: '12px 16px', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: 8, fontSize: 13, lineHeight: 1.7 }}>
              Your Latest Deals page advertises the high wall &ldquo;from $1,695 installed&rdquo;. Check the
              cheapest model here lands somewhere sensible against that, or the two pages will
              quote different numbers for the same unit.
            </div>
          )}

          <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 20 }}>
            <button onClick={save} disabled={saving}
              style={{ padding: '9px 18px', background: 'var(--color-primary)', color: '#fff', border: 'none', borderRadius: 6, fontSize: 14, fontWeight: 600, cursor: saving ? 'default' : 'pointer', opacity: saving ? 0.7 : 1 }}>
              {saving ? 'Saving…' : 'Save'}
            </button>
            {saved && <span style={{ fontSize: 13, color: '#059669', fontWeight: 600 }}>Saved</span>}
          </div>
        </div>
      </div>
    </div>
  );
}

function BillingRatesTab() {
  const [rates, setRates] = useState([]);
  // How far outside a booking still counts as that booking, before the
  // office is emailed about it.
  const [grace, setGrace] = useState(90);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api.get('/settings/billing-rates').then(r => setRates(r.data));
    api.get('/settings/timesheet-grace').then(r => setGrace(r.data.minutes)).catch(() => {});
  }, []);

  function setLabel(id, val) {
    setRates(rs => rs.map(r => r.id === id ? { ...r, label: val } : r));
    setSaved(false);
  }

  function setRate(id, val) {
    setRates(rs => rs.map(r => r.id === id ? { ...r, rate: parseFloat(val) || 0 } : r));
    setSaved(false);
  }

  // Whether hours on this rate have to name a job. On for everything unless
  // somebody says otherwise, because labour is work done for somebody and
  // belongs on their job — the exceptions are travel between sites, yard
  // time and leave, which are real hours that belong to no customer.
  function setNeedsJob(id, needs) {
    setRates(rs => rs.map(r => r.id === id ? { ...r, requires_job: needs } : r));
    setSaved(false);
  }

  // Whether a timer left running on this rate is chased in the evening. On
  // for everything unless somebody says otherwise, because the thing being
  // caught is a tech who left the clock going on site — which becomes hours
  // the office has to rewrite for a day they were not there for. Office work
  // at nine at night is somebody working late, and telling them so is how an
  // email stops being read.
  function setChaseTimer(id, chase) {
    setRates(rs => rs.map(r => r.id === id ? { ...r, chase_timer: chase } : r));
    setSaved(false);
  }

  function addRate() {
    setRates(rs => [...rs, { id: newRateId(), label: '', rate: 0 }]);
    setSaved(false);
  }

  function deleteRate(id) {
    if (!confirm('Delete this billing rate? Timesheet entries already using it will keep showing its old label.')) return;
    setRates(rs => rs.filter(r => r.id !== id));
    setSaved(false);
  }

  async function save() {
    setSaving(true);
    try {
      await api.put('/settings/billing-rates', rates.filter(r => r.label.trim()));
      await api.put('/settings/timesheet-grace', { minutes: Number(grace) || 0 });
      setSaved(true); setTimeout(() => setSaved(false), 3000);
    } catch { alert('Save failed'); }
    finally { setSaving(false); }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <div style={{ background: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: 'var(--radius)', overflow: 'hidden' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 20px', borderBottom: '1px solid var(--color-border)' }}>
          <h2 style={{ fontSize: 15, fontWeight: 600 }}>Billing Rates</h2>
          <p style={{ fontSize: 13, color: 'var(--color-text-muted)' }}>Hourly rates (NZD, excl. GST)</p>
        </div>
        <div style={{ padding: '20px' }}>
          <p style={{ fontSize: 13, color: 'var(--color-text-muted)', marginBottom: 20 }}>
            Set hourly charge-out rates for each billing category. These are used to calculate job costs in timesheets and reports,
            and are offered as options when logging time on a job.
          </p>
          <p style={{ fontSize: 13, color: 'var(--color-text-muted)', marginBottom: 20 }}>
            Hours have to name a job unless the rate is ticked <strong>Can be logged
            without a job</strong>. Leave that off for labour — work done for
            somebody belongs on their job, and hours against nothing are hours
            nobody can bill or check. Tick it for travel, yard time and leave.
          </p>
          <p style={{ fontSize: 13, color: 'var(--color-text-muted)', marginBottom: 20 }}>
            A timer still running at 7pm is emailed to whoever left it going, so
            a day on site gets fixed while they remember it rather than by the
            office the next morning. Tick <strong>Skip the 7pm timer
            email</strong> on the office rates — somebody writing quotes at nine
            at night has not forgotten anything, and an email they learn to
            ignore is one they will also ignore the night it matters.
          </p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {rates.map(r => (
              // The last column carries two tick boxes now rather than one, so
              // it gets a floor: below about 200px their labels wrap to four
              // lines each and every rate becomes a tall grey slab.
              <div key={r.id} style={{ display: 'grid', gridTemplateColumns: '1fr 150px minmax(200px, 1fr) 32px', alignItems: 'center', gap: 16, padding: '12px 16px', background: '#f8fafc', borderRadius: 8 }}>
                <input
                  value={r.label}
                  onChange={e => setLabel(r.id, e.target.value)}
                  placeholder="Rate name"
                  style={{ padding: '7px 10px', border: '1px solid var(--color-border)', borderRadius: 6, fontSize: 14, outline: 'none', fontFamily: 'inherit', fontWeight: 500 }}
                />
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span style={{ fontSize: 14, color: 'var(--color-text-muted)' }}>$</span>
                  <input
                    type="number" min="0" step="0.50"
                    value={r.rate || ''}
                    onChange={e => setRate(r.id, e.target.value)}
                    placeholder="0.00"
                    style={{ width: 100, padding: '7px 10px', border: '1px solid var(--color-border)', borderRadius: 6, fontSize: 14, outline: 'none', fontFamily: 'inherit' }}
                  />
                  <span style={{ fontSize: 13, color: 'var(--color-text-muted)' }}>/hr</span>
                </div>
                <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                  {r.rate > 0 && <div>${(r.rate * 1.15).toFixed(2)}/hr incl. GST</div>}
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer', marginTop: r.rate > 0 ? 4 : 0 }}>
                    <input
                      type="checkbox"
                      checked={r.requires_job === false}
                      onChange={e => setNeedsJob(r.id, e.target.checked ? false : undefined)}
                    />
                    Can be logged without a job
                  </label>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer', marginTop: 4 }}>
                    <input
                      type="checkbox"
                      checked={r.chase_timer === false}
                      onChange={e => setChaseTimer(r.id, e.target.checked ? false : undefined)}
                    />
                    Skip the 7pm timer email
                  </label>
                </div>
                <button onClick={() => deleteRate(r.id)} title="Delete rate" style={{
                  background: 'none', border: 'none', cursor: 'pointer', fontSize: 16,
                  color: 'var(--color-text-muted)', padding: 4, justifySelf: 'center',
                }}>✕</button>
              </div>
            ))}
          </div>
          {/* Time against the diary. The rates above decide what an hour is
              worth; this decides when an hour in the wrong place is worth an
              email, and the right number is a thing a business learns. */}
          <div style={{ marginTop: 24, paddingTop: 20, borderTop: '1px solid var(--color-border)' }}>
            <label style={{ display: 'block', fontSize: 14, fontWeight: 600, marginBottom: 6 }}>
              Allowance outside scheduled hours
            </label>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <input
                type="number" min="0" max="240" step="5"
                value={grace}
                onChange={e => { setGrace(e.target.value); setSaved(false); }}
                style={{ width: 90, padding: '7px 10px', border: '1px solid var(--color-border)', borderRadius: 6, fontSize: 14, outline: 'none', fontFamily: 'inherit' }}
              />
              <span style={{ fontSize: 14, color: 'var(--color-text-muted)' }}>minutes either side</span>
            </div>
            <p style={{ fontSize: 13, color: 'var(--color-text-muted)', marginTop: 8, lineHeight: 1.6 }}>
              Time logged this far before or after someone&rsquo;s booking on a job
              still counts as that booking. The booking is the time on site; the
              day is not — driving out, driving back and the trip to the trade
              desk all sit either side of it. Beyond this they are asked why
              before the hours will save, the office is emailed what they said,
              and the entry stays red on the timesheet until it is approved.
            </p>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 20 }}>
            <button onClick={addRate} style={{
              padding: '8px 16px', background: 'none', color: 'var(--color-primary)',
              border: '1px solid var(--color-primary)', borderRadius: 'var(--radius)', fontSize: 13, fontWeight: 500, cursor: 'pointer'
            }}>
              + Add Rate
            </button>
            <button onClick={save} disabled={saving} style={{
              padding: '9px 20px', background: 'var(--color-primary)', color: 'white',
              border: 'none', borderRadius: 'var(--radius)', fontSize: 14, fontWeight: 500, cursor: 'pointer'
            }}>
              {saving ? 'Saving…' : saved ? '✓ Saved' : 'Save Rates'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function IntegrationsTab() {
  const [xeroStatus, setXeroStatus] = useState(null); // { connected, tenant_name, connected_at, default_account_code, default_tax_type }
  const [xeroLoading, setXeroLoading] = useState(true);
  const [xeroFlash, setXeroFlash] = useState('');
  const [accounts, setAccounts] = useState([]);
  const [taxRates, setTaxRates] = useState([]);
  const [defaultAccountCode, setDefaultAccountCode] = useState('');
  const [defaultTaxType, setDefaultTaxType] = useState('');
  // Supplier bills: where costs go when nothing more specific says, GST on
  // them, and whether they arrive in Xero as drafts or ready to pay.
  const [expenseAccount, setExpenseAccount] = useState('');
  const [purchaseTax, setPurchaseTax] = useState('');
  const [billStatus, setBillStatus] = useState('AUTHORISED');
  // The app's next invoice number, which is also its number in Xero.
  const [nextNumber, setNextNumber] = useState('');
  const [nextNumberMin, setNextNumberMin] = useState(1);
  const [xeroError, setXeroError] = useState('');
  const [xeroSaving, setXeroSaving] = useState(false);
  const [xeroSaved, setXeroSaved] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);

  function loadXeroStatus() {
    setXeroLoading(true);
    return api.get('/settings/xero').then(r => {
      setXeroStatus(r.data);
      setDefaultAccountCode(r.data.default_account_code || '');
      setDefaultTaxType(r.data.default_tax_type || '');
      setExpenseAccount(r.data.default_expense_account_code || '');
      setPurchaseTax(r.data.default_purchase_tax_type || '');
      setBillStatus(r.data.bill_status || 'AUTHORISED');
      setNextNumber(r.data.next_invoice_number ? String(r.data.next_invoice_number) : '');
      setNextNumberMin(r.data.next_invoice_number || 1);
      if (r.data.connected) {
        api.get('/xero/accounts').then(res => {
          setAccounts(res.data);
          // Kyle's default for bills not on a job: preselected when none is
          // saved yet. Saved with Save, like the rest.
          if (!r.data.default_expense_account_code) {
            const norm = v => String(v || '').toLowerCase().replace(/[\s\u2013\u2014-]+/g, ' ').trim();
            const pb = res.data.find(a => norm(a.name) === 'purchases building' && String(a.status || 'ACTIVE').toUpperCase() === 'ACTIVE');
            if (pb) setExpenseAccount(pb.code);
          }
        }).catch(() => {});
        api.get('/xero/tax-rates').then(res => setTaxRates(res.data)).catch(() => {});
      }
    }).finally(() => setXeroLoading(false));
  }

  useEffect(() => {
    loadXeroStatus();
    const params = new URLSearchParams(window.location.search);
    const xero = params.get('xero');
    if (xero === 'connected') setXeroFlash('Connected to Xero.');
    else if (xero === 'error') setXeroFlash('Failed to connect to Xero — please try again.');
    if (xero) {
      params.delete('xero');
      const qs = params.toString();
      window.history.replaceState({}, '', window.location.pathname + (qs ? `?${qs}` : ''));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function saveXeroDefaults() {
    setXeroSaving(true);
    try {
      setXeroError('');
      const { data } = await api.put('/settings/xero', {
        default_account_code: defaultAccountCode, default_tax_type: defaultTaxType,
        default_expense_account_code: expenseAccount || null, default_purchase_tax_type: purchaseTax || null,
        bill_status: billStatus,
        next_invoice_number: nextNumber && Number(nextNumber) !== nextNumberMin ? Number(nextNumber) : undefined,
      });
      if (data.next_invoice_number) { setNextNumber(String(data.next_invoice_number)); setNextNumberMin(data.next_invoice_number); }
      setXeroSaved(true); setTimeout(() => setXeroSaved(false), 3000);
    } catch (e) {
      setXeroError(e.response?.data?.error || 'Could not save');
    } finally { setXeroSaving(false); }
  }

  async function disconnectXero() {
    if (!confirm('Disconnect Dekker App from Xero?')) return;
    setDisconnecting(true);
    try {
      await api.post('/xero/disconnect');
      await loadXeroStatus();
    } finally { setDisconnecting(false); }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ background: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: 'var(--radius)', overflow: 'hidden' }}>
        <div style={{ padding: '16px 20px', borderBottom: '1px solid var(--color-border)' }}>
          <h2 style={{ fontSize: 15, fontWeight: 600 }}>Xero</h2>
        </div>
        <div style={{ padding: 24 }}>
          {xeroFlash && (
            <div style={{ marginBottom: 16, padding: '10px 14px', borderRadius: 8, fontSize: 13,
              background: xeroFlash.startsWith('Failed') ? '#fef2f2' : '#f0fdf4',
              border: `1px solid ${xeroFlash.startsWith('Failed') ? '#fecaca' : '#bbf7d0'}`,
              color: xeroFlash.startsWith('Failed') ? '#dc2626' : '#15803d' }}>
              {xeroFlash}
            </div>
          )}
          {xeroLoading ? (
            <p style={{ fontSize: 13, color: 'var(--color-text-muted)' }}>Loading…</p>
          ) : !xeroStatus?.connected ? (
            <>
              <p style={{ fontSize: 13, color: 'var(--color-text-muted)', marginBottom: 14 }}>
                Not connected. Connect Dekker App to Xero to push invoices, pull payment status back, and keep customer contacts in sync.
              </p>
              <a href="/api/xero/connect" className={styles.btnPrimary} style={{ display: 'inline-block', textDecoration: 'none' }}>
                Connect to Xero
              </a>
            </>
          ) : (
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '14px 16px', background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: 8, marginBottom: 20 }}>
                <span style={{ fontSize: 20 }}>✓</span>
                <div>
                  <div style={{ fontSize: 14, fontWeight: 600, color: '#15803d' }}>Connected — {xeroStatus.tenant_name}</div>
                  {xeroStatus.connected_at && (
                    <div style={{ fontSize: 13, color: '#16a34a' }}>
                      Since {new Date(xeroStatus.connected_at).toLocaleDateString('en-NZ')}
                    </div>
                  )}
                </div>
              </div>

              <div className={styles.formGrid}>
                <div className={styles.field}>
                  <label>Default account code</label>
                  <select value={defaultAccountCode} onChange={e => setDefaultAccountCode(e.target.value)}>
                    <option value="">Select an account…</option>
                    {accounts.map(a => <option key={a.code} value={a.code}>{a.code} — {a.name}</option>)}
                  </select>
                </div>
                <div className={styles.field}>
                  <label>Default tax rate</label>
                  <select value={defaultTaxType} onChange={e => setDefaultTaxType(e.target.value)}>
                    <option value="">Select a tax rate…</option>
                    {taxRates.map(r => <option key={r.taxType} value={r.taxType}>{r.name}</option>)}
                  </select>
                </div>
              </div>
              <p style={{ fontSize: 12, color: 'var(--color-text-muted)', marginTop: 8 }}>
                Used for every line item when an invoice is pushed to Xero, unless another sales account (e.g. Sales - HVAC) is chosen on the invoice itself.
              </p>

              <div className={styles.formGrid} style={{ marginTop: 16 }}>
                <div className={styles.field}>
                  <label>Next invoice number</label>
                  <input type="number" min={nextNumberMin} step="1" value={nextNumber}
                    onChange={e => setNextNumber(e.target.value)} />
                </div>
              </div>
              <p style={{ fontSize: 12, color: 'var(--color-text-muted)', marginTop: 8 }}>
                The next invoice will be INV-{String(Number(nextNumber) || nextNumberMin).padStart(4, '0')}, and that's its number in Xero too.
                Xero won't take a number it already has, so set this above the last invoice number used in Xero (including Tradify's).
                It can only go up.
              </p>
              {xeroError && <p style={{ fontSize: 13, color: '#dc2626', marginTop: 8 }}>{xeroError}</p>}

              <h3 style={{ fontSize: 14, fontWeight: 600, marginTop: 24, marginBottom: 10 }}>Supplier bills</h3>
              <div className={styles.formGrid}>
                <div className={styles.field}>
                  <label>Default expense account</label>
                  <select value={expenseAccount} onChange={e => setExpenseAccount(e.target.value)}>
                    <option value="">Select an account…</option>
                    {accounts.filter(a => String(a.class || '').toUpperCase() === 'EXPENSE' && String(a.status || 'ACTIVE').toUpperCase() === 'ACTIVE')
                      .map(a => <option key={a.code} value={a.code}>{a.code} — {a.name}</option>)}
                  </select>
                </div>
                <div className={styles.field}>
                  <label>GST on bills</label>
                  <select value={purchaseTax} onChange={e => setPurchaseTax(e.target.value)}>
                    <option value="">Select a tax rate…</option>
                    {taxRates.map(r => <option key={r.taxType} value={r.taxType}>{r.name}</option>)}
                  </select>
                </div>
                <div className={styles.field}>
                  <label>Bills arrive in Xero as</label>
                  <select value={billStatus} onChange={e => setBillStatus(e.target.value)}>
                    <option value="AUTHORISED">Awaiting payment (ready to match in the bank feed)</option>
                    <option value="DRAFT">Draft (approved again in Xero)</option>
                  </select>
                </div>
              </div>
              <p style={{ fontSize: 12, color: 'var(--color-text-muted)', marginTop: 8 }}>
                Scanned supplier invoices and credit notes wait in the app until someone approves them (Approve → Xero, in
                Reports › Costs); approving sends them to Xero straight away. Nothing goes before that.
                Each line goes to its job type's expense account where it's on a job, otherwise to this one.
                Statements and remittances aren't sent. A bill already entered in Xero by hand, with the same supplier
                and number, is linked instead of sent twice. Due date: the 20th of the following month.
              </p>

              <div style={{ display: 'flex', gap: 8, marginTop: 20 }}>
                <button className={styles.btnSecondary} onClick={disconnectXero} disabled={disconnecting}>
                  {disconnecting ? 'Disconnecting…' : 'Disconnect'}
                </button>
                <button className={styles.btnPrimary} onClick={saveXeroDefaults} disabled={xeroSaving || !defaultAccountCode || !defaultTaxType}>
                  {xeroSaving ? 'Saving…' : xeroSaved ? '✓ Saved' : 'Save'}
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      <div style={{ background: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: 'var(--radius)', overflow: 'hidden' }}>
        <div style={{ padding: '16px 20px', borderBottom: '1px solid var(--color-border)' }}>
          <h2 style={{ fontSize: 15, fontWeight: 600 }}>Other Integrations</h2>
        </div>
        <div style={{ padding: 24 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '14px 16px', background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: 8 }}>
            <span style={{ fontSize: 20 }}>🗺</span>
            <div>
              <div style={{ fontSize: 14, fontWeight: 600, color: '#15803d' }}>Map — OpenStreetMap (Free)</div>
              <div style={{ fontSize: 13, color: '#16a34a' }}>No API key required. Powered by Leaflet + OpenStreetMap.</div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// A quote description is written before the quote is priced or sent, so it
// can't offer the total or the accept link the way an email template can.
const QUOTE_DESCRIPTION_PLACEHOLDERS = [
  ['{{customer_name}}', 'Customer full name'],
  ['{{customer_first_name}}', 'Customer first name'],
  ['{{customer_company}}', 'Customer company'],
  ['{{company_name}}', 'Your company name'],
  ['{{sender_name}}', 'The staff member raising it'],
  ['{{sender_first_name}}', 'Their first name only'],
  ['{{sender_mobile}}', 'Their mobile number'],
  ['{{quote_number}}', 'e.g. QT-0033'],
  ['{{job_number}}', 'e.g. JB00885'],
  ['{{site_address}}', 'The job’s site address'],
  ['{{quote_date}}', 'e.g. 30 August 2026'],
];

// Shared by the email templates and the quote description, so the two lists
// look and behave the same.
function PlaceholderList({ placeholders, note }) {
  return (
    <div style={{ background: '#f8fafc', border: '1px solid var(--color-border)', borderRadius: 6, padding: '10px 12px', marginTop: 8 }}>
      <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>Available placeholders</div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '4px 12px' }}>
        {placeholders.map(([tok, desc]) => (
          <div key={tok} style={{ fontSize: 11.5, color: 'var(--color-text-muted)' }}>
            <code style={{ color: 'var(--color-primary)' }}>{tok}</code> — {desc}
          </div>
        ))}
      </div>
      {note && <div style={{ fontSize: 11.5, color: 'var(--color-text-muted)', marginTop: 8 }}>{note}</div>}
    </div>
  );
}

const EMAIL_PLACEHOLDERS = [
  ['{{customer_name}}', 'Customer full name'],
  ['{{customer_first_name}}', 'Customer first name'],
  ['{{customer_company}}', 'Customer company'],
  ['{{company_name}}', 'Your company name'],
  ['{{company_logo}}', 'Your company logo'],
  ['{{sender_name}}', 'The staff member sending it'],
  ['{{sender_first_name}}', 'Their first name only'],
  ['{{sender_mobile}}', 'The staff member’s mobile number'],
  ['{{quote_number}}', 'e.g. QT-0033'],
  ['{{quote_total}}', 'e.g. $1,234.56'],
  ['{{job_number}}', 'e.g. JB00885'],
  ['{{accept_link}}', 'Link for the customer to view & accept the quote'],
  // So a single template can serve a Quote theme and an Estimate theme.
  ['{{document_type}}', '“Quote” or “Estimate”, per the theme'],
  ['{{document_type_lower}}', 'The same word in lower case'],
];

// Invoice and deposit emails (services/invoiceEmail.js).
const INVOICE_PLACEHOLDERS = [
  ['{{customer_first_name}}', 'The contact’s first name, else the customer’s'],
  ['{{customer_name}}', 'Customer full name (as billed)'],
  ['{{company_name}}', 'Your company name'],
  ['{{sender_name}}', 'The staff member sending it'],
  ['{{invoice_number}}', 'e.g. INV-0042'],
  ['{{invoice_total}}', 'e.g. $1,234.56'],
  ['{{amount_due}}', 'What is still owed'],
  ['{{due_date}}', 'e.g. 9 January 2027'],
  ['{{job_number}}', 'e.g. JB00885'],
  ['{{quote_number}}', 'The quote it came from, if any'],
  ['{{online_link}}', 'Sent as a “View Invoice” button'],
];

// The booking confirmation (services/bookingConfirm.js).
const BOOKING_PLACEHOLDERS = [
  ['{{customer_first_name}}', 'The contact’s first name, else the customer’s'],
  ['{{customer_name}}', 'Customer full name'],
  ['{{company_name}}', 'Your company name'],
  ['{{sender_name}}', 'The staff member sending it'],
  ['{{job_number}}', 'e.g. JB00885'],
  ['{{quote_number}}', 'e.g. QT-0563'],
  ['{{site_address}}', 'Where the work is'],
  ['{{booked_date}}', 'The date they picked, e.g. Monday 11 January 2027'],
  ['{{start_date}}', 'The confirmed start date'],
  ['{{start_time}}', 'The confirmed start time, e.g. 8:00am'],
  ['{{days}}', 'How many working days it is booked for'],
];

const TEMPLATE_CATEGORIES = [
  { category: 'quote', title: 'Quote Email Templates', placeholders: null,
    hint: 'These appear in the template picker when clicking "Email to Customer" on a quote. The default template loads automatically, and can be swapped or edited before sending.' },
  { category: 'invoice', title: 'Invoice Email Templates', placeholders: INVOICE_PLACEHOLDERS,
    hint: 'Loaded when clicking "Email to Customer" on an invoice, to read and change before sending. {{online_link}} becomes a "View Invoice" button.' },
  { category: 'deposit_invoice', title: 'Deposit Invoice Email Templates', placeholders: INVOICE_PLACEHOLDERS,
    hint: 'For deposit invoices. Where online booking is on, the link to pick an installation date is added under the "View Deposit Invoice" button by itself.' },
  { category: 'booking_confirmation', title: 'Booking Confirmation', placeholders: BOOKING_PLACEHOLDERS,
    hint: 'Sent from a job\'s summary panel to confirm a date the customer pencilled in online, with the start date and time. Not the day-before reminder, which is set under Email.' },
];

function EmailTemplatesTab() {
  return <>{TEMPLATE_CATEGORIES.map(c => <TemplateCategory key={c.category} {...c} />)}</>;
}

function TemplateCategory({ category, title, hint, placeholders }) {
  const canDeleteItems = useMayDelete();
  const [templates, setTemplates] = useState([]);
  const [editing, setEditing] = useState(null); // null | 'new' | template object
  const EMPTY = { name: '', subject: '', body: '', is_default: false };
  const [form, setForm] = useState(EMPTY);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');

  function load() {
    api.get('/email-templates', { params: { category } }).then(r => setTemplates(r.data)).catch(() => {});
  }
  useEffect(() => { load(); }, [category]); // eslint-disable-line react-hooks/exhaustive-deps

  function openNew() { setForm(EMPTY); setErr(''); setEditing('new'); }
  function openEdit(t) { setForm({ name: t.name, subject: t.subject, body: t.body, is_default: t.is_default }); setErr(''); setEditing(t); }

  async function save() {
    if (!form.name.trim() || !form.subject.trim() || !form.body.trim()) {
      return setErr('Name, subject and body are all required');
    }
    setSaving(true); setErr('');
    try {
      if (editing === 'new') await api.post('/email-templates', { ...form, category });
      else await api.put(`/email-templates/${editing.id}`, form);
      setEditing(null);
      load();
    } catch (e) { setErr(e.response?.data?.error || 'Save failed'); }
    finally { setSaving(false); }
  }

  async function remove(t) {
    if (!confirm(`Delete the "${t.name}" template?`)) return;
    await api.delete(`/email-templates/${t.id}`);
    load();
  }

  return (
    <div className={styles.section}>
      <div className={styles.card}>
        <div className={styles.cardHeader}>
          <h2>{title}</h2>
          <button className={styles.btnPrimary} onClick={openNew}>+ New Template</button>
        </div>
        <div className={styles.cardBody}>
          <p className={styles.hint} style={{ marginBottom: 12 }}>
            {hint}
          </p>
          {templates.length === 0 && <p style={{ color: 'var(--color-text-muted)', fontSize: 14 }}>No templates yet.</p>}
          {templates.map(t => (
            <div key={t.id} style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', padding: '12px', background: '#f8fafc', borderRadius: 6, border: '1px solid var(--color-border)', marginBottom: 8 }}>
              <div>
                <div style={{ fontWeight: 600, fontSize: 14 }}>
                  {t.name}
                  {t.is_default && <span style={{ marginLeft: 8, fontSize: 11, fontWeight: 600, color: '#166534', background: '#f0fdf4', padding: '2px 8px', borderRadius: 99 }}>Default</span>}
                </div>
                <div style={{ fontSize: 13, marginTop: 4, color: 'var(--color-text-muted)' }}>{t.subject}</div>
              </div>
              <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                <button className={styles.btnSecondary} onClick={() => openEdit(t)}>Edit</button>
                {canDeleteItems && <button className={styles.btnSecondary} style={{ color: '#dc2626' }} onClick={() => remove(t)}>Delete</button>}
              </div>
            </div>
          ))}
        </div>
      </div>

      {editing !== null && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', zIndex: 100, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}
          {...overlayClose(() => setEditing(null))}>
          <div style={{ background: 'white', borderRadius: 10, padding: 28, width: 560, maxWidth: '95vw', maxHeight: '90vh', overflowY: 'auto', boxShadow: '0 20px 60px rgba(0,0,0,0.2)' }}>
            <h3 style={{ fontSize: 17, fontWeight: 700, marginBottom: 20 }}>{editing === 'new' ? 'New Email Template' : 'Edit Email Template'}</h3>
            {err && <div style={{ background: '#fef2f2', border: '1px solid #fecaca', color: '#dc2626', padding: '10px 14px', borderRadius: 6, fontSize: 13, marginBottom: 14 }}>{err}</div>}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div>
                <label style={{ fontSize: 12, fontWeight: 600, display: 'block', marginBottom: 4 }}>Template Name *</label>
                <input value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} placeholder="e.g. Follow-up Quote Email"
                  style={{ width: '100%', padding: '8px 10px', border: '1px solid var(--color-border)', borderRadius: 6, fontSize: 13, boxSizing: 'border-box' }} />
              </div>
              <div>
                <label style={{ fontSize: 12, fontWeight: 600, display: 'block', marginBottom: 4 }}>Subject *</label>
                <input value={form.subject} onChange={e => setForm(f => ({ ...f, subject: e.target.value }))} placeholder="Your quote from {{company_name}}"
                  style={{ width: '100%', padding: '8px 10px', border: '1px solid var(--color-border)', borderRadius: 6, fontSize: 13, boxSizing: 'border-box' }} />
              </div>
              <div>
                <label style={{ fontSize: 12, fontWeight: 600, display: 'block', marginBottom: 4 }}>Body *</label>
                <textarea rows={8} value={form.body} onChange={e => setForm(f => ({ ...f, body: e.target.value }))}
                  placeholder={'Hi {{customer_first_name}},\n\nPlease find your quote attached…'}
                  style={{ width: '100%', padding: '8px 10px', border: '1px solid var(--color-border)', borderRadius: 6, fontSize: 13, resize: 'vertical', boxSizing: 'border-box', fontFamily: 'inherit' }} />
              </div>
              <PlaceholderList placeholders={placeholders || EMAIL_PLACEHOLDERS} />
              <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, cursor: 'pointer' }}>
                <input type="checkbox" checked={form.is_default} onChange={e => setForm(f => ({ ...f, is_default: e.target.checked }))} />
                Use as the default for this kind of email
              </label>
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 24 }}>
              <button className={styles.btnSecondary} onClick={() => setEditing(null)}>Cancel</button>
              <button className={styles.btnPrimary} onClick={save} disabled={saving}>
                {saving ? 'Saving…' : editing === 'new' ? 'Create Template' : 'Save Changes'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// Multi-select of form templates, kept simple: tick the forms this job type
// should load. Shows a nudge rather than an empty box when none exist yet.
function FormPicker({ options, selected, onChange }) {
  const chosen = Array.isArray(selected) ? selected : [];
  if (!options.length) {
    return <p className={styles.hint} style={{ margin: 0 }}>None built yet — create one under Settings → Forms.</p>;
  }
  return (
    <div className={styles.formPicker}>
      {options.map(o => (
        <label key={o.id} className={styles.formPickerItem}>
          <input type="checkbox" checked={chosen.includes(o.id)}
            onChange={e => onChange(e.target.checked ? [...chosen, o.id] : chosen.filter(x => x !== o.id))} />
          <span>{o.name}</span>
        </label>
      ))}
    </div>
  );
}

function JobTypesTab() {
  const canDeleteItems = useMayDelete();
  const [typeConfig, setTypeConfig] = useState([]);
  const [typesDirty, setTypesDirty] = useState(false);
  const [savingTypes, setSavingTypes] = useState(false);
  const [themes, setThemes] = useState([]);
  const [formTemplates, setFormTemplates] = useState([]);
  // Xero's chart of accounts, when Xero is connected: each type can default
  // its invoices' sales account and its costs' expense account.
  const [xeroAccounts, setXeroAccounts] = useState(null);
  const [newType, setNewType] = useState('');
  const [templates, setTemplates] = useState([]);
  const [editingTpl, setEditingTpl] = useState(null); // null | 'new' | template object
  const EMPTY_TPL = { name: '', type: '', description: '', priority: 'medium', is_recurring: false, recurrence_interval: 'annual' };
  const [tplForm, setTplForm] = useState(EMPTY_TPL);

  const [statuses, setStatuses] = useState([]);
  const [savingStatuses, setSavingStatuses] = useState(false);
  const [statusesSaved, setStatusesSaved] = useState(false);
  const [newStatusLabel, setNewStatusLabel] = useState('');
  const statusSensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 8 } }));

  useEffect(() => {
    api.get('/settings/job-types/config').then(r => setTypeConfig(r.data)).catch(() => {});
    api.get('/settings/job-templates').then(r => setTemplates(r.data)).catch(() => {});
    api.get('/settings/job-statuses').then(r => setStatuses(r.data)).catch(() => {});
    api.get('/settings/themes').then(r => setThemes(r.data)).catch(() => {});
    api.get('/forms/templates').then(r => setFormTemplates(r.data)).catch(() => {});
    api.get('/settings/xero').then(r => {
      if (r.data.connected) api.get('/xero/accounts').then(res => setXeroAccounts(res.data)).catch(() => {});
    }).catch(() => {});
  }, []);

  function setStatusLabel(key, label) {
    setStatuses(ss => ss.map(s => s.key === key ? { ...s, label } : s));
    setStatusesSaved(false);
  }

  function setStatusColor(key, color) {
    setStatuses(ss => ss.map(s => s.key === key ? { ...s, color } : s));
    setStatusesSaved(false);
  }

  function slugifyStatus(label) {
    const base = label.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'status';
    let key = base, n = 2;
    while (statuses.some(s => s.key === key)) { key = `${base}_${n}`; n++; }
    return key;
  }

  function addStatus() {
    const label = newStatusLabel.trim();
    if (!label) return;
    setStatuses(ss => [...ss, { key: slugifyStatus(label), label, color: '#64748b', protected: false }]);
    setNewStatusLabel('');
    setStatusesSaved(false);
  }

  async function deleteStatus(key) {
    try {
      const { data } = await api.get('/jobs', { params: { status: key, limit: 1 } });
      if (data.total > 0) {
        alert(`${data.total} job${data.total === 1 ? '' : 's'} currently ${data.total === 1 ? 'has' : 'have'} this status. Move ${data.total === 1 ? 'it' : 'them'} to a different status first.`);
        return;
      }
    } catch { /* if the check itself fails, fall through — the server still rejects deleting protected keys */ }
    if (!confirm('Delete this status?')) return;
    setStatuses(ss => ss.filter(s => s.key !== key));
    setStatusesSaved(false);
  }

  function handleStatusDragEnd(event) {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    setStatuses(ss => {
      const oldIdx = ss.findIndex(s => s.key === active.id);
      const newIdx = ss.findIndex(s => s.key === over.id);
      return arrayMove(ss, oldIdx, newIdx);
    });
    setStatusesSaved(false);
  }

  async function saveStatuses() {
    setSavingStatuses(true);
    try {
      const { data } = await api.put('/settings/job-statuses', statuses);
      setStatuses(data);
      setStatusesSaved(true);
      setTimeout(() => setStatusesSaved(false), 3000);
    } catch (e) {
      alert(e.response?.data?.error || 'Failed to save statuses');
    } finally { setSavingStatuses(false); }
  }

  // Job types are edited as a set and saved together — a type's defaults are
  // several fields, so per-keystroke saving would be noisy and racy.
  function updateType(i, patch) {
    setTypeConfig(ts => ts.map((t, j) => j === i ? { ...t, ...patch } : t));
    setTypesDirty(true);
  }

  function addType() {
    const name = newType.trim();
    if (!name || typeConfig.some(t => t.name.toLowerCase() === name.toLowerCase())) return;
    setTypeConfig(ts => [...ts, { name, theme_id: null, pre_install_form_ids: [], post_install_form_ids: [],
      xero_sales_account_code: null, xero_expense_account_code: null, deposit_percent: null }]);
    setNewType('');
    setTypesDirty(true);
  }

  function removeType(i) {
    const t = typeConfig[i];
    if (!confirm(`Remove job type "${t.name}"? Jobs already using it keep their type.`)) return;
    setTypeConfig(ts => ts.filter((_, j) => j !== i));
    setTypesDirty(true);
  }

  async function saveTypeConfig() {
    setSavingTypes(true);
    try {
      const { data } = await api.put('/settings/job-types/config', typeConfig);
      setTypeConfig(data);
      setTypesDirty(false);
    } catch (e) {
      alert(e.response?.data?.error || 'Failed to save job types');
    } finally { setSavingTypes(false); }
  }

  async function saveTpl() {
    if (!tplForm.name.trim()) return;
    if (editingTpl === 'new') {
      const { data } = await api.post('/settings/job-templates', tplForm);
      setTemplates(t => [...t, data]);
    } else {
      const { data } = await api.put(`/settings/job-templates/${editingTpl.id}`, tplForm);
      setTemplates(t => t.map(x => x.id === data.id ? data : x));
    }
    setEditingTpl(null);
    setTplForm(EMPTY_TPL);
  }

  async function deleteTpl(id) {
    if (!confirm('Delete this template?')) return;
    await api.delete(`/settings/job-templates/${id}`);
    setTemplates(t => t.filter(x => x.id !== id));
  }

  function openEdit(tpl) {
    setTplForm({ name: tpl.name, type: tpl.type || '', description: tpl.description || '',
      priority: tpl.priority || 'medium', is_recurring: tpl.is_recurring || false,
      recurrence_interval: tpl.recurrence_interval || 'annual' });
    setEditingTpl(tpl);
  }

  return (
    <div className={styles.section}>
      {/* Job Types */}
      <div className={styles.card}>
        <div className={styles.cardHeader}>
          <h2>Job Types</h2>
          {typesDirty && (
            <button className={styles.btnPrimary} onClick={saveTypeConfig} disabled={savingTypes}>
              {savingTypes ? 'Saving…' : 'Save Job Types'}
            </button>
          )}
        </div>
        <div className={styles.cardBody}>
          <p className={styles.hint} style={{ marginBottom: 12 }}>
            These appear in the Job Type dropdown on a job. Each type can set which document theme its quotes and
            invoices use, and which forms load onto the job automatically — build those under Settings → Forms.
            With Xero connected, each type can also set the Xero sales account its invoices go to (still changeable
            on each invoice), and an expense account for its costs. The deposit % is the share of an accepted
            quote drafted as a deposit invoice, on jobs with deposits and booking switched on (Settings → Integrations).
          </p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 16 }}>
            {typeConfig.map((t, i) => (
              <div key={i} className={styles.jobTypeCard}>
                <div className={styles.jobTypeHead}>
                  <input className={styles.jobTypeName} value={t.name}
                    onChange={e => updateType(i, { name: e.target.value })} placeholder="Job type name" />
                  <button onClick={() => removeType(i)} title="Remove job type"
                    style={{ background: 'none', border: 'none', color: '#dc2626', cursor: 'pointer', fontSize: 16, lineHeight: 1 }}>✕</button>
                </div>
                <div className={styles.jobTypeDefaults}>
                  <div className={styles.field}>
                    <label>Document Theme</label>
                    <select value={t.theme_id || ''} onChange={e => updateType(i, { theme_id: e.target.value || null })}>
                      <option value="">Use the default theme</option>
                      {themes.filter(th => !th.archived).map(th => (
                        <option key={th.id} value={th.id}>{th.name}</option>
                      ))}
                    </select>
                  </div>
                  <div className={styles.field}>
                    <label>Deposit %</label>
                    <input type="number" min="0" max="100" step="1" placeholder="No deposit"
                      value={t.deposit_percent ?? ''}
                      onChange={e => updateType(i, { deposit_percent: e.target.value === '' ? null : Number(e.target.value) })} />
                  </div>
                  {xeroAccounts && [
                    ['xero_sales_account_code', 'Xero Sales Account', 'REVENUE', 'Use the default sales account'],
                    ['xero_expense_account_code', 'Xero Expense Account', 'EXPENSE', 'None set'],
                  ].map(([key, label, cls, none]) => {
                    const options = xeroAccounts.filter(a => String(a.class || '').toUpperCase() === cls && String(a.status || 'ACTIVE').toUpperCase() === 'ACTIVE');
                    return (
                      <div key={key} className={styles.field}>
                        <label>{label}</label>
                        <select value={t[key] || ''} onChange={e => updateType(i, { [key]: e.target.value || null })}>
                          <option value="">{none}</option>
                          {options.map(a => <option key={a.code} value={a.code}>{a.code} {a.name}</option>)}
                          {t[key] && !options.some(a => a.code === t[key]) && <option value={t[key]}>{t[key]} (not in Xero)</option>}
                        </select>
                      </div>
                    );
                  })}
                  <div className={styles.field}>
                    <label>Pre-Install Forms</label>
                    <FormPicker
                      options={formTemplates.filter(f => f.stage === 'pre_install')}
                      selected={t.pre_install_form_ids}
                      onChange={ids => updateType(i, { pre_install_form_ids: ids })} />
                  </div>
                  <div className={styles.field}>
                    <label>Post Install Forms</label>
                    <FormPicker
                      options={formTemplates.filter(f => f.stage === 'post_install')}
                      selected={t.post_install_form_ids}
                      onChange={ids => updateType(i, { post_install_form_ids: ids })} />
                  </div>
                </div>
              </div>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <input value={newType} onChange={e => setNewType(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && addType()}
              placeholder="New job type…"
              style={{ flex: 1, padding: '8px 10px', border: '1px solid var(--color-border)', borderRadius: 'var(--radius)', fontSize: 13 }} />
            <button className={styles.btnPrimary} onClick={addType} disabled={!newType.trim()}>Add</button>
          </div>
          {typesDirty && <p className={styles.hint} style={{ marginTop: 10 }}>Unsaved changes — hit Save Job Types above.</p>}
        </div>
      </div>

      {/* Job Statuses */}
      <div className={styles.card} style={{ marginTop: 24 }}>
        <div className={styles.cardHeader}><h2>Job Statuses</h2></div>
        <div className={styles.cardBody}>
          <p className={styles.hint} style={{ marginBottom: 12 }}>
            Drag to reorder, recolour, or rename any status — the order here sets the order of the pipeline on a job's
            page. 🔒 statuses drive automation elsewhere (quoting, invoicing, recurring jobs, the timer) so they can't
            be deleted, but you can add your own statuses alongside them for anything else you want to track.
          </p>
          <DndContext sensors={statusSensors} collisionDetection={closestCenter} onDragEnd={handleStatusDragEnd}>
            <SortableContext items={statuses.map(s => s.key)} strategy={verticalListSortingStrategy}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 16 }}>
                {statuses.map(s => (
                  <SortableStatusRow key={s.key} s={s} onLabelChange={setStatusLabel} onColorChange={setStatusColor} onDelete={deleteStatus} />
                ))}
              </div>
            </SortableContext>
          </DndContext>
          <div style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
            <input value={newStatusLabel} onChange={e => setNewStatusLabel(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && addStatus()}
              placeholder="New status name…"
              style={{ flex: 1, padding: '8px 10px', border: '1px solid var(--color-border)', borderRadius: 'var(--radius)', fontSize: 13 }} />
            <button className={styles.btnSecondary} onClick={addStatus} disabled={!newStatusLabel.trim()}>+ Add Status</button>
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <button className={styles.btnPrimary} onClick={saveStatuses} disabled={savingStatuses}>
              {savingStatuses ? 'Saving…' : 'Save Statuses'}
            </button>
            {statusesSaved && <span style={{ color: '#16a34a', fontSize: 13, fontWeight: 500 }}>✓ Saved</span>}
          </div>
        </div>
      </div>

      {/* Job Templates */}
      <div className={styles.card} style={{ marginTop: 24 }}>
        <div className={styles.cardHeader}>
          <h2>Job Templates</h2>
          <button className={styles.btnPrimary} onClick={() => { setTplForm(EMPTY_TPL); setEditingTpl('new'); }}>+ New Template</button>
        </div>
        <div className={styles.cardBody}>
          <p className={styles.hint} style={{ marginBottom: 12 }}>
            Templates pre-fill job details. Select them from the "New Job from Template" button on the Jobs page.
          </p>
          {templates.length === 0 && <p style={{ color: 'var(--color-text-muted)', fontSize: 14 }}>No templates yet.</p>}
          {templates.map(tpl => (
            <div key={tpl.id} style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', padding: '12px', background: '#f8fafc', borderRadius: 6, border: '1px solid var(--color-border)', marginBottom: 8 }}>
              <div>
                <div style={{ fontWeight: 600, fontSize: 14 }}>{tpl.name}</div>
                {tpl.type && <div style={{ fontSize: 12, color: 'var(--color-text-muted)', marginTop: 2 }}>{tpl.type} · {tpl.priority} priority{tpl.is_recurring ? ` · ${repeatLabel(tpl.recurrence_interval)}` : ''}</div>}
                {tpl.description && <div style={{ fontSize: 13, marginTop: 4, color: 'var(--color-text)' }}>{tpl.description}</div>}
              </div>
              <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                <button className={styles.btnSmall} onClick={() => openEdit(tpl)}>Edit</button>
                {canDeleteItems && <button className={styles.btnSmall} style={{ color: '#dc2626' }} onClick={() => deleteTpl(tpl.id)}>Delete</button>}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Template edit modal */}
      {editingTpl !== null && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', zIndex: 100, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
          {...overlayClose(() => setEditingTpl(null))}>
          <div style={{ background: 'white', borderRadius: 10, padding: 28, width: 480, maxWidth: '90vw', boxShadow: '0 20px 60px rgba(0,0,0,0.2)' }}>
            <h3 style={{ fontSize: 17, fontWeight: 700, marginBottom: 20 }}>{editingTpl === 'new' ? 'New Template' : 'Edit Template'}</h3>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              {[['Template Name *', 'name', 'text', 'e.g. Annual Heat Pump Service'],
                ['Job Type', 'type', 'text', 'e.g. Service'],
                ['Description', 'description', 'textarea', 'Pre-filled job description…']].map(([lbl, key, t, ph]) => (
                <div key={key}>
                  <label style={{ fontSize: 12, fontWeight: 600, display: 'block', marginBottom: 4 }}>{lbl}</label>
                  {t === 'textarea'
                    ? <textarea rows={3} value={tplForm[key]} onChange={e => setTplForm(f => ({ ...f, [key]: e.target.value }))} placeholder={ph}
                        style={{ width: '100%', padding: '8px 10px', border: '1px solid var(--color-border)', borderRadius: 6, fontSize: 13, resize: 'vertical', boxSizing: 'border-box' }} />
                    : <input value={tplForm[key]} onChange={e => setTplForm(f => ({ ...f, [key]: e.target.value }))} placeholder={ph}
                        style={{ width: '100%', padding: '8px 10px', border: '1px solid var(--color-border)', borderRadius: 6, fontSize: 13, boxSizing: 'border-box' }} />
                  }
                </div>
              ))}
              <div>
                <label style={{ fontSize: 12, fontWeight: 600, display: 'block', marginBottom: 4 }}>Priority</label>
                <select value={tplForm.priority} onChange={e => setTplForm(f => ({ ...f, priority: e.target.value }))}
                  style={{ padding: '8px 10px', border: '1px solid var(--color-border)', borderRadius: 6, fontSize: 13 }}>
                  {['low','medium','high'].map(p => <option key={p} value={p}>{p}</option>)}
                </select>
              </div>
              <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, cursor: 'pointer' }}>
                <input type="checkbox" checked={tplForm.is_recurring} onChange={e => setTplForm(f => ({ ...f, is_recurring: e.target.checked }))} />
                Recurring job
              </label>
              {tplForm.is_recurring && (
                <select value={tplForm.recurrence_interval} onChange={e => setTplForm(f => ({ ...f, recurrence_interval: e.target.value }))}
                  style={{ padding: '8px 10px', border: '1px solid var(--color-border)', borderRadius: 6, fontSize: 13 }}>
                  {REPEAT_OPTIONS.map(([v,l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              )}
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 24 }}>
              <button className={styles.btnSecondary} onClick={() => setEditingTpl(null)}>Cancel</button>
              <button className={styles.btnPrimary} onClick={saveTpl} disabled={!tplForm.name.trim()}>
                {editingTpl === 'new' ? 'Create Template' : 'Save Changes'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
