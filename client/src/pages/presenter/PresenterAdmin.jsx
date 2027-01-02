import { useState, useEffect, useRef, useCallback } from 'react';
import { overlayClose } from '../../lib/overlayClose';
import {
  DndContext, closestCenter, PointerSensor, TouchSensor,
  useSensor, useSensors, DragOverlay, useDroppable,
} from '@dnd-kit/core';
import { SortableContext, verticalListSortingStrategy, useSortable, arrayMove } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import api from '../../lib/api';
import { useMayDelete } from '../../lib/useMayDelete';
import { compressImage } from '../../lib/image';
import RichTextEditor from '../../components/RichTextEditor';
import { htmlToText } from '../../lib/richText';
import PalingFenceSetup from './PalingFenceSetup';
import DeckSetup from './DeckSetup';
import RetainingWallSetup from './RetainingWallSetup';
import HeatpumpInstallSetup from './HeatpumpInstallSetup';
import styles from './PresenterAdmin.module.css';

const CALC_TYPES = [
  { value: 'unit',           label: 'Unit / Fixed Price' },
  { value: 'area',           label: 'Area (m² × price/m²)' },
  { value: 'linear',         label: 'Linear (m × price/m)' },
  { value: 'heatpump',       label: 'Heat Pump Sizing' },
  { value: 'composite_deck', label: 'Composite Deck (Ekodeck Designer Series)' },
  { value: 'deck_build',     label: 'Deck calculator (any decking, with joists, bearers and piles)' },
  { value: 'retaining_wall', label: 'Retaining wall calculator (timber pole wall, up to 1.5m)' },
  { value: 'gate', label: 'Gate calculator (a pedestrian or driveway gate on its own, no fence)' },
  { value: 'smartvent_lite', label: 'SmartVent Lite+ (lookup table)' },
  { value: 'smartvent_positive_pressure', label: 'SmartVent Positive Pressure (all 3 systems)' },
  { value: 'smartvent_balanced_pressure', label: 'SmartVent Balanced Pressure (Synergy 3 / Balance)' },
  { value: 'bdvair_positive_pressure', label: 'BDVAir Positive Pressure (lookup table)' },
  { value: 'paling_fence', label: 'Paling Fence (per metre, scan plan)' },
  { value: 'urban_fence',  label: 'Urban Group Fence (panels, posts, corners)' },
  { value: 'paling_fence_takeoff', label: 'Timber paling fence (drawn take-off)' },
  { value: 'paling_fence_guided', label: 'Fence calculator (guided: timber paling, aluminium, chain link, composite)' },
  { value: 'fence_online_trial', label: 'Build Your Fence (the online fence builder: used in house, and tried before it goes live)' },
  { value: 'heatpump_guided', label: 'Heat Pump Install (guided, one question a screen)' },
];

function ImgUpload({ value, onChange, label = '📷 Upload Image', maxMb = 3 }) {
  const ref = useRef();
  // Downscale first so the limit applies to what gets stored, not the raw file.
  async function handle(e) {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    const { dataUrl, bytes } = await compressImage(f);
    if (bytes > maxMb * 1024 * 1024) { alert(`Max ${maxMb}MB`); return; }
    onChange(dataUrl);
  }
  return (
    <div className={styles.imgUpload}>
      {value
        ? <div className={styles.imgWrap}><img src={value} alt="" className={styles.imgPreview} /><button type="button" onClick={() => onChange('')}>✕</button></div>
        : <button type="button" className={styles.imgBtn} onClick={() => ref.current.click()}>{label}</button>
      }
      <input ref={ref} type="file" accept="image/jpeg,image/png,image/webp" style={{ display: 'none' }} onChange={handle} />
    </div>
  );
}

function BrochureUpload({ value, onChange, maxMb = 10 }) {
  const ref = useRef();
  // Brochures may be PDFs, which compressImage passes through untouched.
  async function handle(e) {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    const { dataUrl, bytes } = await compressImage(f);
    if (bytes > maxMb * 1024 * 1024) { alert(`Max ${maxMb}MB`); return; }
    onChange(dataUrl);
  }
  const isPdf = value?.startsWith('data:application/pdf');
  return (
    <div className={styles.imgUpload}>
      {value
        ? (
          <div className={styles.imgWrap} style={{ alignItems: 'center', gap: 10 }}>
            {isPdf
              ? <span style={{ fontSize: 13, color: '#16a34a', fontWeight: 600 }}>📄 PDF uploaded</span>
              : <img src={value} alt="" className={styles.imgPreview} />
            }
            <button type="button" onClick={() => onChange('')}>✕ Remove</button>
          </div>
        )
        : <button type="button" className={styles.imgBtn} onClick={() => ref.current.click()}>📄 Upload Brochure (PDF or image)</button>
      }
      <input ref={ref} type="file" accept="image/jpeg,image/png,image/webp,application/pdf" style={{ display: 'none' }} onChange={handle} />
    </div>
  );
}

