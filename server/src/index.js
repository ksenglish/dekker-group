require('dotenv').config();
const express = require('express');
const cors = require('cors');
const compression = require('compression');
const cookieParser = require('cookie-parser');
const path = require('path');
const pool = require('./db/pool');
const { runMigrations } = require('./db/migrate');
const { configureImageMemory } = require('./utils/imageMemory');
const {
  trackRequests, startMemoryWatch, memorySnapshot, installShutdownHandlers,
} = require('./services/instanceHealth');

const authRoutes = require('./routes/auth');
const userRoutes = require('./routes/users');
const customerRoutes = require('./routes/customers');
const jobRoutes = require('./routes/jobs');
const scheduleRoutes = require('./routes/schedules');
const calendarNoteRoutes = require('./routes/calendarNotes');
const quoteRoutes = require('./routes/quotes');
const invoiceRoutes = require('./routes/invoices');
const settingsRoutes = require('./routes/settings');
const productRoutes = require('./routes/products');
const timesheetRoutes = require('./routes/timesheets');
const reportRoutes = require('./routes/reports');
const scanRoutes = require('./routes/scan');
const presenterRoutes = require('./routes/presenter');
const leadRoutes = require('./routes/leads');
const emailTemplateRoutes = require('./routes/emailTemplates');
const hubRoutes = require('./routes/hub');
const xeroRoutes = require('./routes/xero');
const xeroWebhookRoutes = require('./routes/xero-webhook');
const invoiceInboxRoutes = require('./routes/invoiceInbox');
const subcontractorRoutes = require('./routes/subcontractors');
const todoRoutes = require('./routes/todos');
const stockRoutes = require('./routes/stock');
const costRoutes = require('./routes/costs');
const publicRoutes = require('./routes/public');
const websiteRoutes = require('./routes/website');
const appConsoleRoutes = require('./routes/appConsole');

const app = express();
// SERVER_PORT takes priority so a PORT already exported for the client dev
// server (e.g. by local tooling) can't make the API try to bind the same port.
// Render only ever sets PORT, so production is unaffected.
const PORT = process.env.SERVER_PORT || process.env.PORT || 3001;

const { securityHeaders, authLimiter, webhookLimiter, publicLimiter } = require('./middleware/security');

app.use(securityHeaders);
app.use(compression()); // gzip all responses — cuts bandwidth 60-80%
// Exact addresses only. This used to accept anything ending in .pages.dev or
// .onrender.com — but anyone can put a page on either for free, and with
// credentials allowed such a page could call /api/auth/refresh with a
// logged-in person's cookie and read back a working access token. Add another
// address with CORS_EXTRA_ORIGINS (comma-separated, full https:// origins).
function withProtocol(raw) {
  // CLIENT_URL from Render's fromService may come without protocol — normalise
  return raw.startsWith('http') ? raw : `https://${raw}`;
}
const allowedOrigins = new Set([
  'http://localhost:5173',
  'http://localhost:3001',
  'https://app.dekkerair.co.nz',
  'https://dekker-group.onrender.com',
  ...[process.env.CLIENT_URL, ...(process.env.CORS_EXTRA_ORIGINS || '').split(',')]
    .map(s => (s || '').trim().replace(/\/+$/, ''))
    .filter(Boolean)
    .map(withProtocol),
]);
const restrictedCors = cors({
  origin: (origin, callback) => {
    if (!origin) return callback(null, true); // same-origin / non-browser requests
    // false rather than an error: the browser gets no CORS headers and refuses
    // to hand the response to the page, without the request turning into a 500.
    callback(null, allowedOrigins.has(origin));
  },
  credentials: true,
});
// The lead webhook is a public contact-form endpoint hit from external websites
// (e.g. the Dekker Air site), so it allows any origin; everything else stays restricted.
// /api/public is the same deal — read-only marketing-site data.
const publicCors = cors();
app.use((req, res, next) => {
  if (req.path.startsWith('/api/leads/webhook') || req.path.startsWith('/api/public/')) {
    return publicCors(req, res, next);
  }
  return restrictedCors(req, res, next);
});
// Xero webhook needs the raw request bytes for HMAC signature verification,
// so it's mounted with its own body parser ahead of the shared express.json()
// below — the handler always sends a response itself, so this request never
// reaches the generic JSON parser.
app.use('/api/xero/webhook', express.raw({ type: 'application/json' }), xeroWebhookRoutes);
// Stripe's webhook is signed over the raw bytes too (routes/stripe.js).
app.use('/api/stripe', express.raw({ type: 'application/json', limit: '1mb' }), require('./routes/stripe'));

// Before the body parsers, so a request that dies parsing a large upload is
// still counted among what was in flight when memory went up.
app.use(trackRequests());

// Rate limits on everything that answers without a login. Signed-in routes
// are left alone: the whole office shares one address, and a token is
// already needed to reach them.
['/api/auth/login', '/api/auth/verify-otp', '/api/auth/resend-otp',
  '/api/auth/forgot-password', '/api/auth/set-password', '/api/auth/reset-token']
  .forEach(p => app.use(p, authLimiter));
app.use('/api/leads/webhook', webhookLimiter);
app.use(['/api/public', '/api/quotes/public', '/api/invoices/public', '/api/jobs/service-report/public',
  '/api/jobs/work-programme/public'], publicLimiter);

