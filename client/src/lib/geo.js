// Plain geometry and address helpers for the map (Kyle, 28/12/2026), kept
// apart from anything that talks to a server so they can be tested alone.

/** Each straight length between taps, in metres to the nearest 0.1. */
export function runsOf(pts, g) {
  const out = [];
  for (let i = 1; i < pts.length; i++) {
    const m = g?.geometry?.spherical
      ? g.geometry.spherical.computeDistanceBetween(pts[i - 1], pts[i])
      : haversine(pts[i - 1], pts[i]);
    const r = Math.round(m * 10) / 10;
    if (r > 0) out.push(r);
  }
  return out;
}
export function haversine(a, b) {
  const R = 6371008.8; const rad = x => (x * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat); const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Google's address, split up the way the app's forms want it. */
export function addressFromPlace(place) {
  const parts = place?.addressComponents || [];
  const get = (...types) => parts.find(c => types.some(t => c.types?.includes(t)))?.longText || '';
  const street = [get('subpremise') && `${get('subpremise')}/`, get('street_number'), get('route')]
    .filter(Boolean).join(' ').replace('/ ', '/');
  return {
    street: street || (place?.formattedAddress || '').split(',')[0],
    city: get('sublocality_level_1', 'sublocality', 'locality', 'postal_town'),
    region: get('administrative_area_level_1').replace(/ Region$/, ''),
    postcode: get('postal_code'),
    country: get('country') || 'New Zealand',
    formatted: place?.formattedAddress || '',
    lat: place?.location?.latitude ?? null,
    lng: place?.location?.longitude ?? null,
  };
}
