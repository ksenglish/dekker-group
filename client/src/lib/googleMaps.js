// Google Maps, in place of OpenStreetMap once a key is pasted in Settings ›
// Integrations (Kyle, 28/12/2026). With no key, callers carry on with
// OpenStreetMap as before.
//
// Kept to what stays inside Google's free monthly allowance for a business
// this size:
//   - address search starts at 4 characters and waits for a pause in typing;
//   - one Places session token from the first keystroke to the address picked,
//     so the whole search is billed as one session, not per keystroke;
//   - the map script is loaded once, only on the pages that show a map.
// APIs the key needs enabled: Maps JavaScript API, Places API (New).
import api from './api';
import { addressFromPlace } from './geo';

export { addressFromPlace };

let keyPromise = null;
/** The browser key, or null for OpenStreetMap. Asked for once per page load. */
export function getMapsKey() {
  if (!keyPromise) {
    keyPromise = api.get('/settings/maps').then(r => r.data?.apiKey || null).catch(() => null);
  }
  return keyPromise;
}
/** After the key is changed in Settings. */
export function forgetMapsKey() { keyPromise = null; }

export const MIN_CHARS = 4;
export const PAUSE_MS = 350;

export function newSessionToken() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  return `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`;
}

/** Address suggestions in New Zealand: [{ id, main, sub }]. */
export async function placeSuggestions(input, { key, sessionToken, signal }) {
  const res = await fetch('https://places.googleapis.com/v1/places:autocomplete', {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key },
    body: JSON.stringify({ input, sessionToken, includedRegionCodes: ['nz'], languageCode: 'en' }),
  });
  if (!res.ok) throw new Error(`Places ${res.status}`);
  const data = await res.json();
  return (data.suggestions || []).map(s => s.placePrediction).filter(Boolean).map(p => ({
    id: p.placeId,
    main: p.structuredFormat?.mainText?.text || p.text?.text || '',
    sub: p.structuredFormat?.secondaryText?.text || '',
  }));
}

/**
 * The address picked, split up the way the app's forms want it, with where
 * it is. Ends the session the token belongs to.
 */
export async function placeAddress(placeId, { key, sessionToken }) {
  const res = await fetch(`https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}?sessionToken=${encodeURIComponent(sessionToken)}`, {
    headers: { 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': 'addressComponents,formattedAddress,location' },
  });
  if (!res.ok) throw new Error(`Places ${res.status}`);
  return addressFromPlace(await res.json());
}

let scriptPromise = null;
/** The Maps JavaScript API, loaded once. Resolves with window.google.maps. */
export function loadMapsScript(key, libraries = ['geometry']) {
  if (typeof window === 'undefined') return Promise.reject(new Error('No browser'));
  if (window.google?.maps?.Map) return Promise.resolve(window.google.maps);
  if (!scriptPromise) {
    scriptPromise = new Promise((resolve, reject) => {
      const cb = `__dekkerMaps${Date.now()}`;
      window[cb] = () => { resolve(window.google.maps); delete window[cb]; };
      const s = document.createElement('script');
      s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&libraries=${libraries.join(',')}&loading=async&callback=${cb}`;
      s.async = true;
      s.onerror = () => { scriptPromise = null; reject(new Error('Google Maps could not load')); };
      document.head.appendChild(s);
    });
  }
  return scriptPromise;
}
