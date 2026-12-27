import { useState, useEffect, useRef } from 'react';
import styles from './AddressAutocomplete.module.css';
import { getMapsKey, placeSuggestions, placeAddress, newSessionToken, MIN_CHARS, PAUSE_MS } from '../lib/googleMaps';

// Google Places once a Maps key is set in Settings › Integrations (Kyle,
// 28/12/2026); until then Nominatim (OpenStreetMap), free and NZ-restricted.
const NOMINATIM = 'https://nominatim.openstreetmap.org/search';

// mapsKey: given by a page that isn't signed in (the online fence
// calculator); left out, the signed-in app's key is asked for.
export default function AddressAutocomplete({ value, onChange, onSelect, placeholder = 'Start typing an address…', mapsKey }) {
  const [query, setQuery] = useState(value || '');
  const [results, setResults] = useState([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const debounceRef = useRef(null);
  const containerRef = useRef(null);
  const [key, setKey] = useState(mapsKey === undefined ? null : mapsKey);
  const sessionRef = useRef(null);
  const abortRef = useRef(null);
  useEffect(() => {
    if (mapsKey !== undefined) { setKey(mapsKey); return undefined; }
    let live = true;
    getMapsKey().then(k => { if (live) setKey(k); });
    return () => { live = false; };
  }, [mapsKey]);

  // Keep query in sync if parent changes value
  useEffect(() => { setQuery(value || ''); }, [value]);

  // Close dropdown on outside click
  useEffect(() => {
    function handler(e) {
      if (containerRef.current && !containerRef.current.contains(e.target)) setOpen(false);
    }
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  function handleChange(e) {
    const q = e.target.value;
    setQuery(q);
    onChange(q); // keep parent field value in sync as user types

    clearTimeout(debounceRef.current);
    if (q.length < (key ? MIN_CHARS : 3)) { setResults([]); setOpen(false); return; }

    if (key) {
      debounceRef.current = setTimeout(async () => {
        if (!sessionRef.current) sessionRef.current = newSessionToken();
        abortRef.current?.abort();
        const ctl = new AbortController(); abortRef.current = ctl;
        setLoading(true);
        try {
          const list = await placeSuggestions(q, { key, sessionToken: sessionRef.current, signal: ctl.signal });
          setResults(list.map(r => ({ google: true, place_id: r.id, main: r.main, sub: r.sub })));
          setOpen(list.length > 0);
        } catch (e) {
          if (e.name !== 'AbortError') setResults([]);
        } finally {
          setLoading(false);
        }
      }, PAUSE_MS);
      return;
    }

    debounceRef.current = setTimeout(async () => {
      setLoading(true);
      try {
        const params = new URLSearchParams({
          q, countrycodes: 'nz', format: 'json',
          addressdetails: '1', limit: '6',
        });
        const res = await fetch(`${NOMINATIM}?${params}`, {
          headers: { 'Accept-Language': 'en', 'User-Agent': 'DekkerApp/1.0' },
        });
        const data = await res.json();
        setResults(data);
        setOpen(data.length > 0);
      } catch {
        setResults([]);
      } finally {
        setLoading(false);
      }
    }, 400);
  }

  async function handlePick(result) {
    if (result.google) {
      setOpen(false); setResults([]); setQuery(result.main);
      const token = sessionRef.current || newSessionToken();
      sessionRef.current = null;   // the session ends with the address picked
      try {
        const a = await placeAddress(result.place_id, { key, sessionToken: token });
        setQuery(a.street);
        onSelect({ street: a.street, city: a.city, region: a.region, postcode: a.postcode, country: a.country },
          { lat: a.lat, lng: a.lng, formatted: a.formatted });
      } catch {
        onSelect({ street: result.main, city: '', region: '', postcode: '', country: 'New Zealand' });
      }
      return;
    }
    const a = result.address || {};

    // Build street: house number + road
    const street = [a.house_number, a.road].filter(Boolean).join(' ');

    // City: prefer suburb, town, city, village in that order
    const city = a.suburb || a.quarter || a.city_district || a.town || a.city || a.village || '';

    // Region: strip " Region" suffix that NZ uses
    const region = (a.state || '').replace(/ Region$/, '').replace(/ District$/, '');

    const postcode = a.postcode || '';
    const country  = a.country || 'New Zealand';

    // Display label for the street field
    const displayStreet = street || result.display_name.split(',')[0];

    setQuery(displayStreet);
    setOpen(false);
    setResults([]);

    onSelect({ street: displayStreet, city, region, postcode, country });
  }

  return (
    <div className={styles.wrap} ref={containerRef}>
      <div className={styles.inputWrap}>
        <input
          type="text"
          className={styles.input}
          value={query}
          onChange={handleChange}
          onFocus={() => results.length > 0 && setOpen(true)}
          placeholder={placeholder}
          autoComplete="off"
        />
        {loading && <span className={styles.spinner}>⟳</span>}
      </div>
      {open && results.length > 0 && (
        <ul className={styles.dropdown}>
          {results.map(r => (
            <li key={r.place_id} className={styles.option} onMouseDown={() => handlePick(r)}>
              <span className={styles.optionMain}>{r.google ? r.main : r.display_name.split(',').slice(0, 2).join(',')}</span>
              <span className={styles.optionSub}>{r.google ? r.sub : r.display_name.split(',').slice(2).join(',').trim()}</span>
            </li>
          ))}
          <li className={styles.attribution}>{results[0]?.google ? 'Powered by Google' : '© OpenStreetMap contributors'}</li>
        </ul>
      )}
    </div>
  );
}
