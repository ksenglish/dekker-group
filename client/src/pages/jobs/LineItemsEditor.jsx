import { useState, useEffect, useRef, useCallback } from 'react';
import styles from './Jobs.module.css';
import ProductSearch from '../../components/products/ProductSearch';

const GST_RATE = 0.15;

// Rows need a key that belongs to the row, not to its position.
//
// Keying by array index made deleting a middle row look like it deleted the
// last one: React kept the component instance sitting at that index and handed
// it the next row's data, but ProductSearch holds the description in its own
// state and only reads the prop once, so it carried on showing the deleted
// row's text. The state was right and the screen was wrong — and editing that
// row then changed a different line from the one on screen.
//
// Saved rows have an id; new ones get a counter until they are saved.
let rowSeq = 0;
const nextRowKey = () => `new-${++rowSeq}`;

const AUTOSAVE_DELAY = 1200;

// autoSave is on by default so the Jobs line items keep behaving as they
// always have. The quote editor turns it off: a quote is a document that gets
// reviewed before it goes out, so it saves when you say so, and warns if you
// leave without doing it. onDirtyChange lets that page fold unsaved line items
// into its own leave prompt.
// What a line costs us, where that is known.
//
// Read off the Price List against the product the line is linked to, and sent
// down with the line — live, so it is today's cost. A line typed in by hand —
// labour, an allowance, "supply and install as discussed" — has nothing on the
// list to read, and takes a cost an admin types against it instead. Where
// there is neither it still says so rather than showing a zero, because a zero
// is a cost and "we do not know" is not.
//
// Every one of them can be changed. The Price List is right about the product
// and not always right about this line — a supplier quoted this job something
// else, the product on the line is close enough to pick but not what was
// bought — and the person looking at it is the one who knows. A changed figure
// stays changed; putting the box back to the list figure hands the line back
// to the list, which is the only way out of an override and is why ↺ is there.
//
// Per unit, excluding GST, the same shape as the Price List's own cost. The
// line total beside it is what that comes to, so changing a quantity moves
// both and neither has to be retyped.
const costOf = item => (item.cost_cents == null ? null : item.cost_cents / 100);

// What the Price List says for this line, per unit, as the box spells it.
// Empty where the list has nothing to say, which is also what the box holds
// then — so "the box matches the list" and "there is no list price" are the
// same comparison and need no second flag.
const listCostStr = item => (item.list_cost_cents == null ? ''
  : (item.list_cost_cents / 100).toFixed(2));

const toCostCents = v => {
  const n = parseFloat(v);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : null;
};

// What is left on this line, on the excluding-GST price. Said beside the cost
// because the cost excludes GST and the line total further along includes it;
// left to be eyeballed, those two read as a far better margin than the line is
// really making.
function marginPct(item, lineCost) {
  const sellExGst = ((parseFloat(item.unit_price) || 0) * (parseFloat(item.quantity) || 0))
    / (1 + GST_RATE);
  if (!(sellExGst > 0)) return null;
  return Math.round(((sellExGst - lineCost) / sellExGst) * 100);
}

// What it comes to for the line, and what is left on it. One wording, so the
// figure under a box being typed into reads the same as the one under a line
// nobody can edit.
const costFoot = (lineCost, qty, item) => {
  if (lineCost == null) return 'no cost yet';
  const pct = marginPct(item, lineCost);
  const total = qty !== 1 ? `= $${lineCost.toFixed(2)}` : '';
  return `${total}${pct !== null ? `${total ? ' · ' : ''}${pct}%` : ''}`;
};

// Where the figure came from, said in the box's tooltip rather than on screen,
// because the column is 100 pixels wide and the answer is only interesting
// when somebody goes looking for it.
const WHENCE = {
  override: 'Typed against this line, over the Price List. It stays as typed — '
    + 'press ↺ to hand the line back to the list.',
  price_list: 'Off the Price List, read live, so it follows the supplier’s '
    + 'price. Type over it where this job’s cost is not the list cost.',
  typed: 'Typed against this line. Not a Price List product, so there is '
    + 'nothing to read it off.',
};

