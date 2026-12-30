// The satellite or photo backdrop under a drawing (Kyle, 28/12/2026), shared
// by the job drawing tool and the calculators' drawing pads.

// How many metres across a 640-pixel Google satellite picture covers at a zoom,
// at this latitude (Web Mercator: 156,543m a pixel at zoom 0 on the equator).
export function satelliteMetres(lat, zoom) {
  const at = Number.isFinite(lat) ? lat : -36.85;
  return (640 * 156543.03392 * Math.cos((at * Math.PI) / 180)) / 2 ** zoom;
}

// The backdrop as the planner draws it. The satellite picture's address is
// built here, with the key, and never stored.
export function backdropFor(b, key) {
  if (!b) return null;
  if (b.kind === 'satellite') {
    if (!key) return null;
    const href = 'https://maps.googleapis.com/maps/api/staticmap?'
      + `center=${b.lat},${b.lng}&zoom=${b.zoom}&size=640x640&scale=2&maptype=satellite&key=${encodeURIComponent(key)}`;
    return { href, x0: b.x0, y0: b.y0, widthM: b.widthM, heightM: b.heightM, opacity: b.opacity };
  }
  if (b.kind === 'photo' && b.href) return { href: b.href, x0: b.x0, y0: b.y0, widthM: b.widthM, heightM: b.heightM, opacity: b.opacity };
  return null;
}
