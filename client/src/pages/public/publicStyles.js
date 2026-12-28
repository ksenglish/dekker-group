// Shared look for the small customer pages (pick a service date, referral).
// Matches the installation booking page.
export const s = {
  page: { minHeight: '100vh', background: '#f8fafc', padding: '32px 12px', fontFamily: 'Inter, system-ui, sans-serif', color: '#0f172a' },
  card: { maxWidth: 620, margin: '0 auto', background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10, padding: '28px' },
  title: { fontSize: 24, fontWeight: 800, margin: '0 0 6px' },
  muted: { color: '#64748b', fontSize: 14, lineHeight: 1.5 },
  grid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: 10, marginTop: 18 },
  date: sel => ({
    padding: '12px 14px', borderRadius: 8, cursor: 'pointer', textAlign: 'left', fontSize: 15,
    border: sel ? '2px solid #0f172a' : '1px solid #cbd5e1', background: sel ? '#f1f5f9' : '#fff', fontWeight: sel ? 700 : 500,
  }),
  label: { display: 'block', fontSize: 14, fontWeight: 600, margin: '14px 0 6px' },
  input: { width: '100%', boxSizing: 'border-box', padding: '10px 12px', border: '1px solid #cbd5e1', borderRadius: 6, fontSize: 15, fontFamily: 'inherit' },
  btn: { marginTop: 20, padding: '12px 20px', borderRadius: 6, background: '#0f172a', color: '#fff', border: 'none', fontWeight: 700, fontSize: 15, cursor: 'pointer' },
  ok: { marginTop: 8, padding: 16, background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: 8, color: '#166534', fontSize: 15 },
  err: { marginTop: 14, padding: 12, background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 8, color: '#991b1b', fontSize: 14 },
};

export const longDate = d => new Date(`${d}T00:00:00Z`)
  .toLocaleDateString('en-NZ', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