function CostCell({ item, editable, value, onChange, listValue }) {
  const qty = parseFloat(item.quantity) || 0;

  // A line nobody is editing — a sent quote, somebody who may look and not
  // touch. Say what it costs and leave it at that.
  if (!editable) {
    const cost = costOf(item);
    if (cost == null) {
      return (
        <span
          className={styles.costUnknown}
          title="Not a Price List product and no cost typed against it, so there is nothing to read. Nothing is guessed here."
        >
          —
        </span>
      );
    }
    const unit = qty > 0 ? cost / qty : cost;
    return (
      <span className={styles.costCell}>
        <span title={WHENCE[item.cost_source] || 'Per unit, excluding GST'}>
          ${unit.toFixed(2)}
        </span>
        <em className={styles.costMargin}>{costFoot(cost, qty, item)}</em>
      </span>
    );
  }

  // One box on every row. It starts out holding whatever the line costs today
  // — the Price List's figure where there is one — so the column reads exactly
  // as it did before anybody touched it, and amending it is a matter of typing
  // over the number that is already there.
  const cents = toCostCents(value);
  const lineCost = cents == null ? null : (cents / 100) * qty;
  // Not "has an override stored", but "says something other than the list
  // does": a box put back by hand to the list figure is not an override, and
  // the save agrees, because the two are decided by this same comparison.
  const changed = !!listValue && value !== listValue;
  return (
    <span className={`${styles.costEdit} ${changed ? styles.costEditChanged : ''}`}>
      <input
        type="number" min="0" step="0.01"
        value={value ?? ''}
        placeholder="—"
        aria-label="Cost per unit, excluding GST"
        title={changed
          ? WHENCE.override
          : (listValue ? WHENCE.price_list
            : 'What this line costs us, per unit, excluding GST. Leave it empty if you do not know — empty is not nought.')}
        onChange={e => onChange(e.target.value)}
      />
      <em className={styles.costMargin}>
        {costFoot(lineCost, qty, item)}
        {changed && (
          <button
            type="button"
            className={styles.costRevert}
            title={`Put this back to the Price List cost of $${listValue} and let it follow the supplier’s price again`}
            onClick={() => onChange(listValue)}
          >
            ↺ ${listValue}
          </button>
        )}
      </em>
    </span>
  );
}

