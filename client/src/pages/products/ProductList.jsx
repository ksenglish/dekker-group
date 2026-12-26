import { useState, useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import api from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import { mayDelete } from '../../lib/permissions';
import styles from './Products.module.css';
import { overlayClose } from '../../lib/overlayClose';
import PriceListBrowser from '../../components/products/PriceListBrowser';
import { ImageUpload, BrochureUpload, PRODUCT_UNITS } from '../../components/products/MediaUpload';
import PickOrAdd from '../../components/products/PickOrAdd';
import CategoryFields from '../../components/products/CategoryFields';
import useTaxonomy from '../../components/products/useTaxonomy';
import KitBuilder, { rollUp } from '../../components/products/KitBuilder';
import StockBadge from '../../components/products/StockBadge';
import ProductImage from '../../components/products/ProductImage';
import FromInvoicesTab from '../../components/products/FromInvoicesTab';
import { fetchAsDataUrl } from '../../components/products/authedFile';

const fmt = cents => '$' + (cents / 100).toLocaleString('en-NZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const GST_RATE = 0.15;
// The house markup. A new product is priced at cost plus this until somebody
// types a sell price of their own.
const MARKUP_PCT = 30;
const fmtIncGst = cents => fmt(Math.round(cents * (1 + GST_RATE)));

function ProductModal({ product, onSave, onClose, isAdmin }) {
  const [form, setForm] = useState({
    name: product?.name || '',
    description: product?.description || '',
    category: product?.category || '',
    unit: product?.unit || 'each',
    unit_price: product ? (product.unit_price / 100).toFixed(2) : '',
    cost_price: product ? (product.cost_price / 100).toFixed(2) : '',
    // Cost as a % of the sell price (Kyle, 26/12/2026): for something whose
    // price changes job to job, e.g. lawn mowing at $40 or $60. Blank: the
    // real supplier cost above.
    cost_pct_of_sell: product?.cost_pct_of_sell != null ? String(Number(product.cost_pct_of_sell)) : '',
    supplier: product?.supplier || '',
    sku: product?.sku || '',
    quote_description: product?.quote_description || '',
    subcategory_1: product?.subcategory_1 || '',
    subcategory_2: product?.subcategory_2 || '',
    subcategory_3: product?.subcategory_3 || '',
    subcategory_4: product?.subcategory_4 || '',
    // A product whose image is in the bucket comes back as a URL to fetch
    // rather than the bytes. Both work as an <img src>, and posting the URL
    // back on save is read as "unchanged" rather than as a new upload.
    media_base64:    product?.media_url    || product?.media_base64    || '',
    brochure_base64: product?.brochure_url || product?.brochure_base64 || '',
    // material | tool. A tool is held and moved like stock but never charged
    // to a job — it goes out with the crew and comes back.
    stock_kind: product?.stock_kind === 'tool' ? 'tool' : 'material',
    is_active: product?.is_active !== false,
  });
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  // Copying turns this dialog into a new, unsaved product carrying everything
  // the original had. `product` is still here to read from, so saving has to
  // ask whether it is writing back to it or raising a new one.
  const [isCopy, setIsCopy] = useState(false);
  const [copying, setCopying] = useState(false);
  const nameRef = useRef(null);
  // Every category path and supplier already in use, so nothing gets retyped.
  const { picks, paths, error: picksError } = useTaxonomy();
  // Whether the cost being typed includes GST. What is stored is always
  // exclusive; this only says what the number in the box means.
  const [costInclGst, setCostInclGst] = useState(false);
  // The sell price follows the cost at the house markup until somebody types
  // one of their own. An existing product already has a sell price, so editing
  // one never has it rewritten underneath.
  const [sellTouched, setSellTouched] = useState(!!(product && product.unit_price > 0));
  // A kit is a product made of other products. Its two prices are added up from
  // the parts, so the price boxes go read-only while it is on — two sources for
  // one number is how they end up disagreeing.
  const [isKit, setIsKit] = useState((product?.component_count || 0) > 0);
  const [kitLines, setKitLines] = useState([]);
  // What the media fields looked like when the form opened, so save can tell
  // "untouched" from "cleared on purpose".
  const initialMedia = useRef(product?.media_url || product?.media_base64 || '');
  const initialBrochure = useRef(product?.brochure_url || product?.brochure_base64 || '');

  const set = (k, v) => setForm(f => ({ ...f, [k]: v }));

  // Cost in, sell out at + MARKUP_PCT. Recomputed from the whole cost rather
  // than nudged, so typing 16.61 a digit at a time ends up priced off 16.61
  // and not off the 1 it started with.
  function priceFrom(costEx, touched = sellTouched) {
    if (touched || !(costEx > 0)) return;
    setForm(f => ({ ...f, unit_price: (costEx * (1 + MARKUP_PCT / 100)).toFixed(2) }));
  }
  function setCostPrice(v) {
    set('cost_price', v);
    const n = parseFloat(v);
    priceFrom(Number.isFinite(n) && n > 0 ? (costInclGst ? n / (1 + GST_RATE) : n) : 0);
  }
  function setCostGst(incl) {
    setCostInclGst(incl);
    const n = parseFloat(form.cost_price);
    priceFrom(Number.isFinite(n) && n > 0 ? (incl ? n / (1 + GST_RATE) : n) : 0);
  }

  const kitTotals = rollUp(kitLines.map(l => ({ ...l, quantity: parseFloat(l.quantity) || 0 })));
  const kitPriced = isKit && kitLines.length > 0;

  const pctOfSell = (() => {
    const n = parseFloat(form.cost_pct_of_sell);
    return !kitPriced && Number.isFinite(n) && n > 0 && n <= 100 ? n : null;
  })();

  const costExGst = (() => {
    if (kitPriced) return kitTotals.cost / 100;
    if (pctOfSell) return Math.round((parseFloat(form.unit_price) || 0) * pctOfSell) / 100;
    const n = parseFloat(form.cost_price);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return costInclGst ? n / (1 + GST_RATE) : n;
  })();

  const margin = (() => {
    const sell = kitPriced ? kitTotals.sell / 100 : parseFloat(form.unit_price) || 0;
    if (!sell || !costExGst) return null;
    return (((sell - costExGst) / sell) * 100).toFixed(1);
  })();

  async function save(e) {
    e.preventDefault();
    if (!form.name.trim()) return setErr('Name is required');
    setSaving(true); setErr('');
    try {
      // The image and brochure are only sent when they've actually been
      // touched. The server reads an empty value as "remove it", so sending a
      // field the form never knew the value of would delete the file — which
      // is exactly what editing a product from the list used to do, since the
      // list carries no image data to populate the form with.
      // Both prices come from the parts while the kit is pricing. The sell box
      // is read-only and shows the rolled-up figure, but `form.unit_price` still
      // holds whatever was last typed or loaded — so it is sent explicitly
      // rather than left to go stale behind the kit it is meant to describe.
      const payload = { ...form, cost_price: Math.round(costExGst * 100) / 100,
        cost_pct_of_sell: kitPriced ? null : pctOfSell };
      if (kitPriced) payload.unit_price = kitTotals.sell / 100;
      // Always sent once the toggle has been touched: an empty list is how a
      // kit goes back to being an ordinary product.
      if (isKit || (product?.component_count || 0) > 0) {
        payload.components = isKit
          ? kitLines.map(l => ({ component_id: l.component_id, quantity: parseFloat(l.quantity) || 0 }))
          : [];
      }
      if (form.media_base64 === initialMedia.current) delete payload.media_base64;
      if (form.brochure_base64 === initialBrochure.current) delete payload.brochure_base64;
      if (product && !isCopy) {
        const { data } = await api.put(`/products/${product.id}`, payload);
        onSave(data);
      } else {
        const { data } = await api.post('/products', payload);
        onSave(data);
      }
    } catch (e) { setErr(e.response?.data?.error || 'Save failed'); setSaving(false); }
  }

  // Copying the product that's open.
  //
  // Building "the same kit with a different heat pump in it" was retyping the
  // whole thing: every part, every quantity, the labour lines, the category
  // path, the wording. This takes all of that as it stands and turns the open
  // dialog into a new, unsaved product — so the one part that differs can be
  // swapped and the rest left alone. Nothing exists until Save Product.
  async function startCopy() {
    setCopying(true); setErr('');
    try {
      // A kit whose parts haven't arrived yet would copy as an empty kit, so
      // they're fetched here rather than trusted to have loaded.
      if (isKit && kitLines.length === 0 && (product.component_count || 0) > 0) {
        const { data } = await api.get(`/products/${product.id}/components`);
        setKitLines(data);
      }
      // The picture and brochure are held as URLs pointing at the original's
      // stored file. The copy fetches the bytes so it uploads a file of its
      // own — sharing one would mean deleting either product took the other's
      // image with it.
      const [media, brochure] = await Promise.all([
        product.media_url ? fetchAsDataUrl(`/products/${product.id}/media`).catch(() => '') : form.media_base64,
        product.brochure_url ? fetchAsDataUrl(`/products/${product.id}/brochure`).catch(() => '') : form.brochure_base64,
      ]);
      // Both are now genuinely new uploads, so neither counts as "untouched".
      initialMedia.current = null;
      initialBrochure.current = null;
      setForm(f => ({ ...f, name: `${f.name} (copy)`, media_base64: media, brochure_base64: brochure }));
      setIsCopy(true);
      // The name is the first thing to change, so it's selected ready to type over.
      setTimeout(() => { nameRef.current?.focus(); nameRef.current?.select(); }, 0);
    } catch {
      setErr('Could not copy this product. Nothing has been changed.');
      setIsCopy(false);
    } finally { setCopying(false); }
  }

  return (
    <div className={styles.modalOverlay} {...overlayClose(onClose)}>
      <div className={styles.modal}>
        <div className={styles.modalHeader}>
          <h2>{isCopy ? 'Copy Product' : product ? 'Edit Product' : 'Add Product'}</h2>
          <button className={styles.modalClose} onClick={onClose}>✕</button>
        </div>
        <form onSubmit={save} className={styles.modalBody}>
          {err && <div className={styles.formError}>{err}</div>}
          {isCopy && (
            <div className={styles.copyNote}>
              A copy of <strong>{product.name}</strong>, with its parts, quantities and
              wording. Change what differs — usually the name and one part of the kit —
              then save. The original is untouched, and nothing is added to the price
              list until you do.
            </div>
          )}

          <div className={styles.formGrid}>
            <div className={styles.formGroup} style={{ gridColumn: '1/-1' }}>
              <label>Product Name *</label>
              <input ref={nameRef} value={form.name} onChange={e => set('name', e.target.value)} placeholder="e.g. Supply & Install Split System 2.5kW" />
            </div>
            <div className={styles.formGroup} style={{ gridColumn: '1/-1' }}>
              <label>Description</label>
              <textarea rows={2} value={form.description} onChange={e => set('description', e.target.value)} placeholder="The line that appears on the quote, e.g. Paling Fence 1.8m High" />
            </div>
            <div className={styles.formGroup} style={{ gridColumn: '1/-1' }}>
              <label>Quote Description</label>
              <textarea rows={3} value={form.quote_description}
                onChange={e => set('quote_description', e.target.value)}
                placeholder="Wording added to the quote's description box when this product is added" />
              <span style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                Description goes on the line item; this goes in the description box above the lines.
              </span>
            </div>
            {picksError && (
              <div className={styles.formGroup} style={{ gridColumn: '1/-1' }}>
                <div className={styles.formError}>{picksError}</div>
              </div>
            )}
            <CategoryFields values={form} paths={paths} onChange={patch => setForm(f => ({ ...f, ...patch }))} />
            <div className={styles.formGroup}>
              <label>Supplier</label>
              <PickOrAdd value={form.supplier} options={picks.supplier || []}
                onChange={v => set('supplier', v)} addLabel="+ Add Supplier"
                placeholder="e.g. Daikin NZ, Mitsubishi Electric" />
            </div>
            <div className={styles.formGroup}>
              <label>Supplier Code / SKU</label>
              <p className={styles.hint}>
                The supplier’s own code for this item, as printed on their invoice.
                It is what stops the same product arriving twice under two spellings
                of its name, and it is how a price rise on an invoice is matched back
                to this product.
              </p>
              <input value={form.sku} onChange={e => set('sku', e.target.value)}
                placeholder="e.g. 0123456" />
            </div>
            <div className={styles.formGroup}>
              <label>Unit</label>
              <select value={form.unit} onChange={e => set('unit', e.target.value)}>
                {PRODUCT_UNITS.map(u => <option key={u} value={u}>{u}</option>)}
              </select>
            </div>
            {/* What this is, for stock purposes. A material is bought, used up
                and charged to the job; a tool is owned, moves between the
                warehouse, the vans and jobs, and is never charged to anything.
                Two columns of the same question, so it reads as a choice
                rather than a checkbox somebody has to decode. */}
            <div className={styles.formGroup}>
              <label>Stock type</label>
              <div className={styles.gstToggle}>
                {[['material', 'Material'], ['tool', 'Tool']].map(([value, label]) => (
                  <button key={value} type="button"
                    className={`${styles.gstBtn} ${form.stock_kind === value ? styles.gstBtnOn : ''}`}
                    onClick={() => set('stock_kind', value)}>{label}</button>
                ))}
              </div>
              <span style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                {form.stock_kind === 'tool'
                  ? 'Counted and valued apart from stock, on the Tools tab. Goes out to a job and comes back — never charged to it.'
                  : 'Normal stock: used up on a job and charged to it.'}
              </span>
            </div>
            {isAdmin && (
              <div className={styles.formGroup} style={{ gridColumn: '1/-1' }}>
                <label className={styles.kitToggle}>
                  <input type="checkbox" checked={isKit} onChange={e => setIsKit(e.target.checked)} />
                  <span>Make BOM Kit</span>
                  <em>Build this product from others on the price list and price it from them</em>
                </label>
                {isKit && (
                  <KitBuilder productId={isCopy ? undefined : product?.id} value={kitLines}
                    onChange={setKitLines} isAdmin={isAdmin} />
                )}
              </div>
            )}
            <div className={styles.formGroup}>
              <label>Sell Price excl. GST</label>
              <input type="number" min="0" step="0.01"
                value={kitPriced ? (kitTotals.sell / 100).toFixed(2) : form.unit_price}
                readOnly={kitPriced}
                title={kitPriced ? 'Added up from the kit above' : undefined}
                onChange={e => { setSellTouched(true); set('unit_price', e.target.value); }} placeholder="0.00" />
              {kitPriced && <span className={styles.kitHint}>Added up from the kit above</span>}
              {!kitPriced && !sellTouched && costExGst > 0 && (
                <span className={styles.kitHint}>Cost + {MARKUP_PCT}% until you type one.</span>
              )}
              {!kitPriced && sellTouched && costExGst > 0 && (
                <span className={styles.kitHint}>
                  Typed in.{' '}
                  <button type="button" className={styles.linkBtn}
                    onClick={() => { setSellTouched(false); priceFrom(costExGst, false); }}>
                    Use cost + {MARKUP_PCT}%
                  </button>
                </span>
              )}
            </div>
            {isAdmin && (
              <div className={styles.formGroup}>
                <label>Cost Price</label>
                <div className={styles.gstToggle}>
                  {[[false, 'Excl. GST'], [true, 'Incl. GST']].map(([incl, label]) => (
                    <button key={label} type="button"
                      className={`${styles.gstBtn} ${costInclGst === incl ? styles.gstBtnOn : ''}`}
                      onClick={() => setCostGst(incl)}>{label}</button>
                  ))}
                  <input type="number" min="0" step="0.01"
                    value={kitPriced ? (kitTotals.cost / 100).toFixed(2) : pctOfSell ? costExGst.toFixed(2) : form.cost_price}
                    readOnly={kitPriced || !!pctOfSell}
                    onChange={e => setCostPrice(e.target.value)} placeholder="0.00" />
                </div>
                <span style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                  {kitPriced
                    ? <>Added up from the kit above.</>
                    : pctOfSell
                    ? <>{pctOfSell}% of the sell price. On a job or quote it follows the price charged.</>
                    : costInclGst
                    ? <>Stored as <strong>${costExGst.toFixed(2)}</strong> excl. GST.</>
                    : <>Switch to Incl. GST to type the figure straight off a supplier invoice.</>}
                </span>
              </div>
            )}
            {isAdmin && !kitPriced && (
              <div className={styles.formGroup}>
                <label>Cost as % of sell <span style={{ fontWeight: 400, color: '#64748b' }}>(optional)</span></label>
                <input type="number" min="0" max="100" step="0.1" value={form.cost_pct_of_sell}
                  onChange={e => set('cost_pct_of_sell', e.target.value)} placeholder="e.g. 60" />
                <span style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                  For something sold at a price that changes job to job, like lawn mowing at $40 or $60: the cost
                  is this % of what the job charges. Leave blank to use the real supplier cost.
                </span>
              </div>
            )}
            {isAdmin && (
              <div className={styles.formGroup} style={{ display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', paddingBottom: 2 }}>
                {margin !== null && (
                  <div className={styles.marginBadge}>
                    Margin: <strong>{margin}%</strong>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className={styles.formGroup}>
            <label>Product Image <span style={{ fontWeight: 400, color: '#64748b' }}>(thumbnail shown on quotes)</span></label>
            <ImageUpload value={form.media_base64} onChange={v => set('media_base64', v)} />
          </div>

          <div className={styles.formGroup}>
            <label>Product Brochure <span style={{ fontWeight: 400, color: '#64748b' }}>(full page appended to quote PDF — JPG / PNG)</span></label>
            <BrochureUpload value={form.brochure_base64} onChange={v => set('brochure_base64', v)} />
          </div>

          <div className={styles.formGroup} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <input type="checkbox" id="is_active" checked={form.is_active} onChange={e => set('is_active', e.target.checked)} />
            <label htmlFor="is_active" style={{ marginBottom: 0 }}>Active (shows in search)</label>
          </div>

          <div className={styles.modalFooter}>
            {product && !isCopy && isAdmin && (
              <button type="button" className={styles.btnCopy} onClick={startCopy} disabled={copying}
                title="Start a new product from this one, parts and all">
                {copying ? 'Copying…' : '⧉ Copy Product'}
              </button>
            )}
            <button type="button" className={styles.btnSecondary} onClick={onClose}>Cancel</button>
            <button type="submit" className={styles.btnPrimary} disabled={saving}>
              {saving ? 'Saving…' : isCopy ? 'Save Copy' : 'Save Product'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function ImportModal({ onDone, onClose }) {
  const [tab, setTab] = useState('zip'); // 'zip' | 'csv'
  const [csv, setCsv] = useState('');
  const [zipFile, setZipFile] = useState(null);
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);
  const csvRef = useRef();
  const zipRef = useRef();

  function loadCsv(e) {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = ev => setCsv(ev.target.result);
    reader.readAsText(file);
  }

  async function doImport() {
    setLoading(true); setResult(null);
    try {
      if (tab === 'zip') {
        const fd = new FormData();
        fd.append('file', zipFile);
        const { data } = await api.post('/products/import-zip', fd, { headers: { 'Content-Type': 'multipart/form-data' } });
        setResult(data);
        if (data.imported > 0 || data.updated > 0) onDone();
      } else {
        const { data } = await api.post('/products/import', { csv });
        setResult(data);
        if (data.imported > 0 || data.updated > 0) onDone();
      }
    } catch (e) { setResult({ imported: 0, errors: [e.response?.data?.error || 'Import failed'] }); }
    setLoading(false);
  }

  const canImport = tab === 'zip' ? !!zipFile : !!csv;

  return (
    <div className={styles.modalOverlay} {...overlayClose(onClose)}>
      <div className={styles.modal}>
        <div className={styles.modalHeader}>
          <h2>Import Products</h2>
          <button className={styles.modalClose} onClick={onClose}>✕</button>
        </div>
        <div className={styles.modalBody}>
          {/* Tab switcher */}
          <div className={styles.importTabs}>
            <button className={`${styles.importTab} ${tab === 'zip' ? styles.importTabActive : ''}`} onClick={() => { setTab('zip'); setResult(null); }}>
              📦 ZIP with Images
            </button>
            <button className={`${styles.importTab} ${tab === 'csv' ? styles.importTabActive : ''}`} onClick={() => { setTab('csv'); setResult(null); }}>
              📄 CSV only
            </button>
            <button className={`${styles.importTab} ${tab === 'invoices' ? styles.importTabActive : ''}`} onClick={() => { setTab('invoices'); setResult(null); }}>
              🧾 From our invoices
            </button>
          </div>

          {tab === 'invoices' ? (
            <FromInvoicesTab onDone={onDone} />
          ) : tab === 'zip' ? (
            <>
              <div className={styles.importNote}>
                <p>Create a <strong>.zip</strong> file containing:</p>
                <ul style={{ marginTop: 6, paddingLeft: 20, lineHeight: 1.8 }}>
                  <li>A file called <code>products.csv</code> with columns:<br />
                    <code>name, description, category, supplier, unit, unit_price, cost_price, image, brochure</code></li>
                  <li>Your product images (JPG/PNG) and brochures (PDF/JPG/PNG) in the same ZIP</li>
                  <li>The <code>image</code> column should match the thumbnail filename, e.g. <code>daikin-25kw.jpg</code></li>
                  <li>The <code>brochure</code> column should match the brochure filename, e.g. <code>daikin-25kw-brochure.pdf</code></li>
                </ul>
              </div>
              <div className={styles.formGroup}>
                <label>Upload ZIP file (max 50MB)</label>
                <input type="file" accept=".zip,application/zip" ref={zipRef}
                  onChange={e => { setZipFile(e.target.files[0] || null); setResult(null); }} />
              </div>
              {zipFile && <p className={styles.importNote}>Ready: <strong>{zipFile.name}</strong> ({(zipFile.size / 1024 / 1024).toFixed(1)} MB)</p>}
            </>
          ) : (
            <>
              <p className={styles.importNote}>
                CSV columns: <code>name</code>, <code>description</code>, <code>category</code>, <code>supplier</code>, <code>unit</code>, <code>unit_price</code>, <code>cost_price</code> (dollar values excl. GST). No images.
              </p>
              <div className={styles.formGroup}>
                <label>Upload CSV file</label>
                <input type="file" accept=".csv,text/csv" ref={csvRef} onChange={loadCsv} />
              </div>
              {csv && (
                <div className={styles.formGroup}>
                  <label>Preview ({csv.split('\n').filter(Boolean).length - 1} rows)</label>
                  <textarea readOnly rows={5} value={csv} className={styles.csvPreview} />
                </div>
              )}
            </>
          )}

          {result && (
            <div className={result.errors?.length ? styles.formError : styles.formSuccess}>
              ✓ {result.imported} added
              {result.updated > 0 && ` · ${result.updated} updated`}
              {result.imagesFound !== undefined && ` · ${result.imagesFound} file${result.imagesFound !== 1 ? 's' : ''} found`}
              {result.errors?.length > 0 && <div style={{ marginTop: 4 }}>{result.errors.slice(0,5).join(', ')}</div>}
              {result.updated > 0 && (
                <div style={{ marginTop: 4, fontWeight: 400 }}>
                  Matched on product name — prices and any images or brochures in this
                  upload were applied to the existing products.
                </div>
              )}
            </div>
          )}

          <div className={styles.modalFooter}>
            <button className={styles.btnSecondary} onClick={onClose}>Close</button>
            {/* The invoices tab imports from its own button, after showing
                what it is about to do — a generic Import beside it would be a
                second way to start the same thing, skipping the preview. */}
            {tab !== 'invoices' && (
              <button className={styles.btnPrimary} disabled={!canImport || loading} onClick={doImport}>
                {loading ? 'Importing…' : 'Import'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function exportCsv(products) {
  const headers = ['name', 'description', 'category', 'supplier', 'unit', 'unit_price', 'cost_price', 'is_active'];
  const escape = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows = products.map(p => [
    escape(p.name), escape(p.description), escape(p.category), escape(p.supplier),
    escape(p.unit), escape((p.unit_price / 100).toFixed(2)), escape((p.cost_price / 100).toFixed(2)),
    escape(p.is_active ? 'yes' : 'no'),
  ].join(','));
  const csv = [headers.join(','), ...rows].join('\n');
  const blob = new Blob([csv], { type: 'text/csv' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = 'dekker-price-list.csv'; a.click();
  URL.revokeObjectURL(url);
}

export default function ProductList() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const isSales = user?.role === 'sales';
  const [products, setProducts] = useState([]);
  const [categories, setCategories] = useState([]);
  // The list deliberately carries no image data, so the full record is fetched
  // before editing — otherwise the form opens with an empty image box and the
  // existing picture isn't visible to keep or remove.
  async function openEditor(p) {
    try {
      const { data } = await api.get(`/products/${p.id}`);
      setEditing(data);
    } catch {
      setEditing(p);
    }
  }

  // Which tab is showing lives in the address, like the folder the browser is
  // in, so Back walks the same trail the user walked: out of Manage, back into
  // Browse where they left it, then up a folder at a time.
  const [searchParams, setSearchParams] = useSearchParams();
  const view = searchParams.get('tab') === 'Manage' ? 'Manage' : 'Browse';
  const setView = v => {
    const params = new URLSearchParams(searchParams);
    if (v === 'Manage') params.set('tab', 'Manage'); else params.delete('tab');
    setSearchParams(params);
  };
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [loading, setLoading] = useState(true);
  const [prodPage, setProdPage] = useState(1);
  const PROD_PAGE_SIZE = 20;
  const [editing, setEditing] = useState(null);
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  const [showInactive, setShowInactive] = useState(false);
  const [lightbox, setLightbox] = useState(null);
  const [selected, setSelected] = useState(new Set());
  const [deleting, setDeleting] = useState(false);

  async function load() {
    setLoading(true);
    try {
      const params = {};
      if (search) params.search = search;
      if (category) params.category = category;
      if (showInactive) params.active = 'false';
      const [pRes, cRes] = await Promise.all([
        api.get('/products', { params }),
        api.get('/products/categories'),
      ]);
      setProducts(pRes.data);
      setCategories(cRes.data);
    } finally { setLoading(false); }
  }

  useEffect(() => { setProdPage(1); load(); }, [search, category, showInactive]);

  async function deleteProduct(p) {
    if (!confirm(`Delete "${p.name}"?`)) return;
    await api.delete(`/products/${p.id}`);
    setProducts(ps => ps.filter(x => x.id !== p.id));
    setSelected(s => { const n = new Set(s); n.delete(p.id); return n; });
  }

  async function deleteSelected() {
    const count = selected.size;
    const all = count === products.length;
    const msg = all
      ? `Delete ALL ${count} products? This cannot be undone.`
      : `Delete ${count} selected product${count !== 1 ? 's' : ''}? This cannot be undone.`;
    if (!confirm(msg)) return;
    setDeleting(true);
    try {
      await Promise.all([...selected].map(id => api.delete(`/products/${id}`)));
      setProducts(ps => ps.filter(p => !selected.has(p.id)));
      setSelected(new Set());
    } finally { setDeleting(false); }
  }

  function toggleSelect(id) {
    setSelected(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  }

  function toggleSelectAll() {
    if (selected.size === products.length) {
      setSelected(new Set());
    } else {
      setSelected(new Set(products.map(p => p.id)));
    }
  }

  function onSaved(p) {
    setProducts(ps => {
      const idx = ps.findIndex(x => x.id === p.id);
      if (idx > -1) { const n = [...ps]; n[idx] = p; return n; }
      return [p, ...ps];
    });
    setEditing(null); setAdding(false);
  }

  const pagedProducts = products.slice((prodPage - 1) * PROD_PAGE_SIZE, prodPage * PROD_PAGE_SIZE);
  const prodTotalPages = Math.ceil(products.length / PROD_PAGE_SIZE);

  const grouped = pagedProducts.reduce((acc, p) => {
    const cat = p.category || 'Uncategorised';
    if (!acc[cat]) acc[cat] = [];
    acc[cat].push(p);
    return acc;
  }, {});

  const allSelected = products.length > 0 && selected.size === products.length;
  const someSelected = selected.size > 0 && !allSelected;

  return (
    <div className={styles.page}>
      <div className={styles.pageHeader}>
        <div>
          <h1 className={styles.pageTitle}>Price List</h1>
          <p className={styles.pageSubtitle}>{products.length} product{products.length !== 1 ? 's' : ''}</p>
        </div>
        <div className={styles.headerActions}>
          {/* Browse is the default — the table is for editing, not for finding
              something to quote. */}
          <div style={{ display: 'flex', border: '1px solid var(--color-border)', borderRadius: 6, overflow: 'hidden', marginRight: 4 }}>
            {['Browse', 'Manage'].map(v => (
              <button key={v} onClick={() => setView(v)}
                style={{
                  padding: '8px 16px', fontSize: 13.5, fontWeight: 600, cursor: 'pointer', border: 'none',
                  background: view === v ? 'var(--color-primary)' : 'var(--color-surface)',
                  color: view === v ? '#fff' : 'var(--color-text)',
                }}>{v}</button>
            ))}
          </div>
          {isAdmin && <button className={styles.btnSecondary} onClick={() => exportCsv(products)}>⬇ Export CSV</button>}
          {isAdmin && <button className={styles.btnSecondary} onClick={() => setImporting(true)}>⬆ Import</button>}
          {isAdmin && <button className={styles.btnPrimary} onClick={() => setAdding(true)}>+ Add Product</button>}
        </div>
      </div>

      {view === 'Browse' && <PriceListBrowser inUrl />}

      {view === 'Manage' && <>
      {selected.size > 0 && (
        <div className={styles.bulkBar}>
          <span className={styles.bulkCount}>{selected.size} selected</span>
          <button className={styles.btnSelectAll} onClick={toggleSelectAll}>
            {allSelected ? 'Deselect all' : `Select all ${products.length}`}
          </button>
          {mayDelete(user) && (
            <button className={styles.btnDeleteSelected} onClick={deleteSelected} disabled={deleting}>
              {deleting ? 'Deleting…' : `🗑 Delete ${selected.size === products.length ? 'all' : selected.size}`}
            </button>
          )}
        </div>
      )}

      <div className={styles.filters}>
        <input className={styles.searchInput} placeholder="Search products…" value={search}
          onChange={e => setSearch(e.target.value)} />
        <select className={styles.filterSelect} value={category} onChange={e => setCategory(e.target.value)}>
          <option value="">All categories</option>
          {categories.map(c => <option key={c} value={c}>{c}</option>)}
        </select>
        <label className={styles.checkLabel}>
          <input type="checkbox" checked={showInactive} onChange={e => setShowInactive(e.target.checked)} />
          Show inactive
        </label>
      </div>

      {loading ? (
        <div className={styles.loading}>Loading…</div>
      ) : products.length === 0 ? (
        <div className={styles.empty}>
          {search || category ? 'No products match your search.' : 'No products yet — add your first product or import from CSV.'}
        </div>
      ) : (
        Object.entries(grouped).sort(([a], [b]) => a.localeCompare(b)).map(([cat, items]) => (
          <div key={cat} className={styles.categoryGroup}>
            <div className={styles.categoryHeader}>{cat}</div>
            <div className={styles.table}>
              <div className={styles.tableHeader}>
                <input type="checkbox" checked={items.every(p => selected.has(p.id))}
                  ref={el => { if (el) el.indeterminate = items.some(p => selected.has(p.id)) && !items.every(p => selected.has(p.id)); }}
                  onChange={() => {
                    const allCatSelected = items.every(p => selected.has(p.id));
                    setSelected(s => {
                      const n = new Set(s);
                      items.forEach(p => allCatSelected ? n.delete(p.id) : n.add(p.id));
                      return n;
                    });
                  }} />
                <span></span>
                <span>Product</span>
                {!isSales && <span>Supplier</span>}
                <span>Unit</span>
                {isAdmin && <span style={{ textAlign: 'right' }}>Cost</span>}
                <span style={{ textAlign: 'right' }}>Sell (inc GST)</span>
                {isAdmin && <span style={{ textAlign: 'right' }}>Margin</span>}
                <span></span>
              </div>
              {items.map(p => {
                const margin = p.unit_price && p.cost_price
                  ? (((p.unit_price - p.cost_price) / p.unit_price) * 100).toFixed(1)
                  : null;
                return (
                  <div key={p.id} className={`${styles.tableRow} ${!p.is_active ? styles.inactive : ''} ${selected.has(p.id) ? styles.rowSelected : ''}`}>
                    <input type="checkbox" checked={selected.has(p.id)} onChange={() => toggleSelect(p.id)} onClick={e => e.stopPropagation()} />
                    <div className={styles.thumbCell}>
                      {/* has_image, not the bytes: the list endpoint leaves
                          the picture out on purpose, because a price list of
                          thousands cannot carry an image apiece. The row asks
                          for its own thumbnail, which is cached per page. */}
                      {p.has_image
                        ? <ProductImage productId={p.id} alt="" className={styles.thumb}
                            onClick={() => setLightbox(p)}
                            fallback={<div className={styles.thumbPlaceholder}>📦</div>} />
                        : <div className={styles.thumbPlaceholder}>📦</div>
                      }
                    </div>
                    <div>
                      <div className={styles.productName}>
                        {p.name}{' '}
                        {/* A tool is priced and listed like anything else, so
                            without this the only way to tell is to open it. */}
                        {p.stock_kind === 'tool' && <span className={styles.toolBadge}>Tool</span>}
                        {/* Held already, so it does not have to be ordered.
                            Beside the name rather than in a column of its
                            own: the row's columns differ by who is looking,
                            and most of the price list holds none of this. */}
                        <StockBadge quantity={p.stock_on_hand} unit={p.unit} />
                        {!p.is_active && <span className={styles.inactiveBadge}>Inactive</span>}
                      </div>
                      {p.description && <div className={styles.productDesc}>{p.description}</div>}
                    </div>
                    {!isSales && <div className={styles.supplierCol}>{p.supplier || <span className={styles.muted}>—</span>}</div>}
                    <div>{p.unit}</div>
                    {isAdmin && (
                      <div style={{ textAlign: 'right', color: 'var(--color-text-muted)' }}>
                        {p.cost_price ? fmt(p.cost_price) : <span className={styles.muted}>—</span>}
                      </div>
                    )}
                    <div style={{ textAlign: 'right', fontWeight: 600 }}>{fmtIncGst(p.unit_price)}</div>
                    {isAdmin && (
                      <div style={{ textAlign: 'right' }}>
                        {margin !== null
                          ? <span className={parseFloat(margin) >= 30 ? styles.marginGood : styles.marginLow}>{margin}%</span>
                          : <span className={styles.muted}>—</span>
                        }
                      </div>
                    )}
                    {isAdmin && (
                      <div className={styles.rowActions}>
                        <button className={styles.btnIcon} onClick={() => openEditor(p)} title="Edit">✏</button>
                        {mayDelete(user) && (
                          <button className={styles.btnIcon} onClick={() => deleteProduct(p)} title="Delete">🗑</button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        ))
      )}

      {prodTotalPages > 1 && (
        <div className={styles.pagination}>
          <button className={styles.pageBtn} disabled={prodPage === 1} onClick={() => setProdPage(p => p - 1)}>← Prev</button>
          <span className={styles.pageInfo}>Page {prodPage} of {prodTotalPages} ({products.length} products)</span>
          <button className={styles.pageBtn} disabled={prodPage === prodTotalPages} onClick={() => setProdPage(p => p + 1)}>Next →</button>
        </div>
      )}
      </>}

      {(adding || editing) && (
        <ProductModal product={editing} onSave={onSaved} onClose={() => { setAdding(false); setEditing(null); }} isAdmin={isAdmin} />
      )}
      {importing && <ImportModal onDone={load} onClose={() => setImporting(false)} />}

      {/* The product, not a URL — the full picture is fetched by id the same
          way the thumbnail is, rather than being held in the row. */}
      {lightbox && (
        <div className={styles.lightbox} onClick={() => setLightbox(null)}>
          <ProductImage productId={lightbox.id} size="full" alt={lightbox.name}
            className={styles.lightboxImg} />
          <button className={styles.lightboxClose}>✕</button>
        </div>
      )}
    </div>
  );
}
