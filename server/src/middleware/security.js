const helmet = require('helmet');
const { rateLimit, ipKeyGenerator } = require('express-rate-limit');

// Standard browser protections: no MIME sniffing, no framing by other sites,
// HTTPS remembered (HSTS), referrers trimmed, the X-Powered-By banner gone.
//
// Left off or loosened on purpose:
// - contentSecurityPolicy: the React build, PDFs, map tiles and R2 links have
//   never been inventoried, and a wrong policy blanks the app for everyone.
// - crossOriginResourcePolicy 'cross-origin': the marketing site loads
//   /api/public/website/media images from another origin.
// - crossOriginOpenerPolicy 'same-origin-allow-popups': Xero sign-in and
//   printing open windows that still need to talk back to the app.
// - crossOriginEmbedderPolicy: would block every image not served with CORP.
const securityHeaders = helmet({
  contentSecurityPolicy: false,
  crossOriginEmbedderPolicy: false,
  crossOriginResourcePolicy: { policy: 'cross-origin' },
  crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
  // helmet's default is no-referrer, but OpenStreetMap refuses tile requests
  // that carry no Referer. This sends only the site name to other sites,
  // never the page path (which can contain job and quote ids).
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
});

// The app sits behind Cloudflare and Render's proxy, so req.ip is a proxy.
// Cloudflare's header is the real visitor; otherwise the first forwarded
// address, which is what the login audit log already records.
function clientIp(req) {
  return req.headers['cf-connecting-ip']
    || req.headers['x-forwarded-for']?.split(',')[0]?.trim()
    || req.ip
    || 'unknown';
}

function limiter({ windowMinutes, max, message }) {
  return rateLimit({
    windowMs: windowMinutes * 60 * 1000,
    limit: max,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    // ipKeyGenerator groups an IPv6 address by its /56, so one machine can't
    // dodge the limit by walking through the addresses it was handed.
    keyGenerator: (req) => ipKeyGenerator(clientIp(req)),
    // The checks warn about trust proxy and X-Forwarded-For, which clientIp
    // above handles itself.
    validate: false,
    message: { error: message },
  });
}

// Login, 2FA code, password reset. Per-email lockout already exists in
// authController; this stops one address hammering many emails. The whole
// office shares one address, and a login is two requests (password, code),
// so 40 in 15 minutes leaves room for a morning of typos.
const authLimiter = limiter({
  windowMinutes: 15,
  max: 40,
  message: 'Too many sign-in attempts from this network. Try again in 15 minutes.',
});

// Website contact forms and the Wix automation. Wix posts from shared
// servers, so this is set to stop a flood, not to slow a busy day.
const webhookLimiter = limiter({
  windowMinutes: 10,
  max: 60,
  message: 'Too many submissions. Please try again shortly.',
});

// Customer-facing links (quotes, service reports, work programmes) and
// marketing-site data. Generous: a quote page pulls drawings and brochures,
// and the marketing site pulls many images.
const publicLimiter = limiter({
  windowMinutes: 1,
  max: 600,
  message: 'Too many requests. Please try again shortly.',
});

module.exports = { securityHeaders, authLimiter, webhookLimiter, publicLimiter, clientIp };
