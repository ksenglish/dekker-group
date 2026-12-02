// Allowlist sanitizer for the rich text fields — quote descriptions, terms,
// and job notes. The editor only ever emits a small, known set of tags
// (div/p/span/br/ul/ol/li, b/strong/i/em/u, and a, styled with a handful of
// CSS props) — this is a safety net against a modified/malicious client, not a
// general-purpose sanitizer.
//
// The client keeps the same allowlist twice over, in lib/richText.js (which
// re-sanitizes before rendering) and lib/pasteHtml.js (which rebuilds the
// clipboard). All three have to agree, or formatting survives one step and
// vanishes at the next.
const ALLOWED_TAGS = new Set(['div', 'p', 'span', 'br', 'ul', 'ol', 'li', 'b', 'strong', 'i', 'em', 'u', 'a']);
const ALLOWED_STYLE_PROPS = new Set(['font-weight', 'font-style', 'text-decoration', 'color', 'font-size', 'text-align']);

// The only schemes a link may use. javascript:, data:, vbscript: and file: are
// the ones that matter here, and the way to be sure of them is to name what is
// allowed rather than to guess at what is not.
const SAFE_SCHEMES = /^(?:https?|mailto|tel):/i;

const HREF_ATTR = /href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i;

const NAMED = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', colon: ':', sol: '/', tab: '\t', newline: '\n',
};

// Characters a browser throws away inside a URL: the control range, every kind
// of space, the C1 block and NBSP, the two Unicode line separators, and the
// byte-order mark. `java{tab}script:` is `javascript:` to a browser, so they
// have to go before the scheme is judged.
//
// Written as a predicate on the code point rather than a character class
// because half of these cannot be put in a regex literal without becoming
// either a control character or irregular whitespace in the source.
function isIgnoredInUrl(code) {
  return code <= 0x20
    || (code >= 0x7f && code <= 0xa0)
    || code === 0x2028 || code === 0x2029
    || code === 0xfeff;
}

function stripIgnored(value) {
  let out = '';
  for (const ch of String(value)) {
    if (!isIgnoredInUrl(ch.codePointAt(0))) out += ch;
  }
  return out;
}

// A scheme can be hidden behind entities — `javascript&#58;alert(1)` is a
// perfectly good link as far as a browser is concerned, because it decodes the
// attribute before it reads the scheme. So decode first, then judge.
function decodeHrefEntities(value) {
  return String(value).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, body) => {
    const key = body.toLowerCase();
    if (key[0] !== '#') {
      return Object.prototype.hasOwnProperty.call(NAMED, key) ? NAMED[key] : '';
    }
    const code = key[1] === 'x' ? parseInt(key.slice(2), 16) : parseInt(key.slice(1), 10);
    if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return '';
    if (code >= 0xd800 && code <= 0xdfff) return '';
    return String.fromCodePoint(code);
  });
}

function hrefOf(attrs) {
  const m = HREF_ATTR.exec(attrs || '');
  if (!m) return '';
  if (m[1] !== undefined) return m[1];
  if (m[2] !== undefined) return m[2];
  return m[3] || '';
}

/**
 * Where a link actually goes, or '' if it is not somewhere this app will send
 * anyone. Decoded and unescaped — for pdfkit, and for anything else that wants
 * the address itself rather than an attribute's worth of markup.
 */
function linkTarget(raw) {
  if (!raw) return '';
  const url = stripIgnored(decodeHrefEntities(raw));
  return SAFE_SCHEMES.test(url) ? url : '';
}

/** The same, escaped so it cannot close the attribute it is written into. */
function safeHref(raw) {
  const url = linkTarget(raw);
  if (!url) return '';
  return url
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** Where the <a ...> tag in some already-sanitized markup points. */
function linkFromTag(tag) {
  return linkTarget(hrefOf(String(tag || '').replace(/^<[a-zA-Z0-9]+/, '')));
}

// Whether a stored value carries markup, or is plain text from before the
// editor reached that field. Notes written years ago are still plain.
function looksLikeHtml(value) {
  return typeof value === 'string'
    && /<(p|div|br|ul|ol|li|b|strong|i|em|u|span|a)\b[^>]*>/i.test(value);
}

function sanitizeHtml(html) {
  if (!html) return '';
  // Strip dangerous elements entirely, including their content.
  html = html.replace(/<(script|style|iframe|object|embed)[^>]*>[\s\S]*?<\/\1>/gi, '');
  // Reduce every remaining tag to the allowlist, keeping only a
  // sanitized style attribute.
  html = html.replace(/<\/?([a-zA-Z0-9]+)([^>]*)>/g, (match, tag, attrs) => {
    tag = tag.toLowerCase();
    if (!ALLOWED_TAGS.has(tag)) return '';
    if (match.startsWith('</')) return `</${tag}>`;
    if (tag === 'a') {
      const href = safeHref(hrefOf(attrs));
      // An anchor stripped of its href is still the words somebody wrote, so
      // the tag stays and only the destination goes. target/rel are forced
      // rather than carried over: a note opening in the tab the app is in, or
      // handing the opened page a handle back to it, is nobody's intention.
      return href
        ? `<a href="${href}" target="_blank" rel="noopener noreferrer">`
        : '<a>';
    }
    const styleMatch = attrs.match(/style\s*=\s*"([^"]*)"/i);
    if (!styleMatch) return `<${tag}>`;
    const props = styleMatch[1].split(';').map(s => s.trim()).filter(Boolean)
      .filter(p => ALLOWED_STYLE_PROPS.has(p.split(':')[0].trim().toLowerCase()));
    return props.length ? `<${tag} style="${props.join('; ')}">` : `<${tag}>`;
  });
  // Belt-and-suspenders in case a malformed tag slipped past the regex above.
  return html.replace(/\son\w+\s*=\s*"[^"]*"/gi, '').replace(/javascript:/gi, '');
}

// Flattens rich text to plain text, for the places a description leaves the
// app as something other than HTML — ArcSite project names, CSV cells, the
// subject line of an email.
//
// With `{ links: true }` a link keeps its destination in brackets after its
// text, which is the difference between a plain-text email saying "the install
// video" and saying "the install video (https://…)".
function htmlToText(html, options = {}) {
  if (!html) return '';
  let s = String(html).replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, '');
  if (options.links) {
    s = s.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (match, attrs, inner) => {
      const href = linkTarget(hrefOf(attrs));
      const text = htmlToText(inner);
      if (!href) return text;
      if (!text || text === href) return href;
      return `${text} (${href})`;
    });
  }
  return s
    .replace(/<\/(p|div|li|ul|ol)>/gi, ' ')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"').replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

module.exports = {
  sanitizeHtml, htmlToText, safeHref, linkTarget, linkFromTag, looksLikeHtml,
};