function ProductForm({ sectionId, subcategoryId, product, onSave, onCancel }) {
  const [form, setForm] = useState({
    name: product?.name || '',
    description: product?.description || '',
    price_from: product ? (product.price_from / 100).toFixed(2) : '',
    features: product?.features?.join('\n') || '',
    calculator_type: product?.calculator_type || 'unit',
    image_base64: product?.image_base64 || '',
    brochure_base64: product?.brochure_base64 || '',
    sort_order: product?.sort_order || 0,
    price_list_product_id: product?.price_list_product_id || '',
    install_product_id: product?.install_product_id || '',
    install_from: product?.install_from_cents != null ? (product.install_from_cents / 100).toFixed(2) : '',
  });
  const [priceListProducts, setPriceListProducts] = useState([]);
  const [plSearch, setPlSearch] = useState('');
  const [plOpen, setPlOpen] = useState(false);
  const [installSearch, setInstallSearch] = useState('');
  const [installOpen, setInstallOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const set = (k, v) => setForm(f => ({ ...f, [k]: v }));
  const plRef = useRef();
  const installRef = useRef();

  useEffect(() => {
    api.get('/products').then(r => setPriceListProducts(r.data)).catch(() => {});
  }, []);

  // Close dropdown on outside click
  useEffect(() => {
    function handleClick(e) {
      if (plRef.current && !plRef.current.contains(e.target)) setPlOpen(false);
      if (installRef.current && !installRef.current.contains(e.target)) setInstallOpen(false);
    }
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, []);

  // Show the linked product name in the search box when editing an existing product
  useEffect(() => {
    if (product?.price_list_product_id && priceListProducts.length > 0) {
      const pl = priceListProducts.find(p => p.id === product.price_list_product_id);
      if (pl) setPlSearch(pl.name);
    }
  }, [priceListProducts]);

  // Same for the installation product
  useEffect(() => {
    if (product?.install_product_id && priceListProducts.length > 0) {
      const ip = priceListProducts.find(p => p.id === product.install_product_id);
      if (ip) setInstallSearch(ip.name);
    }
  }, [priceListProducts]);

  const matches = (term) => (term.trim()
    ? priceListProducts.filter(p =>
        p.name.toLowerCase().includes(term.toLowerCase()) ||
        (p.description || '').toLowerCase().includes(term.toLowerCase()))
    : priceListProducts);

  const plFiltered = matches(plSearch);
  const installFiltered = matches(installSearch);

  async function handlePriceListPick(pl) {
    setPlSearch(pl.name);
    setPlOpen(false);
    set('price_list_product_id', pl.id);
    try {
      const { data: full } = await api.get(`/products/${pl.id}`);
      setForm(f => ({
        ...f,
        price_list_product_id: pl.id,
        name: full.name,
        description: full.description || f.description,
        price_from: full.unit_price ? (full.unit_price / 100).toFixed(2) : f.price_from,
        image_base64: full.media_url || full.media_base64 || f.image_base64,
      }));
    } catch { /* leave existing fields unchanged */ }
  }

  function handlePlClear() {
    setPlSearch('');
    set('price_list_product_id', '');
    setPlOpen(false);
  }

  async function handleSave(e) {
    e.preventDefault();
    if (!form.name.trim()) return;
    setSaving(true);
    try {
      const payload = {
        ...form,
        price_from: parseFloat(form.price_from) || 0,
        features: form.features.split('\n').map(f => f.trim()).filter(Boolean),
        subcategory_id: subcategoryId || null,
        price_list_product_id: form.price_list_product_id || null,
        install_product_id: form.install_product_id || null,
        install_from_cents: form.install_from === '' ? null : Math.round(parseFloat(form.install_from) * 100),
      };
      let data;
      if (product) {
        ({ data } = await api.put(`/presenter/products/${product.id}`, payload));
      } else if (subcategoryId) {
        ({ data } = await api.post(`/presenter/subcategories/${subcategoryId}/products`, { ...payload, section_id: sectionId }));
      } else {
        ({ data } = await api.post(`/presenter/sections/${sectionId}/products`, payload));
      }
      onSave(data);
    } finally { setSaving(false); }
  }

  return (
    <form onSubmit={handleSave} className={styles.productForm}>
      <div className={styles.formGrid}>
        <div className={styles.field} style={{ gridColumn: '1 / -1' }} ref={plRef}>
          <label>Link from Price List <span style={{ fontWeight: 400, color: 'var(--color-text-muted)' }}>(optional — auto-fills fields below)</span></label>
          <div style={{ position: 'relative' }}>
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                value={plSearch}
                onChange={e => { setPlSearch(e.target.value); setPlOpen(true); }}
                onFocus={() => setPlOpen(true)}
                placeholder="Search price list…"
                style={{ flex: 1, padding: '8px 12px', border: '1px solid var(--color-border)', borderRadius: 'var(--radius)', fontSize: 13, outline: 'none' }}
                autoComplete="off"
              />
              {form.price_list_product_id && (
                <button type="button" onClick={handlePlClear}
                  style={{ padding: '6px 10px', border: '1px solid var(--color-border)', borderRadius: 'var(--radius)', background: 'none', cursor: 'pointer', fontSize: 13, color: 'var(--color-text-muted)' }}>
                  ✕ Clear
                </button>
              )}
            </div>
            {plOpen && plFiltered.length > 0 && (
              <div style={{ position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 50, background: 'white', border: '1px solid var(--color-border)', borderRadius: 'var(--radius)', boxShadow: '0 4px 12px rgba(0,0,0,0.1)', maxHeight: 220, overflowY: 'auto', marginTop: 2 }}>
                {plFiltered.map(p => (
                  <div key={p.id} onMouseDown={() => handlePriceListPick(p)}
                    style={{ padding: '8px 12px', cursor: 'pointer', borderBottom: '1px solid var(--color-border)', fontSize: 13 }}
                    onMouseEnter={e => e.currentTarget.style.background = '#f8fafc'}
                    onMouseLeave={e => e.currentTarget.style.background = 'white'}>
                    <div style={{ fontWeight: 500 }}>{p.name}</div>
                    {(p.unit_price || p.category) && (
                      <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                        {p.category}{p.category && p.unit_price ? ' · ' : ''}{p.unit_price ? `$${(p.unit_price / 100).toFixed(2)}` : ''}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
          {form.price_list_product_id && (
            <span style={{ fontSize: 12, color: '#16a34a', marginTop: 4, display: 'block' }}>
              ✓ Linked — price list pricing will be used when adding to quotes/jobs
            </span>
          )}
        </div>
        <div className={styles.field} style={{ gridColumn: '1 / -1' }}>
          <label>Product Name *</label>
          <input value={form.name} onChange={e => set('name', e.target.value)} required placeholder="e.g. Mitsubishi 2.5kW Heat Pump" />
        </div>
        <div className={styles.field} style={{ gridColumn: '1 / -1' }}>
          <label>Description</label>
          {/* Goes onto the quote's description rather than being shown in the
              presenter, so it's written as rich text like the quote field. */}
          <RichTextEditor
            value={form.description}
            onChange={v => set('description', v)}
            placeholder="Wording to add to the quote description when this product is added…"
          />
        </div>
        <div className={styles.field}>
          <label>Starting Price (ex GST)</label>
          <input type="number" step="0.01" value={form.price_from} onChange={e => set('price_from', e.target.value)} placeholder="0.00" />
        </div>
        <div className={styles.field}>
          <label>Calculator Type</label>
          <select value={form.calculator_type} onChange={e => set('calculator_type', e.target.value)}>
            {CALC_TYPES.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
          </select>
        </div>
        {/* Installation is priced separately from supply. The calculator works
            out how many to charge from the calculator type above: per unit for
            heat pumps, per outlet for ventilation, per metre for fencing. */}
        <div className={styles.field} style={{ gridColumn: '1 / -1' }} ref={installRef}>
          <label>
            Installation / Construction Product{' '}
            <span style={{ fontWeight: 400, color: 'var(--color-text-muted)' }}>
              (optional — adds a separate labour calculator)
            </span>
          </label>
          <div style={{ position: 'relative' }}>
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                value={installSearch}
                onChange={e => { setInstallSearch(e.target.value); setInstallOpen(true); }}
                onFocus={() => setInstallOpen(true)}
                placeholder="Search price list for the install item…"
                style={{ flex: 1, padding: '8px 12px', border: '1px solid var(--color-border)', borderRadius: 'var(--radius)', fontSize: 13, outline: 'none' }}
                autoComplete="off"
              />
              {form.install_product_id && (
                <button type="button"
                  onClick={() => { setInstallSearch(''); set('install_product_id', ''); }}
                  style={{ padding: '6px 10px', border: '1px solid var(--color-border)', borderRadius: 'var(--radius)', background: 'none', cursor: 'pointer', fontSize: 13, color: 'var(--color-text-muted)' }}>
                  ✕ Clear
                </button>
              )}
            </div>
            {installOpen && installFiltered.length > 0 && (
              <div style={{ position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 50, background: 'white', border: '1px solid var(--color-border)', borderRadius: 'var(--radius)', boxShadow: '0 4px 12px rgba(0,0,0,0.1)', maxHeight: 220, overflowY: 'auto', marginTop: 2 }}>
                {installFiltered.map(p => (
                  <div key={p.id}
                    onMouseDown={() => { setInstallSearch(p.name); set('install_product_id', p.id); setInstallOpen(false); }}
                    style={{ padding: '8px 12px', cursor: 'pointer', borderBottom: '1px solid var(--color-border)', fontSize: 13 }}
                    onMouseEnter={e => e.currentTarget.style.background = '#f8fafc'}
                    onMouseLeave={e => e.currentTarget.style.background = 'white'}>
                    <div style={{ fontWeight: 500 }}>{p.name}</div>
                    {(p.unit_price || p.unit) && (
                      <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                        {p.unit_price ? `$${(p.unit_price / 100).toFixed(2)}` : ''}
                        {p.unit && p.unit !== 'each' ? ` per ${p.unit}` : ''}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
          {form.install_product_id && (
            <span style={{ fontSize: 12, color: '#16a34a', marginTop: 4, display: 'block' }}>
              ✓ A separate installation calculator will show under this product
            </span>
          )}
        </div>

        <div className={styles.field}>
          <label>
            Installation From ($){' '}
            <span style={{ fontWeight: 400, color: 'var(--color-text-muted)' }}>(ex GST)</span>
          </label>
          <input type="number" min="0" step="0.01" value={form.install_from}
            onChange={e => set('install_from', e.target.value)}
            placeholder="e.g. 650.00" />
          <span style={{ fontSize: 12, color: 'var(--color-text-muted)', marginTop: 4, display: 'block' }}>
            The headline figure shown as &ldquo;Installation from&rdquo; in the presenter and on the
            website. Leave blank to use the install product&rsquo;s own rate.
          </span>
        </div>

        <div className={styles.field} style={{ gridColumn: '1 / -1' }}>
          <label>Key Features (one per line)</label>
          <textarea rows={3} value={form.features} onChange={e => set('features', e.target.value)} placeholder="5 year warranty&#10;Wi-Fi control" />
        </div>
        <div className={styles.field} style={{ gridColumn: '1 / -1' }}>
          <label>Product Photo</label>
          <ImgUpload value={form.image_base64} onChange={v => set('image_base64', v)} />
        </div>
        <div className={styles.field} style={{ gridColumn: '1 / -1' }}>
          <label>Product Brochure <span style={{ fontWeight: 400, color: 'var(--color-text-muted)' }}>(PDF or image — shown as fullscreen preview in Sales Presenter)</span></label>
          <BrochureUpload value={form.brochure_base64} onChange={v => set('brochure_base64', v)} />
          {form.brochure_base64 && (
            <span style={{ fontSize: 12, color: '#16a34a', marginTop: 4, display: 'block' }}>✓ Brochure uploaded</span>
          )}
        </div>
      </div>
      <div className={styles.formActions}>
        <button type="button" className={styles.btnSecondary} onClick={onCancel}>Cancel</button>
        <button type="submit" className={styles.btnPrimary} disabled={saving}>
          {saving ? 'Saving…' : product ? 'Update' : 'Add Product'}
        </button>
      </div>
    </form>
  );
}

// ── Sortable subcategory row (drag to reorder) + nest zone (drag to reparent) ─
function SortableSubcatRow({ sc, onDrill, onEdit, onDelete, anyDragging }) {
  const canDeleteItems = useMayDelete();
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: sc.id, data: { type: 'subcat' },
  });
  const { setNodeRef: nestRef, isOver: nestOver } = useDroppable({
    id: `nest-${sc.id}`, data: { action: 'nest', targetId: sc.id },
  });
  const style = { transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.3 : 1 };

  return (
    <>
      <div ref={setNodeRef} style={style}
        className={`${styles.listItem} ${isDragging ? styles.listItemDragging : ''}`}>
        <span {...listeners} {...attributes} className={styles.dragHandle} title="Drag to reorder · Drop on ↳ zone to nest">⠿</span>
        {sc.image_base64
          ? <img src={sc.image_base64} alt="" className={styles.listThumb} />
          : <span style={{ fontSize: 18 }}>📁</span>}
        <div className={styles.listInfo} onClick={() => onDrill(sc)} style={{ cursor: 'pointer' }}>
          <span className={styles.listName}>{sc.name}</span>
          <span className={styles.listMeta}>
            {sc.child_count > 0 ? `${sc.child_count} sub-categories` : `${sc.product_count} products`}
          </span>
        </div>
        <button className={styles.editSmall} onClick={() => onEdit(sc)}>✎</button>
        <button className={styles.arrowBtn} onClick={() => onDrill(sc)}>›</button>
        {canDeleteItems && <button className={styles.deleteSmall} onClick={() => onDelete(sc.id)}>✕</button>}
      </div>
      {anyDragging && !isDragging && (
        <div ref={nestRef} className={`${styles.nestZone} ${nestOver ? styles.nestZoneOver : ''}`}>
          ↳ Nest inside "{sc.name}"
        </div>
      )}
    </>
  );
}

// ── Sortable section row ───────────────────────────────────────────────────────
function SortableSectionRow({ s, isActive, onSelect, onDelete }) {
  const canDeleteItems = useMayDelete();
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: s.id, data: { type: 'section' },
  });
  const style = { transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.3 : 1 };
  return (
    <div ref={setNodeRef}
      style={{ ...style, ...(isActive ? { borderLeftColor: s.color } : {}) }}
      className={`${styles.listItem} ${isActive ? styles.listItemActive : ''} ${isDragging ? styles.listItemDragging : ''}`}
      onClick={() => onSelect(s)}>
      <span {...listeners} {...attributes} className={styles.dragHandle} title="Drag to reorder sections" onClick={e => e.stopPropagation()}>⠿</span>
      {s.image_base64
        ? <img src={s.image_base64} alt="" className={styles.listThumb} />
        : <span style={{ fontSize: 20 }}>{s.icon}</span>}
      <div className={styles.listInfo}>
        <span className={styles.listName}>{s.name}</span>
        <span className={styles.listMeta}>{s.product_count} products</span>
      </div>
      {canDeleteItems && <button className={styles.deleteSmall} onClick={e => { e.stopPropagation(); onDelete(s.id); }}>✕</button>}
    </div>
  );
}

// ── Root drop zone (move to current level) ───────────────────────────────────
function RootDropZone({ currentNode, activeSection }) {
  const { setNodeRef, isOver } = useDroppable({ id: 'drop-root', data: { action: 'root' } });
  return (
    <div ref={setNodeRef} className={`${styles.rootDropZone} ${isOver ? styles.rootDropZoneOver : ''}`}>
      Drop here to move to <strong>{currentNode ? currentNode.name : activeSection?.name}</strong> (current level)
    </div>
  );
}

// ── Move-product picker: expandable section/subcategory tree ─────────────────
function CategoryTreeNode({ type, id, name, depth, onMoveHere }) {
  const [expanded, setExpanded] = useState(false);
  const [children, setChildren] = useState(null); // null = not loaded yet
  const [loading, setLoading] = useState(false);

  async function toggleExpand() {
    if (!expanded && children === null) {
      setLoading(true);
      try {
        const url = type === 'section' ? `/presenter/sections/${id}/subcategories` : `/presenter/subcategories/${id}/subcategories`;
        const { data } = await api.get(url);
        setChildren(data);
      } finally { setLoading(false); }
    }
    setExpanded(e => !e);
  }

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 8px', paddingLeft: 8 + depth * 18, borderBottom: '1px solid var(--color-border)' }}>
        <button type="button" onClick={toggleExpand}
          style={{ background: 'none', border: 'none', cursor: 'pointer', width: 18, fontSize: 12, color: 'var(--color-text-muted)' }}>
          {loading ? '…' : expanded ? '▾' : '▸'}
        </button>
        <span style={{ flex: 1, fontSize: 13 }}>{name}</span>
        <button type="button" onClick={() => onMoveHere(type, id)}
          style={{ fontSize: 11, padding: '3px 8px', border: '1px solid var(--color-border)', borderRadius: 4, background: 'white', cursor: 'pointer' }}>
          Move here
        </button>
      </div>
      {expanded && children && children.map(c => (
        <CategoryTreeNode key={c.id} type="subcat" id={c.id} name={c.name} depth={depth + 1} onMoveHere={onMoveHere} />
      ))}
    </div>
  );
}

function MoveProductModal({ product, sections, onClose, onMoved }) {
  const [error, setError] = useState('');

  async function handleMoveHere(type, id) {
    setError('');
    try {
      const body = type === 'section' ? { section_id: id, subcategory_id: null } : { subcategory_id: id };
      const { data } = await api.patch(`/presenter/products/${product.id}/move`, body);
      onMoved(data);
    } catch (err) {
      setError(err.response?.data?.error || 'Move failed');
    }
  }

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
      {...overlayClose(onClose)}>
      <div style={{ background: 'white', borderRadius: 10, width: '100%', maxWidth: 420, maxHeight: '80vh', overflow: 'hidden', display: 'flex', flexDirection: 'column', boxShadow: '0 20px 60px rgba(0,0,0,0.2)' }}>
        <div style={{ padding: '14px 18px', borderBottom: '1px solid var(--color-border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong style={{ fontSize: 14 }}>Move "{product.name}"</strong>
          <button onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 16 }}>✕</button>
        </div>
        <div style={{ overflowY: 'auto', flex: 1 }}>
          {sections.map(s => (
            <CategoryTreeNode key={s.id} type="section" id={s.id} name={`${s.icon} ${s.name}`} depth={0} onMoveHere={handleMoveHere} />
          ))}
        </div>
        {error && <div style={{ padding: '10px 18px', color: '#dc2626', fontSize: 12 }}>{error}</div>}
      </div>
    </div>
  );
}

export default function PresenterAdmin() {
  const canDeleteItems = useMayDelete();
  const [sections, setSections] = useState([]);
  const [activeSection, setActiveSection] = useState(null);
  const [editingSection, setEditingSection] = useState(false);
  const [subcatStack, setSubcatStack] = useState([]);
  const [subcats, setSubcats] = useState([]);
  const [products, setProducts] = useState([]);
  const [showProductForm, setShowProductForm] = useState(false);
  const [editingProduct, setEditingProduct] = useState(null);
  const [showSubcatForm, setShowSubcatForm] = useState(false);
  const [editingSubcat, setEditingSubcat] = useState(null);
  const [subcatForm, setSubcatForm] = useState({ name: '', image_base64: '', hide_label: false });
  const [sectionForm, setSectionForm] = useState({ name: '', color: '#1e40af', icon: '🏠', image_base64: '' });
  const [showSectionForm, setShowSectionForm] = useState(false);
  const [loading, setLoading] = useState(true);
  const [dragging, setDragging] = useState(false);
  const [movingProduct, setMovingProduct] = useState(null);

  const currentNode = subcatStack[subcatStack.length - 1] || null;

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 5 } })
  );

  const loadSubcats = useCallback(async (sectionId, parentId) => {
    const url = parentId
      ? `/presenter/subcategories/${parentId}/subcategories`
      : `/presenter/sections/${sectionId}/subcategories`;
    const { data } = await api.get(url);
    setSubcats(data);
  }, []);

  const loadProducts = useCallback(async (sectionId, subcatId) => {
    const url = subcatId
      ? `/presenter/subcategories/${subcatId}/products`
      : `/presenter/sections/${sectionId}/products`;
    const { data } = await api.get(url);
    setProducts(subcatId ? data : data.filter(p => !p.subcategory_id));
  }, []);

  useEffect(() => {
    api.get('/presenter/sections').then(r => {
      setSections(r.data);
      if (r.data.length > 0) setActiveSection(r.data[0]);
    }).finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    if (!activeSection) return;
    setSubcatStack([]);
    setShowProductForm(false); setEditingProduct(null);
    loadSubcats(activeSection.id, null);
    loadProducts(activeSection.id, null);
  }, [activeSection, loadSubcats, loadProducts]);

  useEffect(() => {
    if (!activeSection) return;
    loadSubcats(activeSection.id, currentNode?.id || null);
    loadProducts(activeSection.id, currentNode?.id || null);
    setShowProductForm(false); setEditingProduct(null);
  }, [subcatStack, activeSection, currentNode, loadSubcats, loadProducts]);

  async function handleSectionDragEnd(event) {
    setDragging(false);
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIdx = sections.findIndex(s => s.id === active.id);
    const newIdx = sections.findIndex(s => s.id === over.id);
    if (oldIdx < 0 || newIdx < 0) return;
    const newOrder = arrayMove(sections, oldIdx, newIdx);
    setSections(newOrder);
    try {
      await api.patch('/presenter/sections/reorder', newOrder.map((s, i) => ({ id: s.id, sort_order: i + 1 })));
    } catch { /* silently keep local order */ }
  }

  async function handleDragEnd(event) {
    setDragging(false);
    const { active, over } = event;
    if (!over || !active) return;

    const draggedId = String(active.id);
    const overId = String(over.id);
    if (overId === draggedId) return;

    if (over.data.current?.action === 'nest') {
      // Reparent: move dragged subcat into another subcat
      const targetId = over.data.current.targetId;
      try {
        await api.patch(`/presenter/subcategories/${draggedId}/parent`, { parent_id: targetId });
        await loadSubcats(activeSection.id, currentNode?.id || null);
      } catch (err) { alert(err.response?.data?.error || 'Move failed'); }
    } else if (over.data.current?.action === 'root') {
      // Move to current level root
      try {
        await api.patch(`/presenter/subcategories/${draggedId}/parent`, { parent_id: currentNode?.id || null });
        await loadSubcats(activeSection.id, currentNode?.id || null);
      } catch (err) { alert(err.response?.data?.error || 'Move failed'); }
    } else {
      // Reorder within same level
      const oldIdx = subcats.findIndex(s => s.id === draggedId);
      const newIdx = subcats.findIndex(s => s.id === over.id);
      if (oldIdx < 0 || newIdx < 0) return;
      const newOrder = arrayMove(subcats, oldIdx, newIdx);
      setSubcats(newOrder);
      try {
        await api.patch('/presenter/subcategories/reorder', newOrder.map((s, i) => ({ id: s.id, sort_order: i + 1 })));
      } catch { /* keep local order */ }
    }
  }

  async function saveSection(e) {
    e.preventDefault();
    const { data } = await api.post('/presenter/sections', { ...sectionForm, sort_order: sections.length + 1 });
    setSections(s => [...s, data]); setActiveSection(data);
    setShowSectionForm(false); setSectionForm({ name: '', color: '#1e40af', icon: '🏠', image_base64: '' });
  }

  async function updateSection() {
    const { data } = await api.put(`/presenter/sections/${activeSection.id}`, {
      name: activeSection.name, color: activeSection.color, icon: activeSection.icon,
      sort_order: activeSection.sort_order, image_base64: activeSection.image_base64 || null,
    });
    setSections(s => s.map(x => x.id === data.id ? data : x));
    setActiveSection(data); setEditingSection(false);
  }

  async function deleteSection(id) {
    if (!confirm('Delete this section and all its content?')) return;
    await api.delete(`/presenter/sections/${id}`);
    const updated = sections.filter(s => s.id !== id);
    setSections(updated); setActiveSection(updated[0] || null);
  }

  async function saveSubcat(e) {
    e.preventDefault();
    if (editingSubcat) {
      const { data } = await api.put(`/presenter/subcategories/${editingSubcat.id}`, subcatForm);
      setSubcats(s => s.map(x => x.id === data.id ? { ...data, child_count: x.child_count, product_count: x.product_count } : x));
    } else {
      const url = currentNode
        ? `/presenter/subcategories/${currentNode.id}/subcategories`
        : `/presenter/sections/${activeSection.id}/subcategories`;
      const { data } = await api.post(url, { ...subcatForm, sort_order: subcats.length + 1 });
      setSubcats(s => [...s, { ...data, child_count: 0, product_count: 0 }]);
    }
    setShowSubcatForm(false); setEditingSubcat(null); setSubcatForm({ name: '', image_base64: '', hide_label: false });
  }

  async function deleteSubcat(id) {
    if (!confirm('Delete this category and all its content?')) return;
    await api.delete(`/presenter/subcategories/${id}`);
    setSubcats(s => s.filter(x => x.id !== id));
  }

  function drillInto(sc) {
    setSubcatStack(stack => [...stack, sc]);
    setShowSubcatForm(false); setEditingSubcat(null);
  }

  function navigateTo(index) {
    setSubcatStack(stack => index < 0 ? [] : stack.slice(0, index + 1));
  }

  async function deleteProduct(id) {
    if (!confirm('Delete this product?')) return;
    await api.delete(`/presenter/products/${id}`);
    setProducts(p => p.filter(x => x.id !== id));
  }

  function handleProductSaved(product) {
    if (editingProduct) {
      setProducts(p => p.map(x => x.id === product.id ? product : x));
    } else {
      setProducts(p => [...p, product]);
    }
    setShowProductForm(false); setEditingProduct(null);
  }

  function handleProductMoved(movedProduct) {
    setProducts(p => p.filter(x => x.id !== movedProduct.id));
    setMovingProduct(null);
  }

  if (loading) return <div className={styles.page}><p>Loading…</p></div>;

  return (
    <div className={styles.page}>
      <div className={styles.pageHeader}>
        <div>
          <h1 className={styles.pageTitle}>Sales Presenter Setup</h1>
          <p className={styles.pageSubtitle}>Drag ⠿ to reorder · Drop on "↳ Nest inside" zone to move a category inside another</p>
        </div>
      </div>

      {/* What the calculators that build something read.
          Above the sections rather than below them, because the columns below
          are as tall as the product list is long — put at the bottom, this was
          a page and a half of scrolling away and might as well not have been
          there. Closed until it is wanted: it is set up once and then left. */}
      <PalingFenceSetup />
      <DeckSetup />
      <RetainingWallSetup />
      <HeatpumpInstallSetup />

      <div className={styles.layout3}>

        {/* ── Column 1: Sections (sortable) ── */}
        <div className={styles.col1}>
          <div className={styles.colHeader}>
            <span>Sections</span>
            <button className={styles.btnSmall} onClick={() => setShowSectionForm(f => !f)}>+ Add</button>
          </div>
          {showSectionForm && (
            <form onSubmit={saveSection} className={styles.miniForm}>
              <input value={sectionForm.name} onChange={e => setSectionForm(f => ({...f, name: e.target.value}))} placeholder="Section name" required />
              <input value={sectionForm.icon} onChange={e => setSectionForm(f => ({...f, icon: e.target.value}))} placeholder="🏠" style={{ width: 48 }} />
              <input type="color" value={sectionForm.color} onChange={e => setSectionForm(f => ({...f, color: e.target.value}))} style={{ width: 36, height: 32, padding: 2 }} />
              <button type="submit" className={styles.btnPrimary} style={{ padding: '5px 10px' }}>Add</button>
            </form>
          )}
          <DndContext sensors={sensors} collisionDetection={closestCenter}
            onDragStart={() => setDragging(true)} onDragEnd={handleSectionDragEnd} onDragCancel={() => setDragging(false)}>
            <SortableContext items={sections.map(s => s.id)} strategy={verticalListSortingStrategy}>
              {sections.map(s => (
                <SortableSectionRow key={s.id} s={s} isActive={activeSection?.id === s.id}
                  onSelect={s => { setActiveSection(s); setShowProductForm(false); setEditingProduct(null); }}
                  onDelete={deleteSection} />
              ))}
            </SortableContext>
          </DndContext>
        </div>

        {/* ── Column 2: Category drill-down with drag-and-drop ── */}
        <div className={styles.col2}>
          {activeSection && (
            <>
              {/* Breadcrumb */}
              <div className={styles.colHeader} style={{ flexWrap: 'wrap', gap: 4 }}>
                <div className={styles.breadcrumbNav}>
                  <span
                    className={subcatStack.length === 0 ? styles.breadcrumbActive : styles.breadcrumbLink}
                    onClick={() => navigateTo(-1)}
                    style={{ color: activeSection.color }}
                  >
                    {activeSection.icon} {activeSection.name}
                  </span>
                  {subcatStack.map((sc, i) => (
                    <span key={sc.id}>
                      <span className={styles.breadcrumbSep}>›</span>
                      <span
                        className={i === subcatStack.length - 1 ? styles.breadcrumbActive : styles.breadcrumbLink}
                        onClick={() => navigateTo(i)}
                      >
                        {sc.name}
                      </span>
                    </span>
                  ))}
                </div>
                <button className={styles.btnSmall} onClick={() => { setShowSubcatForm(f => !f); setEditingSubcat(null); setSubcatForm({ name: '', image_base64: '', hide_label: false }); }}>
                  + Category
                </button>
              </div>

              {/* Section image edit (root only) */}
              {subcatStack.length === 0 && (
                editingSection ? (
                  <div className={styles.sectionEdit}>
                    <div className={styles.field}>
                      <label>Section Image (optional)</label>
                      <ImgUpload value={activeSection.image_base64 || ''} onChange={v => setActiveSection(s => ({ ...s, image_base64: v }))} label="📷 Upload Section Image" />
                    </div>
                    <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
                      <button className={styles.btnPrimary} style={{ padding: '6px 12px', fontSize: 12 }} onClick={updateSection}>Save</button>
                      <button className={styles.btnSecondary} style={{ padding: '6px 12px', fontSize: 12 }} onClick={() => setEditingSection(false)}>Cancel</button>
                    </div>
                  </div>
                ) : (
                  <button className={styles.editSectionBtn} onClick={() => setEditingSection(true)}>
                    {activeSection.image_base64
                      ? <img src={activeSection.image_base64} alt="" className={styles.sectionThumb} />
                      : <span style={{ fontSize: 28 }}>{activeSection.icon}</span>}
                    <span>Edit section image</span>
                  </button>
                )
              )}

              {showSubcatForm && (
                <form onSubmit={saveSubcat} className={styles.subcatForm}>
                  <div className={styles.field}>
                    <label>{editingSubcat ? 'Edit Category' : `New category under "${currentNode?.name || activeSection.name}"`}</label>
                    <input value={subcatForm.name} onChange={e => setSubcatForm(f => ({...f, name: e.target.value}))} placeholder="e.g. Heat Pumps" required />
                  </div>
                  <div className={styles.field}>
                    <label>Image (optional)</label>
                    <ImgUpload value={subcatForm.image_base64} onChange={v => setSubcatForm(f => ({...f, image_base64: v}))} label="📷 Upload Image" />
                  </div>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer', marginBottom: 8 }}>
                    <input type="checkbox" checked={subcatForm.hide_label || false}
                      onChange={e => setSubcatForm(f => ({...f, hide_label: e.target.checked}))} />
                    Hide label in Sales Presenter
                  </label>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button type="submit" className={styles.btnPrimary} style={{ padding: '6px 12px', fontSize: 12 }}>
                      {editingSubcat ? 'Update' : 'Add'}
                    </button>
                    <button type="button" className={styles.btnSecondary} style={{ padding: '6px 12px', fontSize: 12 }}
                      onClick={() => { setShowSubcatForm(false); setEditingSubcat(null); }}>Cancel</button>
                  </div>
                </form>
              )}

              {/* Drag-and-drop subcategory list */}
              <DndContext
                sensors={sensors}
                collisionDetection={closestCenter}
                onDragStart={() => setDragging(true)}
                onDragEnd={handleDragEnd}
                onDragCancel={() => setDragging(false)}
              >
                {dragging && (
                  <RootDropZone currentNode={currentNode} activeSection={activeSection} />
                )}

                <SortableContext items={subcats.map(s => s.id)} strategy={verticalListSortingStrategy}>
                  {subcats.map(sc => (
                    <SortableSubcatRow
                      key={sc.id}
                      sc={sc}
                      anyDragging={dragging}
                      onDrill={drillInto}
                      onEdit={s => { setEditingSubcat(s); setSubcatForm({ name: s.name, image_base64: s.image_base64 || '', hide_label: s.hide_label || false }); setShowSubcatForm(true); }}
                      onDelete={deleteSubcat}
                    />
                  ))}
                </SortableContext>

                <DragOverlay />
              </DndContext>

              {subcats.length === 0 && !showSubcatForm && (
                <div className={styles.emptyNote}>
                  No categories here yet — add one above, or add products directly in the right panel.
                </div>
              )}
            </>
          )}
        </div>

        {/* ── Column 3: Products ── */}
        <div className={styles.col3}>
          {activeSection && (
            <>
              <div className={styles.colHeader}>
                <span>Products {currentNode ? `in "${currentNode.name}"` : `at section level`}</span>
                <button className={styles.btnPrimary} style={{ padding: '5px 12px', fontSize: 12 }}
                  onClick={() => { setShowProductForm(true); setEditingProduct(null); }}>+ Add Product</button>
              </div>

              {(showProductForm || editingProduct) && (
                <div className={styles.formCard}>
                  <h3 className={styles.formCardTitle}>{editingProduct ? 'Edit Product' : 'New Product'}</h3>
                  <ProductForm
                    sectionId={activeSection.id}
                    subcategoryId={currentNode?.id || null}
                    product={editingProduct}
                    onSave={handleProductSaved}
                    onCancel={() => { setShowProductForm(false); setEditingProduct(null); }}
                  />
                </div>
              )}

              {products.length === 0 && !showProductForm && !editingProduct && (
                <div className={styles.emptyProducts}>
                  <p>No products here yet.</p>
                  <button className={styles.btnPrimary} onClick={() => setShowProductForm(true)}>Add First Product</button>
                </div>
              )}

              {products.map(p => (
                <div key={p.id} className={styles.productRow}>
                  {p.image_base64
                    ? <img src={p.image_base64} alt={p.name} className={styles.productThumb} />
                    : <div className={styles.productThumbEmpty}>📦</div>}
                  <div className={styles.productRowInfo}>
                    <strong>{p.name}</strong>
                    {/* Flattened — this row would otherwise show literal tags */}
                    <span>{htmlToText(p.description) || '—'}</span>
                    <span className={styles.productMeta}>
                      {p.price_from > 0 ? `From $${(p.price_from / 100).toFixed(2)} + GST` : 'No price'} · {CALC_TYPES.find(c => c.value === p.calculator_type)?.label}
                    </span>
                  </div>
                  <div className={styles.productRowActions}>
                    <button className={styles.btnSmall} onClick={() => { setEditingProduct(p); setShowProductForm(false); }}>Edit</button>
                    <button className={styles.btnSmall} onClick={() => setMovingProduct(p)}>Move</button>
                    {canDeleteItems && <button className={styles.deleteSmall} onClick={() => deleteProduct(p.id)}>✕</button>}
                  </div>
                </div>
              ))}
            </>
          )}
        </div>

      </div>

      {movingProduct && (
        <MoveProductModal
          product={movingProduct}
          sections={sections}
          onClose={() => setMovingProduct(null)}
          onMoved={handleProductMoved}
        />
      )}
    </div>
  );
}
