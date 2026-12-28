import { useState, useEffect, useRef, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import L from 'leaflet';
import { htmlToText } from '../../lib/richText';
import 'leaflet/dist/leaflet.css';
import api from '../../lib/api';
import { formatJobNumber } from '../../lib/formatJobNumber';
import styles from './Map.module.css';
import { overlayClose } from '../../lib/overlayClose';
import { getMapsKey, loadMapsScript } from '../../lib/googleMaps';

// Fix Leaflet's broken default icon paths when bundled with Vite
delete L.Icon.Default.prototype._getIconUrl;
L.Icon.Default.mergeOptions({
  iconRetinaUrl: new URL('leaflet/dist/images/marker-icon-2x.png', import.meta.url).href,
  iconUrl:       new URL('leaflet/dist/images/marker-icon.png',    import.meta.url).href,
  shadowUrl:     new URL('leaflet/dist/images/marker-shadow.png',  import.meta.url).href,
});

const STATUS_COLOURS = {
  pending:     '#6b7280',
  quoted:      '#0891b2',
  scheduled:   '#7c3aed',
  in_progress: '#d97706',
  complete:    '#16a34a',
  cancelled:   '#9ca3af',
};

const STATUS_LABELS = {
  pending: 'Pending', quoted: 'Quoted', scheduled: 'Scheduled',
  in_progress: 'In Progress', complete: 'Complete', cancelled: 'Cancelled',
};

// Default center: Auckland, NZ
const DEFAULT_CENTER = [-36.8485, 174.7633];

// Addresses Google couldn't find, remembered in this browser for 30 days so
// opening the Map doesn't pay to look them up again on every visit. Pressing
// Geocode still tries them all.
const NOT_FOUND_KEY = 'dekker.geocodeNotFound';
const NOT_FOUND_DAYS = 30;
function notFoundList() {
  try { return JSON.parse(localStorage.getItem(NOT_FOUND_KEY) || '{}'); } catch { return {}; }
}
function recentlyNotFound(address) {
  const at = notFoundList()[address.trim().toLowerCase()];
  return !!at && Date.now() - at < NOT_FOUND_DAYS * 864e5;
}
function notFound(address) {
  try {
    const list = notFoundList();
    list[address.trim().toLowerCase()] = Date.now();
    const keep = Object.entries(list).filter(([, at]) => Date.now() - at < NOT_FOUND_DAYS * 864e5).slice(-500);
    localStorage.setItem(NOT_FOUND_KEY, JSON.stringify(Object.fromEntries(keep)));
  } catch { /* private browsing: just look it up next time */ }
}

export default function MapPage() {
  const navigate = useNavigate();
  const mapRef      = useRef(null);   // DOM element
  const mapInstance = useRef(null);   // L.Map instance
  const markersRef  = useRef([]);

  const [jobs, setJobs]               = useState([]);
  const [loading, setLoading]         = useState(true);
  const [statusFilter, setStatusFilter] = useState('active');
  const [selectedJob, setSelectedJob] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [geocoding, setGeocoding]     = useState(false);
  const [geocodeMsg, setGeocodeMsg]   = useState('');
  // Google once a Maps key is set in Settings › Integrations (Kyle,
  // 28/12/2026), OpenStreetMap until then. undefined while finding out.
  const [mapsKey, setMapsKey]         = useState(undefined);
  const googleRef = useRef(null);     // window.google.maps once loaded
  useEffect(() => { getMapsKey().then(setMapsKey); }, []);

  useEffect(() => {
    api.get('/jobs', { params: { limit: 1000 } })
      .then(r => setJobs(r.data?.jobs || r.data || []))
      .finally(() => setLoading(false));
  }, []);

  // Initialise map once the DOM node is ready. The ref'd div only exists in
  // the post-loading render branch below, so this must re-run once `loading`
  // flips to false — with an empty dep array it fired only after the very
  // first render (while still showing the loading state), found mapRef.current
  // still null, and silently gave up for good, leaving the map blank forever.
  const [mapReady, setMapReady] = useState(0);
  useEffect(() => {
    if (!mapRef.current || mapInstance.current || mapsKey === undefined) return;
    if (mapsKey) {
      let dead = false;
      loadMapsScript(mapsKey).then(gm => {
        if (dead || !mapRef.current) return;
        googleRef.current = gm;
        mapInstance.current = new gm.Map(mapRef.current, {
          center: { lat: DEFAULT_CENTER[0], lng: DEFAULT_CENTER[1] }, zoom: 10,
          mapTypeControl: true, streetViewControl: false, fullscreenControl: false,
        });
        setMapReady(n => n + 1);
      }).catch(() => setMapsKey(null));   // Google wouldn't load: OpenStreetMap
      return () => { dead = true; mapInstance.current = null; };
    }
    mapInstance.current = L.map(mapRef.current, { zoomControl: true }).setView(DEFAULT_CENTER, 10);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      maxZoom: 19,
    }).addTo(mapInstance.current);
    setMapReady(n => n + 1);
    return () => {
      mapInstance.current?.remove();
      mapInstance.current = null;
    };
  }, [loading, mapsKey]);

  // Memoised so this only changes when the underlying job set or filters
  // actually change — not on every render (e.g. selecting a job on the map).
  // The marker-redraw effect below depends on this array by reference, so an
  // unmemoised new array on every render was wiping and rebuilding every
  // marker (and re-fitting the map's bounds) on each click, which destroyed
  // the just-opened popup before it was ever visible.
  const visibleJobs = useMemo(() => jobs.filter(j => {
    const matchesFilter =
      statusFilter === 'all'    ? true :
      statusFilter === 'active' ? !['complete','cancelled'].includes(j.status) :
      j.status === statusFilter;
    const q = searchQuery.toLowerCase();
    const matchesSearch = !q ||
      htmlToText(j.description).toLowerCase().includes(q) ||
      j.customer_name?.toLowerCase().includes(q) ||
      j.site_address?.toLowerCase().includes(q);
    return matchesFilter && matchesSearch;
  }), [jobs, statusFilter, searchQuery]);

  const jobsWithLocation    = visibleJobs.filter(j => j.site_lat && j.site_lng);
  const jobsWithoutLocation = visibleJobs.filter(j => !j.site_lat || !j.site_lng);

  // Re-draw markers whenever visible jobs change
  useEffect(() => {
    if (!mapInstance.current) return;
    markersRef.current.forEach(m => (m.remove ? m.remove() : m.setMap(null)));
    markersRef.current = [];

    const gm = mapsKey ? googleRef.current : null;
    if (gm) {
      const bounds = new gm.LatLngBounds();
      jobsWithLocation.forEach(job => {
        const position = { lat: parseFloat(job.site_lat), lng: parseFloat(job.site_lng) };
        const marker = new gm.Marker({
          position, map: mapInstance.current,
          title: [formatJobNumber(job), job.customer_name, job.site_address].filter(Boolean).join(' · '),
          icon: { path: gm.SymbolPath.CIRCLE, scale: 9, fillColor: STATUS_COLOURS[job.status] || '#6b7280',
            fillOpacity: 0.9, strokeColor: '#fff', strokeWeight: 2 },
        });
        marker.addListener('click', () => setSelectedJob(job));
        markersRef.current.push(marker);
        bounds.extend(position);
      });
      if (jobsWithLocation.length) {
        mapInstance.current.fitBounds(bounds, 40);
        if (jobsWithLocation.length === 1) mapInstance.current.setZoom(15);
      }
      return;
    }

    const bounds = [];
    jobsWithLocation.forEach(job => {
      const lat = parseFloat(job.site_lat);
      const lng = parseFloat(job.site_lng);
      const colour = STATUS_COLOURS[job.status] || '#6b7280';
      const marker = L.circleMarker([lat, lng], {
        radius: 10, fillColor: colour, fillOpacity: 0.9,
        color: 'white', weight: 2,
      }).addTo(mapInstance.current);

      marker.on('click', () => setSelectedJob(job));
      markersRef.current.push(marker);
      bounds.push([lat, lng]);
    });

    if (bounds.length) {
      mapInstance.current.fitBounds(bounds, { padding: [40, 40], maxZoom: 15 });
    }
  }, [visibleJobs, mapReady, mapsKey]);

  // With Google, every job with an address and no pin yet is found and
  // pinned when the map opens (Kyle, 28/12/2026), so the whole team's work
  // is on the map without anyone pressing Geocode. Once found it's kept on
  // the site, so each address is only looked up once. At most this many a
  // visit, to stay well inside Google's free allowance.
  const AUTO_PLOT_MAX = 200;
  const autoPlotted = useRef(false);
  useEffect(() => {
    if (!mapsKey || !mapReady || !googleRef.current || autoPlotted.current || geocoding) return;
    autoPlotted.current = true;
    const missing = jobs.filter(j => (!j.site_lat || !j.site_lng) && j.site_address && !recentlyNotFound(j.site_address)).slice(0, AUTO_PLOT_MAX);
    if (missing.length) geocodeJobs(missing);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapsKey, mapReady, jobs]);

  async function geocodeJobs(list = jobsWithoutLocation) {
    setGeocoding(true);
    setGeocodeMsg('');
    let updated = 0;
    let failed  = 0;
    // Jobs at the same address (repeat visits, one site) share one lookup.
    const seen = new Map();
    for (const job of list) {
      if (!job.site_address) continue;
      const addrKey = job.site_address.trim().toLowerCase();
      if (seen.get(addrKey) === false) { failed++; continue; }
      try {
        // With Google, found in the browser and the point sent to be kept.
        let found = seen.get(addrKey) || null;
        if (!found && mapsKey && googleRef.current) {
          const { results } = await new googleRef.current.Geocoder()
            .geocode({ address: job.site_address, region: 'nz' }).catch(() => ({ results: [] }));
          const loc = results?.[0]?.geometry?.location;
          if (loc) found = { lat: loc.lat(), lng: loc.lng() };
        }
        const { data } = await api.post('/jobs/geocode', {
          address: job.site_address,
          site_id: job.site_id,
          job_id: job.id,
          ...(found || {}),
        });
        if (data.lat) {
          seen.set(addrKey, { lat: data.lat, lng: data.lng });
          setJobs(prev => prev.map(j =>
            j.id === job.id ? { ...j, site_lat: data.lat, site_lng: data.lng } : j
          ));
          updated++;
        } else { failed++; seen.set(addrKey, false); notFound(job.site_address); }
      } catch (e) {
        failed++;
        if (e?.response?.status === 404) { seen.set(addrKey, false); notFound(job.site_address); }
      }
      // Nominatim requires 1 req/sec; Google asks less of us.
      await new Promise(r => setTimeout(r, mapsKey ? 150 : 1100));
    }
    setGeocoding(false);
    setGeocodeMsg(
      updated > 0
        ? `✓ ${updated} job${updated !== 1 ? 's' : ''} plotted${failed > 0 ? `, ${failed} address${failed !== 1 ? 'es' : ''} not found` : ''}`
        : `No addresses could be geocoded${failed > 0 ? ` (${failed} not found)` : ''}`
    );
    setTimeout(() => setGeocodeMsg(''), 6000);
  }

  if (loading) return <div className={styles.page}><div className={styles.loading}>Loading…</div></div>;

  return (
    <div className={styles.page}>
      <div className={styles.pageHeader}>
        <div>
          <h1 className={styles.pageTitle}>Map</h1>
          <p className={styles.pageSubtitle}>
            {jobsWithLocation.length} of {visibleJobs.length} jobs plotted
          </p>
        </div>
        <div className={styles.headerActions}>
          {geocodeMsg && <span className={styles.geocodeMsg}>{geocodeMsg}</span>}
          {jobsWithoutLocation.filter(j => j.site_address).length > 0 && (
            <button className={styles.btnSecondary} onClick={() => geocodeJobs()} disabled={geocoding}>
              {geocoding
                ? `Geocoding… (${jobsWithoutLocation.filter(j=>j.site_address).length} remaining)`
                : `📍 Geocode ${jobsWithoutLocation.filter(j=>j.site_address).length} missing`}
            </button>
          )}
        </div>
      </div>

      {/* Status filter chips */}
      <div className={styles.controls}>
        <div className={styles.statusFilters}>
          {[
            { key: 'active', label: 'Active Jobs' },
            { key: 'all',    label: 'All Jobs' },
            ...Object.entries(STATUS_LABELS).map(([k, l]) => ({ key: k, label: l })),
          ].map(f => (
            <button key={f.key}
              className={`${styles.filterBtn} ${statusFilter === f.key ? styles.filterBtnActive : ''}`}
              onClick={() => setStatusFilter(f.key)}>
              {STATUS_COLOURS[f.key] && (
                <span className={styles.filterDot} style={{ background: STATUS_COLOURS[f.key] }} />
              )}
              {f.label}
            </button>
          ))}
        </div>
        <input type="search" className={styles.searchInput}
          placeholder="Search jobs, customers, addresses…"
          value={searchQuery} onChange={e => setSearchQuery(e.target.value)} />
      </div>

      {/* Map + sidebar */}
      <div className={styles.mapLayout}>
        <div className={styles.mapWrap}>
          <div ref={mapRef} className={styles.leafletMap} />
        </div>

        <div className={styles.sidebar}>
          <div className={styles.sidebarHeader}>
            <span>{visibleJobs.length} jobs</span>
            {jobsWithoutLocation.length > 0 && (
              <span className={styles.missingHint}>{jobsWithoutLocation.length} without location</span>
            )}
          </div>
          <div className={styles.jobList}>
            {visibleJobs.map(job => (
              <div key={job.id}
                className={`${styles.jobCard} ${selectedJob?.id === job.id ? styles.jobCardSelected : ''}`}
                onClick={() => navigate(`/jobs/${job.id}`)}>
                <div className={styles.jobCardTop}>
                  <span className={styles.jobNum}>{formatJobNumber(job)}</span>
                  <span className={styles.badge}
                    style={{ background: STATUS_COLOURS[job.status] + '18', color: STATUS_COLOURS[job.status] }}>
                    {STATUS_LABELS[job.status] || job.status}
                  </span>
                </div>
                <div className={styles.jobTitle}>{htmlToText(job.description) || '—'}</div>
                <div className={styles.jobMeta}>{job.customer_name}</div>
                {job.site_address ? (
                  <div className={styles.jobAddr}>
                    <span className={job.site_lat ? styles.pinGreen : styles.pinGrey}>●</span>
                    {job.site_address}
                  </div>
                ) : (
                  <div className={`${styles.jobAddr} ${styles.noAddr}`}>No address</div>
                )}
              </div>
            ))}
            {visibleJobs.length === 0 && (
              <div className={styles.emptyList}>No jobs match this filter.</div>
            )}
          </div>
        </div>
      </div>

      {/* Preview panel for a clicked marker */}
      {selectedJob && (
        <div className={styles.previewOverlay} {...overlayClose(() => setSelectedJob(null))}>
          <div className={styles.previewPanel} onClick={e => e.stopPropagation()}>
            <div className={styles.previewHeader}>
              <span className={styles.jobNum}>{formatJobNumber(selectedJob)}</span>
              <button className={styles.previewClose} onClick={() => setSelectedJob(null)}>✕</button>
            </div>
            <div className={styles.previewTitle}>{htmlToText(selectedJob.description) || 'Job'}</div>
            <div className={styles.previewRow}>
              <span className={styles.previewLabel}>Customer</span>
              <span className={styles.previewValue}>{selectedJob.customer_name || '—'}</span>
            </div>
            <div className={styles.previewRow}>
              <span className={styles.previewLabel}>Type</span>
              <span className={styles.previewValue} style={{ textTransform: 'capitalize' }}>{selectedJob.type?.replace('_', ' ') || '—'}</span>
            </div>
            <div className={styles.previewRow}>
              <span className={styles.previewLabel}>Status</span>
              <span className={styles.badge}
                style={{ background: STATUS_COLOURS[selectedJob.status] + '18', color: STATUS_COLOURS[selectedJob.status] }}>
                {STATUS_LABELS[selectedJob.status] || selectedJob.status}
              </span>
            </div>
            <div className={styles.previewRow}>
              <span className={styles.previewLabel}>Address</span>
              <span className={styles.previewValue}>{selectedJob.site_address || '—'}</span>
            </div>
            {selectedJob.scheduled_date && (
              <div className={styles.previewRow}>
                <span className={styles.previewLabel}>Scheduled</span>
                <span className={styles.previewValue}>{new Date(selectedJob.scheduled_date).toLocaleDateString('en-NZ')}</span>
              </div>
            )}
            <div className={styles.previewActions}>
              <button className={styles.btnSecondary} onClick={() => setSelectedJob(null)}>Close</button>
              <button className={styles.btnPrimary} onClick={() => navigate(`/jobs/${selectedJob.id}`)}>Open Job →</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
