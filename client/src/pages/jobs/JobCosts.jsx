import { useState, useEffect, useRef } from 'react';
import api from '../../lib/api';
import ScanFlow from '../stock/ScanFlow';
import CostDocuments from './CostDocuments';
import { isAdmin, canSeeCosts } from '../../lib/permissions';
import styles from './Jobs.module.css';

const GST_RATE = 0.15;

export default function JobCosts({ jobId, user, readonly, onBillCosts }) {
  const [costs, setCosts] = useState([]);
  const [scans, setScans] = useState([]);
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [scanResults, setScanResults] = useState(null);
  const [scanMeta, setScanMeta] = useState(null);   // supplier/date/type read off the document
  const [scanImageUrl, setScanImageUrl] = useState(null);
  const [gstTreatment, setGstTreatment] = useState('exclusive');
  const [scanError, setScanError] = useState('');
  const [adding, setAdding] = useState(false);
  const [lightbox, setLightbox] = useState(null);
  // false, or the mode the stock panel was opened in — only 'take' now, but
  // ScanFlow still takes a mode and the older ones are used elsewhere.
  const [scanningStock, setScanningStock] = useState(false);
  // Choosing which of the job's lines to send back to stock.
  const [removing, setRemoving] = useState(false);
  const [stockLocations, setStockLocations] = useState([]);
  const [returnPlacesLoading, setReturnPlacesLoading] = useState(false);
  const [suppliers, setSuppliers] = useState([]);
  // A cost line being sent back to stock: bought for the job, never used on it.
  const [returning, setReturning] = useState(null);
  const [returnQty, setReturnQty] = useState('');
  const [returnTo, setReturnTo] = useState('');
  const [returnError, setReturnError] = useState('');
  const [returnNeedsProduct, setReturnNeedsProduct] = useState(false);
  const [returnBusy, setReturnBusy] = useState(false);
  const fileRef = useRef();
  // Blob URLs have to be revoked by hand or they leak for the life of the tab
  const docUrls = useRef({});

  // Correcting a cost line changes what the job's margin is worked out from, so
  // it stays with admin — the same rule the server enforces.
  const canEdit = !readonly && isAdmin(user?.role);

  // What was bought for this job is everybody's business; what it cost is not.
  // The server leaves the figures out for anybody without this, so the page
  // shows the lines and the quantities and no empty money columns.
  const showMoney = canSeeCosts(user);

  useEffect(() => { load(); }, [jobId]);

  // The names already in use, so a supplier gets picked rather than typed a
  // third way. Only asked for by somebody who can type into the field it
  // fills: the list lives in Operating Costs, which is admin-only, and there
  // is nothing to suggest to a reader. A failure here just means no
  // suggestions.
  useEffect(() => {
    if (!canEdit) return;
    api.get('/costs/suppliers').then(r => setSuppliers(r.data || [])).catch(() => {});
  }, [canEdit]);

  useEffect(() => () => {
    Object.values(docUrls.current).forEach(URL.revokeObjectURL);
    docUrls.current = {};
  }, []);

  // The document endpoint needs the auth header, so it can't be used as a plain
  // <img>/<iframe> src — fetch through the API client and hand over a blob URL.
  // Fetched once per document and kept, so hiding and showing it again is free.
  async function fetchDoc(scanId) {
    if (docUrls.current[scanId]) return docUrls.current[scanId];
    const res = await api.get(`/jobs/${jobId}/cost-scans/${scanId}/document`, { responseType: 'blob' });
    const url = URL.createObjectURL(res.data);
    docUrls.current[scanId] = url;
    return url;
  }

  async function load() {
    setLoading(true);
    try {
      const [costsRes, scansRes] = await Promise.all([
        api.get(`/jobs/${jobId}/costs`),
        api.get(`/jobs/${jobId}/cost-scans`),
      ]);
      setCosts(costsRes.data);
      setScans(scansRes.data);
    } finally { setLoading(false); }
  }

  function onScanDeleted(scanId) {
    const url = docUrls.current[scanId];
    if (url) { URL.revokeObjectURL(url); delete docUrls.current[scanId]; }
    setScans(s => s.filter(x => x.id !== scanId));
    setCosts(c => c.filter(x => x.scan_id !== scanId));
  }

  // Somewhere to put stock, fetched when something needs it rather than on
  // every visit to the Costs tab.
  //
  // One way in for everything that asks, because there used to be two and the
  // third thing that needed them had neither: the Send back to stock dialog
  // read the list without ever loading it, so unless a scan had been opened
  // first in the same visit, its dropdown was empty and its button stayed
  // greyed out. Hands back the list as well as storing it — a caller cannot
  // read state it has only just set.
  async function ensureLocations() {
    const { data } = await api.get('/stock/locations');
    setStockLocations(data);
    return data;
  }

  // `mode` is 'take' (off a van or the warehouse, onto this job) or 'put'
  // (back into one). Held in the same state as the panel, so what opened it is
  // what it does.
  async function openStockScan(mode) {
    try {
      // The warehouse is always there, so this only fails when nothing is —
      // and unlike before, a business with no vans can still count its
      // warehouse rather than being turned away.
      const places = await ensureLocations();
      if (places.length === 0) {
        alert('No stock locations have been set up yet. Add one under Reports → Stock first.');
        return;
      }
      setScanningStock(mode);
    } catch {
      alert('Could not load stock locations');
    }
  }

  async function handleScanFile(e) {
    const file = e.target.files[0];
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) { setScanError('File must be under 10MB'); return; }
    setScanning(true); setScanError(''); setScanResults(null); setScanMeta(null); setScanImageUrl(null);
    const reader = new FileReader();
    reader.onload = async (ev) => {
      const dataUrl = ev.target.result;
      setScanImageUrl(dataUrl);
      try {
        const { data } = await api.post('/scan/invoice', {
          filename: file.name, mime_type: file.type, data_base64: dataUrl,
        });
        if (data.items.length === 0) {
          setScanError('No line items found in this document. Try a clearer image.');
        } else {
          setScanResults(data.items.map(i => ({ ...i, selected: true })));
          setGstTreatment(data.gst_treatment || 'exclusive');
          setScanMeta({
            supplier: data.supplier || '',
            // What the scan itself produced, kept so a correction can be
            // remembered against it, and the GST number that identifies the
            // supplier on every document they ever send.
            read_as: data.supplier || '',
            supplier_gst_number: data.supplier_gst_number || '',
            supplier_recognised: !!data.supplier_recognised,
            invoice_number: data.invoice_number || '',
            invoice_date: data.invoice_date || '',
            due_date: data.due_date || '',
            document_type: data.document_type === 'credit_note' ? 'credit_note' : 'invoice',
            is_credit_note: !!data.is_credit_note,
            sign_corrected: !!data.sign_corrected,
            // The totals printed on it: the bill goes to Xero by itself once
            // its lines add up to them.
            document_total: data.document_total ?? null,
            total_incl_gst: data.total_incl_gst ?? null,
          });
        }
      } catch (err) {
        setScanError(err.response?.data?.error || 'Scan failed');
      } finally { setScanning(false); }
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  }

  function discardScan() {
    setScanResults(null); setScanMeta(null); setScanImageUrl(null);
  }

  async function handleAddToJob() {
    const selected = scanResults.filter(i => i.selected);
    if (!selected.length) return;
    setAdding(true);
    try {
      await api.post(`/jobs/${jobId}/costs`, {
        items: selected.map(i => ({
          description: i.description,
          quantity: i.quantity,
          unit_price: parseFloat(i.unit_price) || 0,
        })),
        document_base64: scanImageUrl,
        mime_type: scanImageUrl?.match(/^data:([^;]+)/)?.[1] || 'image/jpeg',
        gst_treatment: gstTreatment,
        // Stored against the document so the Costs tab can group by invoice and
        // say which supplier and which date each cost came from.
        supplier: scanMeta?.supplier || null,
        invoice_number: scanMeta?.invoice_number || null,
        invoice_date: scanMeta?.invoice_date || null,
        due_date: scanMeta?.due_date || null,
        document_type: scanMeta?.document_type || 'invoice',
        supplier_gst_number: scanMeta?.supplier_gst_number || null,
        supplier_read_as: scanMeta?.read_as || null,
        document_total: scanMeta?.document_total ?? null,
        total_incl_gst: scanMeta?.total_incl_gst ?? null,
      });
      await load();
      discardScan();
    } finally { setAdding(false); }
  }

  // What the job cost, split the way the money was actually spent: other
  // people's labour on one side, what we bought on the other. One figure for
  // both hides the question anybody is asking when they open this tab.
  const sumOf = rows => rows.reduce((s, i) => s + (i.unit_price / 100) * i.quantity, 0);
  const subbieCosts = costs.filter(c => c.cost_kind === 'subcontractor');
  const materialCosts = costs.filter(c => c.cost_kind !== 'subcontractor');
  const totalExGst = sumOf(costs);
  const totalIncGst = totalExGst * (1 + GST_RATE);

  const scanPreviewExGst = scanResults
    ? scanResults.filter(i => i.selected).reduce((s, i) => s + (parseFloat(i.unit_price) || 0) * (i.quantity || 1), 0)
    : 0;
  const scanPreviewIncGst = scanPreviewExGst * (1 + GST_RATE);

  if (loading) return <div className={styles.emptySmall}>Loading…</div>;

  // Removing needs somewhere to put it, and the locations may not have been
  // fetched yet if nobody has pressed Add this visit.
  async function openRemove() {
    try {
      const places = await ensureLocations();
      if (places.length === 0) {
        alert('No stock locations have been set up yet. Add one under Reports → Stock first.');
        return;
      }
      setRemoving(true);
    } catch {
      alert('Could not load the stock locations');
    }
  }

  // Sending a line back needs somewhere to send it, so the places are loaded
  // with the dialog rather than assumed to be there already. The panel opens
  // straight away and fills its dropdown a moment later, because waiting on a
  // request before anything appears reads as a button that does nothing.
  async function startReturn(cost) {
    setReturning(cost);
    setReturnQty(String(cost.quantity));
    setReturnTo('');
    setReturnError('');
    setReturnNeedsProduct(false);
    setReturnPlacesLoading(true);
    try {
      const places = await ensureLocations();
      if (places.length === 0) {
        setReturnError('No stock locations have been set up yet. Add a van or the warehouse under Reports → Stock first.');
        return;
      }
      setReturnTo(places[0].id);
    } catch {
      setReturnError('Could not load the vans and the warehouse. Try again in a moment.');
    } finally {
      setReturnPlacesLoading(false);
    }
  }

  // Sends it back. The quantity is what was not used on the job, so the job
  // stops being charged for it and the van or the warehouse is credited.
  async function sendBack({ createProduct = false } = {}) {
    setReturnBusy(true); setReturnError('');
    try {
      await api.post('/stock/return-from-job', {
        cost_id: returning.id,
        to_location_id: returnTo,
        quantity: parseFloat(returnQty) || 0,
        create_product: createProduct,
      });
      setReturning(null);
      await load();
    } catch (err) {
      setReturnError(err.response?.data?.error || 'Could not send that back');
      // Not on the price list: offering to add it is better than a dead end,
      // since during a stock take that is most of what is being found.
      setReturnNeedsProduct(Boolean(err.response?.data?.needs_product));
    } finally { setReturnBusy(false); }
  }

  return (
    <div>
      {returning && (
        <div className={styles.overlay} onMouseDown={e => {
          if (e.target === e.currentTarget && !returnBusy) setReturning(null);
        }}>
          <div className={styles.returnPanel}>
            <h3>Send back to stock</h3>
            <p className={styles.scanHintText}>
              <strong>{returning.description}</strong> — charged to this job but not used on it.
              The job stops being charged for what goes back.
            </p>
            <div className={styles.returnFields}>
              <label>
                How many
                <input type="number" min="0.01" step="0.01" max={returning.quantity}
                  value={returnQty} onChange={e => setReturnQty(e.target.value)} />
                <span className={styles.scanHintText}>of {returning.quantity} on this line</span>
              </label>
              <label>
                Back to
                {/* An empty dropdown is a dead end nobody can read. While the
                    places are coming it says so, and if there are none it says
                    that instead of sitting there blank. */}
                <select value={returnTo} disabled={!stockLocations.length}
                  onChange={e => setReturnTo(e.target.value)}>
                  {!stockLocations.length && (
                    <option value="">
                      {returnPlacesLoading ? 'Loading…' : 'Nowhere set up yet'}
                    </option>
                  )}
                  {stockLocations.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
                </select>
              </label>
            </div>
            {returnError && <div className={styles.scanError}>{returnError}</div>}
            <div className={styles.returnActions}>
              <button className={styles.btnSmall} disabled={returnBusy}
                onClick={() => setReturning(null)}>Cancel</button>
              {returnNeedsProduct ? (
                <button className={styles.btnPrimary} disabled={returnBusy}
                  onClick={() => sendBack({ createProduct: true })}>
                  Add it to the price list and send it back
                </button>
              ) : (
                <button className={styles.btnPrimary} disabled={returnBusy || !returnTo}
                  onClick={() => sendBack()}>
                  {returnBusy ? 'Sending…' : 'Send it back'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Costs grouped under the supplier document each line came off */}
      {costs.length > 0 && (
        <>
          {/* Two headings, each adding up only its own. Shown whenever there
              is anything under either — a job with no sub-contractor on it
              gets the plain Materials list it always had, not an empty
              heading telling it so. */}
          {[
            ['subcontractor', 'Sub-Contractor Costs', subbieCosts,
              'Work done by somebody else on this job. Their lines never go on the price list.'],
            ['material', 'Materials', materialCosts,
              'What was bought for this job — invoices, receipts, and stock off a van.'],
          ].filter(([, , rows]) => rows.length > 0).map(([key, heading, rows, blurb]) => (
            <div key={key} className={styles.costsSection}>
              <div className={styles.costsSectionHead}>
                <h4 className={styles.costsSectionTitle}>{heading}</h4>
                <span className={styles.costsSectionHint}>{blurb}</span>
              </div>
              <CostDocuments
                jobId={jobId}
                costs={rows}
                scans={scans}
                canEdit={canEdit}
                showMoney={showMoney}
                onChanged={load}
                onScanDeleted={onScanDeleted}
                onReturn={canEdit ? startReturn : null}
                fetchDoc={fetchDoc}
              />
              {showMoney ? (
                <div className={styles.costsSectionTotal}>
                  <span>{heading}</span>
                  <span className={styles.costsTotalExGst}>${sumOf(rows).toFixed(2)} ex-GST</span>
                  <span className={styles.costsTotalIncGst}>
                    ${(sumOf(rows) * (1 + GST_RATE)).toFixed(2)} inc-GST
                  </span>
                </div>
              ) : (
                <div className={styles.costsSectionTotal}>
                  <span>{heading}</span>
                  <span className={styles.costsTotalExGst}>
                    {rows.length} line{rows.length === 1 ? '' : 's'}
                  </span>
                </div>
              )}
            </div>
          ))}

          {showMoney && (
            <div className={styles.costsGrandTotal}>
              <span>Total costs on this job</span>
              <span className={styles.costsTotalExGst}>${totalExGst.toFixed(2)} ex-GST</span>
              <span className={styles.costsTotalIncGst}>${totalIncGst.toFixed(2)} inc-GST</span>
            </div>
          )}
        </>
      )}

      {/* These are what the job COST. Charging them on is a separate decision,
          made in the picker where a markup or a sell price gets set. */}
      {costs.length > 0 && onBillCosts && (
        <div className={styles.costsBillRow}>
          <button className={styles.btnPrimary} onClick={onBillCosts}>→ Add to Line Items</button>
          <span className={styles.scanHintText}>
            Pick which costs to charge on, and at what markup or sell price.
          </span>
        </div>
      )}

      {costs.length === 0 && !scanResults && (
        <div className={styles.emptySmall}>No cost items yet. Scan a supplier invoice below to add costs.</div>
      )}

      {/* Scanner upload button */}
      {!readonly && !scanResults && (
        <div className={styles.costsScanner}>
          <div className={styles.costsScannerTitle}>Scan Supplier Invoice / Receipt</div>
          <label className={`${styles.btnScan} ${scanning ? styles.btnScanBusy : ''}`}>
            {scanning ? <><span className={styles.scanSpinner} /> Scanning…</> : <>✨ Upload Invoice / Receipt</>}
            <input ref={fileRef} type="file" accept="image/*,application/pdf,.pdf" style={{ display: 'none' }}
              onChange={handleScanFile} disabled={scanning} />
          </label>
          <span className={styles.scanHintText}>Photo or PDF · max 10MB · invoice or credit note</span>
        </div>
      )}

      {/* Both buttons are about this job's lines, which is what somebody
          standing on the Costs tab is looking at. Adding one brings it off a
          van or the warehouse; removing one sends it back there. Either can be
          worked by camera or by searching, since most of what sits loose in a
          van has no barcode to read. */}
      {!readonly && !scanResults && (
        <div className={styles.costsScanner}>
          <div className={styles.costsScannerTitle}>Van &amp; warehouse stock</div>
          <button className={styles.btnScan} onClick={() => openStockScan('take')}>
            ➕ Add Product
          </button>
          <button className={styles.btnScan} onClick={openRemove}>
            ➖ Remove Product
          </button>
          <span className={styles.scanHintText}>
            Add brings it off a van or the warehouse onto this job · Remove sends it back
          </span>
        </div>
      )}

      {scanningStock && (
        <ScanFlow
          mode={scanningStock}
          jobId={jobId}
          locations={stockLocations}
          onClose={() => { setScanningStock(false); load(); }}
          onUsed={() => load()}
        />
      )}

      {removing && (
        <ReturnPicker
          // A credit note line is money coming back, not material we hold —
          // there is nothing to put in a van, so it is not offered.
          costs={costs.filter(c => Number(c.quantity) > 0 && !c.billed_at && Number(c.unit_price) >= 0)}
          locations={stockLocations}
          onPick={cost => { setRemoving(false); startReturn(cost); }}
          onClose={() => setRemoving(false)}
        />
      )}

      {scanError && <div className={styles.scanError}>{scanError}</div>}

      {/* Scan preview: line items + document image side by side */}
      {scanResults && (
        <div className={styles.scanPreviewLayout}>
          {/* Left: line items */}
          <div className={styles.scanPanel} style={{ flex: 1, minWidth: 0 }}>
            <div className={styles.scanPanelHeader}>
              <div>
                <strong>AI found {scanResults.length} item{scanResults.length !== 1 ? 's' : ''}</strong>
                <span className={styles.scanHint}>
                  Prices detected as <strong>{gstTreatment === 'inclusive' ? 'GST-inclusive' : 'GST-exclusive'}</strong> — stored as ex-GST
                </span>
              </div>
              <button className={styles.scanDiscard} onClick={discardScan}>Discard</button>
            </div>

            {/* A credit note has to announce itself. Every line coming through
                negative is correct but looks like a mistake unless it's said. */}
            {scanMeta?.is_credit_note && (
              <div className={styles.scanCreditBanner}>
                Read as a <strong>credit note</strong> — every line comes off this job&apos;s costs.
                {scanMeta.sign_corrected && ' The amounts have been made negative to match.'}
              </div>
            )}

            {/* The supplier and date are editable here because they are what the
                Costs tab groups and sorts by once this is saved. */}
            {/* Worth saying where the name came from: it was not on the page,
                it came from the last time someone typed it. */}
            {scanMeta?.supplier_recognised && (
              <div className={styles.scanRecognised}>
                Recognised <strong>{scanMeta.supplier}</strong> from an earlier invoice.
              </div>
            )}

            {scanMeta && (
              <div className={styles.scanMetaRow}>
                <label>
                  Supplier
                  <input value={scanMeta.supplier} placeholder="Not read — type it once and it is remembered"
                    list="cost-suppliers"
                    onChange={e => setScanMeta(m => ({ ...m, supplier: e.target.value }))} />
                </label>
                <label>
                  Invoice no.
                  <input value={scanMeta.invoice_number} placeholder="Not read"
                    onChange={e => setScanMeta(m => ({ ...m, invoice_number: e.target.value }))} />
                </label>
                <label>
                  Date
                  <input type="date" value={scanMeta.invoice_date}
                    onChange={e => setScanMeta(m => ({ ...m, invoice_date: e.target.value }))} />
                </label>
                <label>
                  Type
                  <select value={scanMeta.document_type}
                    onChange={e => setScanMeta(m => ({ ...m, document_type: e.target.value }))}>
                    <option value="invoice">Invoice</option>
                    <option value="credit_note">Credit note</option>
                  </select>
                </label>
              </div>
            )}

            <div className={styles.scanResultsHeader}>
              <span />
              <span>Description</span>
              <span>Qty</span>
              <span>Ex-GST</span>
              <span>GST</span>
              <span>Inc-GST</span>
              <span />
            </div>
            {scanResults.map((item, idx) => {
              const ex = parseFloat(item.unit_price) || 0;
              const gst = ex * GST_RATE;
              const inc = ex * (1 + GST_RATE);
              return (
                <div key={idx} className={styles.scanResultRow}>
                  <input type="checkbox" checked={item.selected}
                    onChange={e => setScanResults(r => r.map((x, i) => i === idx ? { ...x, selected: e.target.checked } : x))} />
                  <input className={styles.scanDesc} value={item.description}
                    onChange={e => setScanResults(r => r.map((x, i) => i === idx ? { ...x, description: e.target.value } : x))} />
                  <input type="number" className={styles.scanQty} value={item.quantity} min="0.01" step="0.01"
                    onChange={e => setScanResults(r => r.map((x, i) => i === idx ? { ...x, quantity: parseFloat(e.target.value) || 1 } : x))} />
                  <div className={styles.scanPriceField}>
                    <span>$</span>
                    {/* No min — a credit or return is a negative line, and it
                        should stay negative through the review step */}
                    <input type="number" value={ex.toFixed(2)} step="0.01"
                      onChange={e => setScanResults(r => r.map((x, i) => i === idx ? { ...x, unit_price: parseFloat(e.target.value) || 0 } : x))} />
                  </div>
                  <span className={styles.gstCell}>${(gst * item.quantity).toFixed(2)}</span>
                  <span className={styles.scanIncGst}>${(inc * item.quantity).toFixed(2)}</span>
                  <button className={styles.deleteBtn} style={{ position: 'static' }}
                    onClick={() => setScanResults(r => r.filter((_, i) => i !== idx))}>✕</button>
                </div>
              );
            })}

            {/* Total row */}
            <div className={styles.scanPreviewTotal}>
              <span>Total (selected) including GST</span>
              <span className={styles.scanPreviewTotalAmount}>${scanPreviewIncGst.toFixed(2)}</span>
            </div>

            <div className={styles.scanActions}>
              <span className={styles.scanHint}>{scanResults.filter(i => i.selected).length} of {scanResults.length} selected</span>
              <button className={styles.btnPrimary} onClick={handleAddToJob}
                disabled={adding || !scanResults.some(i => i.selected)}>
                {adding ? 'Adding…' : '✓ Add Selected to Costs'}
              </button>
            </div>
          </div>

          {/* Right: document image */}
          {scanImageUrl && (
            <div className={styles.scanDocPreview}>
              <div className={styles.scanDocTitle}>Scanned Document</div>
              {scanImageUrl.startsWith('data:application/pdf') ? (
                // A PDF can't go in an <img>; embed it the way the quote page
                // shows attached PDFs, with a link for browsers that won't.
                <object data={scanImageUrl} type="application/pdf" className={styles.scanDocImg} aria-label="Scanned invoice">
                  <a href={scanImageUrl} target="_blank" rel="noreferrer">Open the uploaded PDF</a>
                </object>
              ) : (
                <>
                  <img src={scanImageUrl} alt="Scanned document" className={styles.scanDocImg}
                    onClick={() => setLightbox(scanImageUrl)} title="Click to zoom" />
                  <div className={styles.scanDocHint}>Click to zoom</div>
                </>
              )}
            </div>
          )}
        </div>
      )}

      {/* The supplier names already in use. A datalist rather than a select:
          a new supplier still has to be typeable. */}
      <datalist id="cost-suppliers">
        {suppliers.map(s => <option key={s} value={s} />)}
      </datalist>

      {/* Lightbox for the freshly-scanned (not yet saved) document */}
      {lightbox && (
        <div className={styles.lightboxOverlay} onClick={() => setLightbox(null)}>
          <button className={styles.lightboxClose} onClick={() => setLightbox(null)}>✕</button>
          <img src={lightbox} alt="Document" className={styles.lightboxImg} onClick={e => e.stopPropagation()} />
          <div className={styles.lightboxHint}>Click outside to close</div>
        </div>
      )}
    </div>
  );
}

// Which of the job's lines is going back.
//
// Only what is actually on the job, which is the whole point of removing from
// here rather than from the price list: you cannot send back something the job
// never had. Lines already invoiced to the customer are left out — the money
// has been asked for, and the row would only be refused.
function ReturnPicker({ costs, locations, onPick, onClose }) {
  const [search, setSearch] = useState('');
  const term = search.trim().toLowerCase();
  const matches = term
    ? costs.filter(c => String(c.description || '').toLowerCase().includes(term)
        || String(c.sku || '').toLowerCase().includes(term))
    : costs;

  return (
    <div className={styles.overlay} onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={styles.returnPanel}>
        <h3>Remove a product from this job</h3>
        <p className={styles.scanHintText}>
          Pick what was not used. It comes off the job&rsquo;s costs and goes back to
          {locations.length === 1 ? ` the ${locations[0].name}` : ' a van or the warehouse'}.
        </p>

        {costs.length > 3 && (
          <input
            className={styles.returnSearch}
            placeholder="Search this job's lines…"
            value={search}
            onChange={e => setSearch(e.target.value)}
            autoFocus
          />
        )}

        <div className={styles.returnList}>
          {matches.map(c => (
            <button key={c.id} className={styles.returnLine} onClick={() => onPick(c)}>
              <span className={styles.returnLineName}>
                {c.description}
                {c.sku && <em className={styles.returnLineSku}>{c.sku}</em>}
              </span>
              <span className={styles.returnLineQty}>{c.quantity}</span>
            </button>
          ))}
          {matches.length === 0 && (
            <div className={styles.scanHintText}>
              {costs.length === 0
                ? 'Nothing on this job can be sent back — its lines are either already invoiced or already returned.'
                : 'Nothing on this job matches that.'}
            </div>
          )}
        </div>

        <div className={styles.returnActions}>
          <button className={styles.btnSmall} onClick={onClose}>Cancel</button>
        </div>
      </div>
    </div>
  );
}
