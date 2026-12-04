import { useState, useEffect } from 'react';
import api from '../../lib/api';
import { overlayClose } from '../../lib/overlayClose';
import styles from './Materials.module.css';

// Sending an order to a supplier: either something to pick up, or something to
// be dropped at site.
//
// Everything the supplier needs is already known — the job number, the site, who
// to ask for — so the form arrives filled in and the only thing that usually has
// to be typed is the date. The preview is built by the same code that builds the
// email, so what is shown is what is sent.

const qty = v => {
  const n = parseFloat(v) || 0;
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 1000) / 1000);
};

// "280 m" tells the supplier something. "280 each" does not — the number has
// already said it. Kept in step with the same list on the server, which is
// what the emailed order is built from.
const FILLER_UNITS = new Set(['each', 'ea', 'ea.', 'item', 'items', 'unit', 'units', 'pc', 'pcs', 'qty', 'no', 'no.']);
const unitWord = u => {
  const s = String(u || '').trim();
  return s && !FILLER_UNITS.has(s.toLowerCase()) ? s : '';
};

// Tomorrow, as a sensible default — almost nothing is wanted the same day.
const tomorrow = () => {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  return d.toLocaleDateString('en-CA');
};

// Who the supplier should ask for, offered before the people on the job.
//
// A depot order is nobody's in particular: it goes into our own yard, so the
// office takes the call, not whoever happened to raise it from a site. A site
// delivery is the opposite — the person meeting the truck is the point.
//
// Both were reachable before by typing, and neither was what the picker
// offered, so the commonest answer was the one that took the most work.
const SITE_CONTACT = '__site__';
const OFFICE = '__office__';

