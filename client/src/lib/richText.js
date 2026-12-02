// Helpers for fields that hold rich text (HTML) from RichTextEditor —
// quote descriptions, terms, and job notes.
//
// Two complications this deals with:
//  1. Records created before the editor existed hold plain text, which must not
//     be fed through an HTML renderer or line breaks silently collapse.
//  2. Those older rows were never run through the server's sanitizer, so their
//     contents are untrusted. Anything rendered as HTML gets re-sanitized here
//     rather than assuming the column is clean.

const ALLOWED_TAGS = new Set(['DIV', 'P', 'SPAN', 'BR', 'UL', 'OL', 'LI', 'B', 'STRONG', 'I', 'EM', 'U', 'A']);
const ALLOWED_STYLE_PROPS = new Set([
  'font-weight', 'font-style', 'text-decoration', 'color', 'font-size', 'text-align',
]);

// Mirrors SAFE_SCHEMES in server/src/utils/sanitizeHtml.js. Anything else —
// javascript:, data:, vbscript:, file: — loses the link and keeps the words.
const SAFE_SCHEMES = /^(?:https?|mailto|tel):/i;

const LOOKS_LIKE_HTML = /<\/?[a-z][^>]*>/i;

// Does this value carry markup, or is it a plain-text description from before
// the rich text editor was introduced?
export function isHtml(value) {
  return LOOKS_LIKE_HTML.test(value || '');
}

// Characters a browser throws away inside a URL: the control range, every kind
// of space, the C1 block and NBSP, the Unicode line separators and the
// byte-order mark. `java{tab}script:` is `javascript:` to a browser, so they
// have to go before the scheme is judged. Mirrors isIgnoredInUrl in
// server/src/utils/sanitizeHtml.js, and is a predicate for the same reason:
// half of these cannot go in a regex literal without becoming a control
// character or irregular whitespace in the source.
function stripIgnored(value) {
  let out = '';
  for (const ch of String(value)) {
    const code = ch.codePointAt(0);
    const ignored = code <= 0x20
      || (code >= 0x7f && code <= 0xa0)
      || code === 0x2028 || code === 0x2029
      || code === 0xfeff;
    if (!ignored) out += ch;
  }
  return out;
}

/**
 * A link's destination, or '' if it is not one this app will follow.
 *
 * The value comes back unescaped, for setAttribute — the DOM escapes it on
 * serialization, and escaping it here as well would double up.
 */
export function safeLinkHref(raw) {
  if (!raw) return '';
  const cleaned = stripIgnored(raw);
  return SAFE_SCHEMES.test(cleaned) ? cleaned : '';
}

/**
 * What a typed address should become.
 *
 * Nobody types the scheme. `dekkergroup.co.nz` and `www.youtube.com/watch?v=1`
 * are both what somebody meant by a link, and both go nowhere as a relative
 * path, so they get https:// put on the front. An address with an @ and no
 * scheme is an email.
 */
export function normaliseLinkHref(raw) {
  const value = String(raw || '').trim();
  if (!value) return '';
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return safeLinkHref(value);
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return `mailto:${value}`;
  if (value.startsWith('//')) return safeLinkHref(`https:${value}`);
  return safeLinkHref(`https://${value}`);
}

// Flattens rich text to a single line. Use anywhere markup would show up as
// literal tags — list rows, tooltips, map pins, search results.
export function htmlToText(value) {
  if (!value) return '';
  if (!isHtml(value)) return value;
  // Block boundaries must become whitespace *before* the text is pulled out —
  // textContent alone welds "…edge</div><div>and…" into "edgeand".
  const spaced = String(value)
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<\/(p|div|li|ul|ol|h[1-6]|tr|td)>/gi, ' ')
    .replace(/<br\s*\/?>/gi, ' ');
  const doc = new DOMParser().parseFromString(spaced, 'text/html');
  return (doc.body.textContent || '').replace(/\s+/g, ' ').trim();
}

// Whether a rich text value has anything in it. `<div><br></div>` is what an
// empty editor holds, and it passes a .trim() check while saying nothing — so
// a Save button guarded on the string alone enables itself on an empty box.
//
// Done with string work rather than through htmlToText because a disabled
// attribute is recomputed on every keystroke, and that is no place to be
// building a DOM. It has to reach the same answer as the server's check in
// jobController, which is htmlToText the same way.
export function hasWords(value) {
  if (!value) return false;
  if (!isHtml(value)) return !!String(value).trim();
  const words = String(value)
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ');
  return !!words.trim();
}