export default function LineItemsEditor({
  items: initialItems, onSave, readonly, autoSave = true, onDirtyChange,
  // Admin-only, and off everywhere else: what the line costs and what is left
  // on it. The customer's quote has never shown this and never should.
  costColumn = false,
}) {
  const [items, setItems] = useState([]);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState(null);

  // Read inside callbacks that must not be re-created on every keystroke.
  const dirtyRef = useRef(false);
  const itemsRef = useRef([]);
  const timerRef = useRef(null);
  useEffect(() => { dirtyRef.current = dirty; }, [dirty]);
  // Let the parent fold unsaved line items into its own leave prompt
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => { itemsRef.current = items; }, [items]);

  useEffect(() => {
    // Local edits are newer than anything arriving from the server — a save
    // landing mid-typing must not overwrite what's still being typed.
    if (dirtyRef.current) return;
    setItems(initialItems.map(i => ({
      ...i,
      _key: i.id || nextRowKey(),
      // Stored excl. GST (cents) — shown/edited here incl. GST, since that's
      // the figure the team quotes customers.
      unit_price: ((i.unit_price / 100) * (1 + GST_RATE)).toFixed(2),
      // The cost as the box holds it: dollars per unit, as a string, so a
      // half-finished "12." is left alone rather than snapped to 12 under the
      // cursor.
      //
      // _listCost is what the Price List says right now, and _cost starts
      // there unless somebody has already typed over it. Two strings rather
      // than a flag: "this line follows the list" is then simply the two being
      // equal, which is also what the save asks, so the screen and the payload
      // cannot come to different conclusions about the same box.
      _listCost: listCostStr(i),
      _cost: i.unit_cost_cents != null
        && (i.cost_source === 'typed' || i.cost_source === 'override')
        ? (i.unit_cost_cents / 100).toFixed(2)
        : listCostStr(i),
    })));
  }, [initialItems]);

  const toPayload = useCallback(rows => rows.map(i => ({
    // The row it was, where it was one already. Every line is deleted and
    // rewritten on a save, so this is how the server knows which of the new
    // rows is which old one — and therefore which cost to carry across for
    // whoever is not allowed to change it.
    id: i.id || null,
    description: i.description,
    quantity: parseFloat(i.quantity) || 1,
    // Convert the incl.-GST figure the team edits back to excl. GST for storage.
    unit_price: (parseFloat(i.unit_price) || 0) / (1 + GST_RATE),
    product_id: i.product_id || null,
    product_name: i.product_name || null,
    // Where the line came from, sent back untouched. Nothing here edits it,
    // but every line is rewritten on a save, so leaving it out of the payload
    // is the same as deleting it.
    proposal_id: i.proposal_id || null,
    // Only where there is a cost column to have typed it in. Sent as a number
    // of cents per unit, or null for "we do not know" — which is not the same
    // as nought, and is why an empty box is not sent as one.
    //
    // A box still holding the Price List's own figure is sent as null too, and
    // that is not the same as nought either: it means nobody has overruled the
    // list, so the line goes on reading it live and moves when the supplier's
    // price does. Sending the figure back would have frozen every line on the
    // quote at today's cost the first time anybody saved.
    ...(costColumn
      ? { unit_cost_cents: i._cost === i._listCost ? null : toCostCents(i._cost) }
      : {}),
  })), [costColumn]);

  const save = useCallback(async rows => {
    clearTimeout(timerRef.current);
    setSaving(true);
    try {
      await onSave(toPayload(rows));
      setDirty(false);
      setSavedAt(Date.now());
    } finally {
      setSaving(false);
    }
  }, [onSave, toPayload]);

  // A blank row can't be saved — the server drops line items with no
  // description, so saving mid-entry would delete the row being typed into.
  // Autosave waits until every row has something in it.
  const scheduleSave = useCallback(() => {
    if (!autoSave) return;
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      const rows = itemsRef.current;
      if (rows.some(r => !String(r.description || '').trim())) return;
      save(rows);
    }, AUTOSAVE_DELAY);
  }, [save, autoSave]);

  useEffect(() => () => clearTimeout(timerRef.current), []);

  // Unsaved items and the tab closing or reloading: the browser asks first.
  // Only without autosave, where Save Items is the only way they get saved.
  useEffect(() => {
    if (autoSave || !dirty) return undefined;
    const warn = e => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [autoSave, dirty]);

  function addRow() {
    setItems(i => [...i, { _key: nextRowKey(), description: '', quantity: 1, unit_price: '0.00', product_id: null, product_name: '', _cost: '', _listCost: '' }]);
    setDirty(true);
  }

  // Removing a line is unambiguous and can't be half-finished, so it saves
  // straight away rather than waiting out the debounce.
  function removeRow(idx) {
    const next = items.filter((_, j) => j !== idx);
    setItems(next);
    setDirty(true);
    itemsRef.current = next;
    if (autoSave && !next.some(r => !String(r.description || '').trim())) save(next);
  }

  function update(idx, key, val) {
    setItems(i => i.map((row, j) => j === idx ? { ...row, [key]: val } : row));
    setDirty(true);
    scheduleSave();
  }

  async function handleSave() {
    await save(itemsRef.current);
  }

  return (
    <div>
      <div className={costColumn ? styles.lineItemsHeaderCost : styles.lineItemsHeader}>
        <div>Description</div>
        <div title="Supplier code for ordering — not shown on the customer's quote">Product Name</div>
        <div>Qty</div>
        <div>Unit Price (NZD, incl. GST)</div>
        {costColumn && (
          <div title="What this line costs us, per unit, excluding GST. Read off the Price List where the line is a product on it, and typed in where it is not — and any of them can be typed over where this job's cost is not the list cost.">
            Cost each (excl. GST)
          </div>
        )}
        <div>Line Total</div>
        {!readonly && <div />}
      </div>

      {items.length === 0 && (
        <div className={styles.emptySmall}>{readonly ? 'No line items.' : 'No items yet. Add a material or labour line below.'}</div>
      )}

      {items.map((item, idx) => (
        <div key={item._key} className={costColumn ? styles.lineItemRowCost : styles.lineItemRow}>
          {readonly ? (
            <>
              <span>{item.description}</span>
              <span className={styles.productCode}>{item.product_name || '—'}</span>
              <span>{item.quantity}</span>
              <span>${parseFloat(item.unit_price).toFixed(2)}</span>
              {costColumn && <CostCell item={item} editable={false} />}
              <span>${(parseFloat(item.unit_price) * parseFloat(item.quantity)).toFixed(2)}</span>
            </>
          ) : (
            <>
              <ProductSearch
                value={item.description}
                onChange={({ description, unit_price, cost_price, unit, product_id, product_name }) => {
                  // What the list says about the product just picked, in the
                  // box's own shape. Picking one re-seeds the cost as well as
                  // the price: the line is now a different thing, so a cost
                  // typed against what it used to be is not its cost. A
                  // product on the list with no cost against it says nothing,
                  // which is an empty box and not a nought.
                  const picked = cost_price !== null && cost_price !== undefined;
                  const listCost = picked && cost_price > 0 ? (cost_price / 100).toFixed(2) : '';
                  setItems(its => its.map((row, j) => j !== idx ? row : {
                    ...row,
                    description,
                    // unit_price from ProductSearch is the product's excl.-GST price
                    ...(unit_price !== null ? { unit_price: (unit_price * (1 + GST_RATE)).toFixed(2) } : {}),
                    product_id: product_id ?? row.product_id,
                    // Only overwrite the code when a product was actually
                    // picked — free-typing the description shouldn't wipe it.
                    ...(product_name !== null ? { product_name } : {}),
                    ...(picked ? { _listCost: listCost, _cost: listCost } : {}),
                  }));
                  setDirty(true);
                  scheduleSave();
                }}
              />
              <input
                value={item.product_name || ''}
                onChange={e => update(idx, 'product_name', e.target.value)}
                placeholder="Code"
                title="Supplier code for ordering — not shown on the customer's quote"
              />
              <input
                type="number" min="0.01" step="0.01"
                value={item.quantity}
                onChange={e => update(idx, 'quantity', e.target.value)}
              />
              <input
                type="number" min="0" step="0.01"
                value={item.unit_price}
                onChange={e => update(idx, 'unit_price', e.target.value)}
              />
              {costColumn && (
                <CostCell item={item} editable value={item._cost}
                  listValue={item._listCost}
                  onChange={v => update(idx, '_cost', v)} />
              )}
              <span className={styles.lineTotal}>
                ${((parseFloat(item.unit_price) || 0) * (parseFloat(item.quantity) || 0)).toFixed(2)}
              </span>
              <button className={styles.deleteBtn} style={{ position: 'static' }} onClick={() => removeRow(idx)}>✕</button>
            </>
          )}
        </div>
      ))}

      {!readonly && (
        <div className={styles.lineItemActions}>
          <button className={styles.btnSmall} onClick={addRow}>+ Add Line</button>
          {/* With autosave on this covers a row that can't save itself yet —
              one still waiting for a description. With it off it's the only
              way items get saved, so it stays visible rather than appearing
              only once something is dirty. */}
          {(dirty || !autoSave) && (
            <button className={styles.btnPrimary} onClick={handleSave} disabled={saving || !dirty}>
              {saving ? 'Saving…' : dirty ? 'Save Items' : 'Saved'}
            </button>
          )}
          <span className={styles.autosaveHint} style={dirty && !autoSave ? { color: '#b45309', fontWeight: 600 } : undefined}>
            {saving ? 'Saving…'
              : dirty ? '● Unsaved changes'
              : savedAt ? 'Saved' : ''}
          </span>
        </div>
      )}
    </div>
  );
}