export default function OrderModal({ jobId, job, team = [], method, group, materialIds, onClose, onSent }) {
  const collect = method === 'collect';
  // Into our own yard, to go out to the job later. It goes to the supplier as
  // a delivery; what differs is the address and who is expecting it.
  const depot = method === 'depot';
  const items = group.items.filter(i => materialIds.includes(i.id));

  const [form, setForm] = useState({
    email_to: group.supplier_email || '',
    required_date: tomorrow(),
    // Only ever on a depot order, where nobody is standing waiting for it —
    // and on one of those it is the answer, so it is where the form opens.
    // The alternative was tomorrow's date, which was a date nobody had chosen
    // and nobody was waiting on, and a supplier who is given invented dates
    // learns to read all of ours as decoration. "On a date" is one press away
    // for the depot order that genuinely needs one.
    required_asap: depot,
    deliver_to: job.site_address || '',
    // Only a delivery starts with the job's own contact on it. That is the
    // person meeting the truck, which is the point of the field there — and on
    // the other two it is the wrong person entirely. A depot order is the
    // office's; a collection is whoever is driving in to the trade desk, and
    // filling the customer's name in told the branch to expect the homeowner.
    contact_name: collect || depot ? '' : (job.contact_name || ''),
    contact_phone: collect || depot ? '' : (job.contact_phone || ''),
    instructions: '',
  });
  const [preview, setPreview] = useState(null);
  const [showPreview, setShowPreview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saveEmail, setSaveEmail] = useState(!group.supplier_email);

  // The office, for a depot order; the site contact, for a delivery. Both are
  // what the form opens on, so the usual order is sent without touching this
  // at all. A collection is still whoever is driving in, which is a choice
  // somebody has to make.
  const [pickedPerson, setPickedPerson] = useState(
    depot ? OFFICE : collect ? '' : SITE_CONTACT);
  const [office, setOffice] = useState(null);
  const [saveOffice, setSaveOffice] = useState(false);
  // Our own yard's address, so an order in arrives filled in. Still typable,
  // because a one-off to another yard is an ordinary thing to want, and a
  // changed one can be kept as the new default rather than retyped each time.
  const [saveDepot, setSaveDepot] = useState(false);
  useEffect(() => {
    if (!depot) return;
    api.get('/settings/depot-address')
      .then(r => setForm(f => ({ ...f, deliver_to: r.data.address || f.deliver_to })))
      .catch(() => {});
    // The office's own name and number, read once and filled in — off the
    // letterhead until somebody saves a better one. Only written into the form
    // while the office is still the answer: somebody who has already picked a
    // person in the half-second this takes should not have it undone.
    api.get('/settings/office-contact')
      .then(r => {
        setOffice(r.data);
        setForm(f => (f.contact_name || f.contact_phone ? f : {
          ...f, contact_name: r.data.name || 'Office', contact_phone: r.data.phone || '',
        }));
      })
      .catch(() => setOffice({ name: 'Office', phone: '' }));
  }, [depot]);
  const alsoTo = (group.supplier_order_emails || [])
    .filter(e => e.toLowerCase() !== form.email_to.trim().toLowerCase());

  const set = (k, v) => setForm(f => ({ ...f, [k]: v }));

  // Picking someone fills both fields. The phone stays editable afterwards —
  // a second number for the day is a normal thing to want.
  function choosePerson(id) {
    setPickedPerson(id);
    if (id === OFFICE) {
      return setForm(f => ({
        ...f,
        contact_name: office?.name || 'Office',
        contact_phone: office?.phone || '',
      }));
    }
    if (id === SITE_CONTACT) {
      return setForm(f => ({
        ...f,
        contact_name: job.contact_name || '',
        contact_phone: job.contact_phone || '',
      }));
    }
    const person = team.find(p => p.id === id);
    if (!person) return;
    setForm(f => ({ ...f, contact_name: person.name, contact_phone: person.phone || '' }));
  }

  // The preview comes from the server so it cannot drift from the email.
  useEffect(() => {
    let live = true;
    api.post(`/jobs/${jobId}/materials/order/preview`, {
      method, material_ids: materialIds,
      required_date: form.required_asap ? null : form.required_date,
      required_asap: form.required_asap,
      deliver_to: form.deliver_to,
      contact_name: form.contact_name, contact_phone: form.contact_phone,
      instructions: form.instructions,
    }).then(r => { if (live) setPreview(r.data); }).catch(() => {});
    return () => { live = false; };
  }, [jobId, method, materialIds, form.required_date, form.required_asap, form.deliver_to,
      form.contact_name, form.contact_phone, form.instructions]);

  async function send() {
    if (!form.email_to.trim()) return setError('Where should this be emailed?');
    setBusy(true); setError('');
    try {
      // Remembering the address means the next order to this supplier is one
      // click shorter.
      if (saveEmail && group.supplier) {
        await api.put('/products/supplier-contacts', {
          name: group.supplier, email: form.email_to.trim(),
        }).catch(() => {});
      }
      // A moved yard is typed once, not once per order.
      if (saveDepot && depot && form.deliver_to.trim()) {
        await api.put('/settings/depot-address', { address: form.deliver_to.trim() }).catch(() => {});
      }
      // The office's own number, likewise — so the next depot order arrives
      // with it rather than asking again.
      if (saveOffice && depot && form.contact_phone.trim()) {
        await api.put('/settings/office-contact', {
          name: form.contact_name.trim() || 'Office', phone: form.contact_phone.trim(),
        }).catch(() => {});
      }
      const { data } = await api.post(`/jobs/${jobId}/materials/order`, {
        method, supplier: group.supplier, material_ids: materialIds, ...form,
        // Sent as the one thing or the other, never as both. The table says
        // the same, so a row cannot claim a date it was told not to keep.
        required_date: form.required_asap ? null : form.required_date,
      });
      if (!data.sent) {
        setError('The order was saved but the email did not go out. Check the address and try again.');
        setBusy(false);
        return;
      }
      await onSent();
    } catch (e) {
      setError(e.response?.data?.error || 'Could not send that');
      setBusy(false);
    }
  }

  return (
    <div className={styles.modalOverlay} {...overlayClose(onClose)}>
      <div className={styles.modal}>
        <div className={styles.modalHead}>
          <h2>
            {collect ? '🛒 Click & Collect'
              : depot ? '🏭 Order from Supplier'
                : '🚚 Arrange Delivery'}
          </h2>
          <button className={styles.modalClose} onClick={onClose}>✕</button>
        </div>

        <div className={styles.modalBody}>
          <p className={styles.modalIntro}>
            {items.length} item{items.length === 1 ? '' : 's'} from <strong>{group.supplier}</strong>
            {' '}for job <strong>{job.number}</strong>.
          </p>

          <div className={styles.formGrid}>
            <label className={styles.field}>
              Email the order to
              <input type="email" value={form.email_to} placeholder="orders@supplier.co.nz"
                onChange={e => set('email_to', e.target.value)} />
              {/* Set up in Settings → Suppliers. Said here so nobody adds an
                  address that is already going to get a copy. */}
              {alsoTo.length > 0 && (
                <span className={styles.alsoTo}>Also going to {alsoTo.join(', ')}</span>
              )}
            </label>
            <label className={styles.field}>
              {collect ? 'Collection date' : 'Delivery date'}
              {/* Into our own yard there is nobody standing waiting, so "as
                  soon as you can" is an honest answer and a made-up Thursday
                  is not. Only here: a truck told "whenever suits" turns up to
                  a locked gate. */}
              {depot && (
                <span className={styles.whenChoice}>
                  <button type="button"
                    className={form.required_asap ? styles.whenOn : styles.whenOff}
                    onClick={() => set('required_asap', true)}>ASAP</button>
                  <button type="button"
                    className={!form.required_asap ? styles.whenOn : styles.whenOff}
                    onClick={() => set('required_asap', false)}>On a date</button>
                </span>
              )}
              {form.required_asap ? (
                <span className={styles.whenSaid}>As soon as possible</span>
              ) : (
                <input type="date" value={form.required_date}
                  onChange={e => set('required_date', e.target.value)} />
              )}
            </label>

            {!collect && (
              <label className={`${styles.field} ${styles.wide}`}>
                {depot ? 'Send it to' : 'Deliver to'}
                <input value={form.deliver_to} onChange={e => set('deliver_to', e.target.value)} />
                {depot && (
                  <span className={styles.alsoTo}>
                    <label>
                      <input type="checkbox" checked={saveDepot}
                        onChange={e => setSaveDepot(e.target.checked)} />
                      {' '}Remember this as our depot address
                    </label>
                  </span>
                )}
              </label>
            )}

            <label className={styles.field}>
              {/* Who the supplier asks for. On a collection that is whoever is
                  turning up at the trade desk, which is not a site contact and
                  was being read as one. */}
              {collect ? 'Team member collecting' : depot ? 'Who to ask for' : 'Site contact'}
              {/* The usual answer first — the office for an order into our own
                  yard, the site contact for a delivery — then the people on
                  this job, so the name and the mobile arrive together. The
                  number is the point of the field, and nobody wants to go and
                  look it up on the Users screen. All of it still typable. */}
              {/* A collection with nobody on the job is the one case with
                  nothing to offer, and an empty picker is worse than none. */}
              {(team.length > 0 || !collect) && (
              <select className={styles.picker} value={pickedPerson}
                onChange={e => choosePerson(e.target.value)}>
                {depot && <option value={OFFICE}>{office?.name || 'Office'}</option>}
                {!collect && !depot && (
                  <option value={SITE_CONTACT}>
                    Site contact{job.contact_name ? ` — ${job.contact_name}` : ' (none on the job)'}
                  </option>
                )}
                <option value="">Someone else…</option>
                {team.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.name}{p.phone ? '' : ' (no mobile saved)'}
                  </option>
                ))}
              </select>
              )}
              <input value={form.contact_name} onChange={e => {
                setPickedPerson('');
                set('contact_name', e.target.value);
              }} />
            </label>
            <label className={styles.field}>
              Contact phone
              {/* Deliberately does not un-pick whoever was chosen above. The
                  name says who it is; a second number for the day is an
                  ordinary thing to want, and typing one should not turn the
                  office into "someone else" while the box above still says
                  Office. */}
              <input value={form.contact_phone}
                onChange={e => set('contact_phone', e.target.value)} />
              {/* The same bargain the depot address makes one field up: type it
                  once and the next order into the yard already has it. Only
                  worth offering when there is nothing saved to begin with. */}
              {depot && !office?.phone && form.contact_phone.trim() && (
                <span className={styles.alsoTo}>
                  <label>
                    <input type="checkbox" checked={saveOffice}
                      onChange={e => setSaveOffice(e.target.checked)} />
                    {' '}Remember this as our office number
                  </label>
                </span>
              )}
            </label>

            <label className={`${styles.field} ${styles.wide}`}>
              Anything else they should know
              <textarea rows={2} value={form.instructions}
                placeholder={collect ? 'e.g. Ask for Tom at the trade desk' : 'e.g. Leave behind the gate, gravel drive'}
                onChange={e => set('instructions', e.target.value)} />
            </label>
          </div>

          {group.supplier && (
            <label className={styles.remember}>
              <input type="checkbox" checked={saveEmail} onChange={e => setSaveEmail(e.target.checked)} />
              Remember this address for {group.supplier}
            </label>
          )}

          <div className={styles.itemList}>
            <div className={`${styles.itemLine} ${styles.itemHead}`}>
              <span>Product</span>
              <span className={styles.qty}>Quantity</span>
            </div>
            {items.map(i => (
              <div key={i.id} className={styles.itemLine}>
                <span>
                  {i.sku && <span className={styles.sku}>{i.sku}</span>}
                  {i.description}
                </span>
                <span className={styles.qty}>
                  {qty(i.quantity)}
                  {unitWord(i.unit) && <span className={styles.qtyUnit}> {unitWord(i.unit)}</span>}
                </span>
              </div>
            ))}
          </div>

          <button className={styles.linkBtn} onClick={() => setShowPreview(p => !p)}>
            {showPreview ? 'Hide what they will get' : 'See what they will get'}
          </button>
          {showPreview && preview && (
            <div className={styles.preview}>
              <div className={styles.previewSubject}>{preview.subject}</div>
              <div className={styles.previewBody} dangerouslySetInnerHTML={{ __html: preview.html }} />
            </div>
          )}

          {error && <div className={styles.error}>{error}</div>}
        </div>

        <div className={styles.modalFoot}>
          <button className={styles.btnSmall} onClick={onClose}>Cancel</button>
          <button className={styles.btnSmallPrimary} onClick={send} disabled={busy || !items.length}>
            {busy ? 'Sending…'
              : collect ? 'Send the order'
                : depot ? 'Send the order'
                  : 'Request the delivery'}
          </button>
        </div>
      </div>
    </div>
  );
}
