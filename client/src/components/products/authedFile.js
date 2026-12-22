import { useState, useEffect } from 'react';
import api from '../../lib/api';

// Product images and brochures sit behind the same authentication as
// everything else, and an <img src> or <object data> can't send a bearer
// token — so the bytes come through the API client and become an object URL.
//
// Results are cached for the life of the page, and in-flight requests are
// shared, so a grid of forty tiles makes one request per file rather than
// forty for the same picture.
const cache = new Map();   // path -> { url, type }
const pending = new Map(); // path -> Promise<{ url, type }>

export function loadAuthedFile(path) {
  if (cache.has(path)) return Promise.resolve(cache.get(path));
  if (pending.has(path)) return pending.get(path);

  const request = api.get(path, { responseType: 'blob' })
    .then(res => {
      const blob = res.data;
      // The blob's own type is what decides how to display it — the URL has no
      // extension to go on, and a brochure is as likely to be an image as a PDF.
      const entry = { url: URL.createObjectURL(blob), type: blob.type || '' };
      cache.set(path, entry);
      return entry;
    })
    .finally(() => pending.delete(path));

  pending.set(path, request);
  return request;
}

export const cachedAuthedFile = path => cache.get(path) || null;

// The same bytes as a data: URL rather than an object URL.
//
// Copying a product has to hand the new one its own picture, not a reference
// to the original's — two products sharing a stored file means deleting one
// takes the other's image with it. A data: URL is what the save path reads as
// a genuine upload, so the copy gets a file of its own.
export async function fetchAsDataUrl(path) {
  const { data: blob } = await api.get(path, { responseType: 'blob' });
  if (!blob || !blob.size) return '';
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

// The same bytes as an object URL, fetched fresh every time.
//
// The cache above is keyed on the path, and a product's image path does not
// change when its image does — so the editor, which is the one place images
// get replaced, asks for its own copy rather than being handed the picture it
// has just overwritten. The caller owns the URL and revokes it.
export async function fetchAuthedObjectUrl(path) {
  const { data: blob } = await api.get(path, { responseType: 'blob' });
  return { url: URL.createObjectURL(blob), type: blob.type || '' };
}

/**
 * A file behind authentication, as a URL an <img> can use.
 *
 * Product photos, brochures and Marketing Library files all sit behind the
 * same bearer token, and all of them end up in an <img src> sooner or later.
 * Pass null for the path to show nothing without breaking the rule about
 * where hooks may be called.
 */
export function useAuthedUrl(path) {
  const [url, setUrl] = useState(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!path) { setUrl(null); setFailed(false); return undefined; }
    let cancelled = false;
    setUrl(null); setFailed(false);
    loadAuthedFile(path)
      .then(f => { if (!cancelled) setUrl(f.url); })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [path]);
  return { url, failed };
}