app.use(express.json({ limit: '15mb' }));
app.use(cookieParser());

app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/customers', customerRoutes);
app.use('/api/jobs', jobRoutes);
app.use('/api/schedules', scheduleRoutes);
app.use('/api/calendar-notes', calendarNoteRoutes);
app.use('/api/quotes', quoteRoutes);
app.use('/api/invoices', invoiceRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/products', productRoutes);
app.use('/api/timesheets', timesheetRoutes);
app.use('/api/reports', reportRoutes);
app.use('/api/scan', scanRoutes);
app.use('/api/presenter', presenterRoutes);
app.use('/api/leads', leadRoutes);
app.use('/api/email-templates', emailTemplateRoutes);
app.use('/api/hub', hubRoutes);
app.use('/api/xero', xeroRoutes);
app.use('/api/invoice-inbox', invoiceInboxRoutes);
app.use('/api/subcontractors', subcontractorRoutes);
app.use('/api/todos', todoRoutes);
app.use('/api/stock', stockRoutes);
app.use('/api/costs', costRoutes);
app.use('/api/fuel', require('./routes/fuel'));
// The Fence calculator online and its emails (Kyle, 28/12/2026). Its public
// half sits under /api/public, so it has the open CORS and the rate limit.
const fenceCalc = require('./routes/fenceCalc');
app.use('/api/public/fence', fenceCalc.open);
app.use('/api/fence-calculator', fenceCalc.staff);
app.use('/api/public', publicRoutes);
app.use('/api/website', websiteRoutes);
app.use('/api/app-console', appConsoleRoutes);
app.use('/api/marketing', require('./routes/marketing'));
app.use('/api/forms', require('./routes/forms'));
app.use('/api/search', require('./routes/search'));
app.use('/api/assistant', require('./routes/assistant'));
app.use('/api/claudia', require('./routes/claudia'));
app.use('/api/payroll', require('./routes/payroll'));
app.use('/api/spend', require('./routes/spend'));
app.use('/api/recycle-bin', require('./routes/recycleBin'));
app.use('/api/automations', require('./routes/automations'));

// Reports memory as well as the database. A health check that only says
// "the database answered" cannot tell you the instance is about to be killed
// for the thing that actually keeps killing it.
app.get('/api/health', async (req, res) => {
  const memory = memorySnapshot();
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'ok', db: 'connected', memory });
  } catch {
    res.status(500).json({ status: 'error', db: 'disconnected', memory });
  }
});

// Serve built React app in production
if (process.env.NODE_ENV === 'production') {
  const clientDist = path.join(__dirname, '../../client/dist');
  // Hashed assets (JS/CSS/images) are safe to cache for 1 year
  app.use('/assets', express.static(path.join(clientDist, 'assets'), {
    maxAge: '1y', immutable: true,
  }));
  // Everything else (index.html, sw.js) must revalidate
  app.use(express.static(clientDist, { maxAge: 0 }));
  app.get('*', (req, res) => {
    res.sendFile(path.join(clientDist, 'index.html'));
  });
}

async function start() {
  if (process.env.NODE_ENV === 'production') {
    console.log('Running migrations…');
    await runMigrations();
  }
  // Tables added after the recycle bin was set up get its triggers too.
  await require('./services/recycleBin').install();
  const server = app.listen(PORT, () => {
    console.log(`Dekker Group server running on http://localhost:${PORT}`);
    // Worth saying out loud — the fallback works, so a missing credential is
    // otherwise invisible until a large drawing fails to store.
    console.log(require('./services/fileStore').isConfigured()
      ? 'Attachments: object storage configured'
      : 'Attachments: no object storage configured, storing in the database (large files will fail)');
    const image = configureImageMemory();
    if (image) console.log(`Images: ${image.concurrency} at a time, libvips cache off`);
    startMemoryWatch();
    require('./services/siteVisitSweep').startSiteVisitSweep();
    require('./services/stalledJobSweep').startStalledJobSweep();
    require('./services/jobReminders').startJobReminders();
    require('./services/bookingConfirm').startBookingNotices();
    require('./services/billAutoSend').startBillAutoSend();
    require('./services/longRunningTimers').startTimerNudge();
    require('./services/backupWatch').startBackupWatch();
    require('./services/claudia/worker').startClaudia();
    require('./services/automationWorker').startAutomations();
    require('./services/xeroPaymentSync').startXeroPaymentCheck();
  });
  // A deploy or a restart should finish what it is serving first — being cut
  // off mid-response is what the team sees as the app "crashing".
  installShutdownHandlers(server, pool);
}

// Catch unhandled async errors in route handlers (Express 4 doesn't catch these automatically)
app.use((err, req, res, next) => {
  console.error('Unhandled route error:', err);
  if (res.headersSent) return next(err);
  // Errors deliberately raised with a status (bad JSON, a body too large)
  // carry a message meant for the caller. Anything else is a crash, and its
  // message can name tables, columns or file paths — that stays in the log.
  const status = err.status || err.statusCode;
  if (status && status >= 400 && status < 500) {
    return res.status(status).json({ error: err.expose ? err.message : 'Bad request' });
  }
  res.status(500).json({ error: 'Server error' });
});

start().catch(err => { console.error('Startup failed:', err); process.exit(1); });