const escapeHtml = s => String(s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// A bare address sitting in typed text. Stops at whitespace and at the
// characters that cannot appear in one unencoded.
const BARE_URL = /(?:https?:\/\/|www\.)[^\s<>"'`]+/gi;

// Sentence punctuation belongs to the sentence, not the address: "see
// https://example.com." is a link and a full stop. A closing bracket counts
// only when the address opened one, since plenty of real URLs contain them.
function trimUrlTail(url) {
  let out = url;
  for (;;) {
    const last = out.slice(-1);
    if ('.,;:!?'.includes(last)) { out = out.slice(0, -1); continue; }
    if (last === ')' && !out.includes('(')) { out = out.slice(0, -1); continue; }
    if (last === ']' && !out.includes('[')) { out = out.slice(0, -1); continue; }
    return out;
  }
}

/**
 * Plain text with its addresses made clickable, escaped ready for rendering.
 *
 * Notes were a plain textarea until links arrived, so the ones already written
 * hold URLs as bare text. They were worth clicking on the day they were typed;
 * this is what makes them clickable now, without anybody editing them again.
 */
export function linkifyText(text) {
  const src = String(text);
  let out = '';
  let at = 0;
  BARE_URL.lastIndex = 0;
  for (let m = BARE_URL.exec(src); m; m = BARE_URL.exec(src)) {
    const shown = trimUrlTail(m[0]);
    if (!shown) continue;
    const href = normaliseLinkHref(shown);
    out += escapeHtml(src.slice(at, m.index));
    at = m.index + shown.length;
    BARE_URL.lastIndex = at;
    if (!href) { out += escapeHtml(shown); continue; }
    out += `<a href="${escapeHtml(href).replace(/"/g, '&quot;')}" target="_blank" rel="noopener noreferrer">${escapeHtml(shown)}</a>`;
  }
  return out + escapeHtml(src.slice(at));
}

// Plain text from before the editor existed, in the div-per-line shape the
// editor produces — so it can be concatenated without losing its line breaks.
export function textToHtml(text) {
  return String(text)
    .split(/\r?\n/)
    .map(line => (line.trim() ? `<div>${linkifyText(line)}</div>` : '<div><br></div>'))
    .join('');
}

// Adds one description underneath another, separated by a single blank line.
// Used when a product picked in the Sales Presenter contributes its wording to
// a quote's description. Either side may still be plain text on older records,
// so both are normalised to HTML first rather than welding markup onto text.
export function appendDescription(existing, addition) {
  const add = (addition || '').trim();
  if (!add) return existing || '';
  const base = (existing || '').trim();
  if (!base) return isHtml(add) ? add : textToHtml(add);

  const asHtml = v => (isHtml(v) ? v : textToHtml(v));
  return `${asHtml(base)}<div><br></div>${asHtml(add)}`;
}

// Allowlist sanitizer mirroring the server's. Strips every element and
// attribute the editor never emits, keeping only a filtered style attribute —
// and, on a link, a destination whose scheme is one of the four allowed.
export function safeHtml(value) {
  if (!value) return '';
  const doc = new DOMParser().parseFromString(value, 'text/html');

  for (const el of [...doc.body.querySelectorAll('*')]) {
    if (!ALLOWED_TAGS.has(el.tagName)) {
      // Keep the text, drop the element — matches how the server unwraps
      // unknown tags rather than deleting their contents.
      el.replaceWith(...el.childNodes);
      continue;
    }
    const style = el.getAttribute('style') || '';
    // Read before the attributes go, since that is what clears it.
    const href = el.tagName === 'A' ? safeLinkHref(el.getAttribute('href')) : '';
    for (const attr of [...el.attributes]) el.removeAttribute(attr.name);
    const kept = style.split(';')
      .map(s => s.trim())
      .filter(Boolean)
      .filter(p => ALLOWED_STYLE_PROPS.has(p.split(':')[0].trim().toLowerCase()));
    if (kept.length) el.setAttribute('style', kept.join('; '));
    if (href) {
      el.setAttribute('href', href);
      // Forced, not carried over: a note that replaces the app in its own tab
      // loses whatever the user was doing, and the opened page has no business
      // holding a handle back to it.
      el.setAttribute('target', '_blank');
      el.setAttribute('rel', 'noopener noreferrer');
    }
  }
  return doc.body.innerHTML;
}

// What to feed an HTML renderer for a value that may be either, which is every
// stored description and every job note.
export function renderHtml(value) {
  if (!value) return '';
  return safeHtml(isHtml(value) ? value : textToHtml(value));
}
