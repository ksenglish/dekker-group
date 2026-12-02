import { useEffect, useRef, useState } from 'react';
import { cleanPastedHtml, plainTextToHtml } from '../lib/pasteHtml';
import { normaliseLinkHref, safeLinkHref } from '../lib/richText';
import styles from './RichTextEditor.module.css';

const FONT_SIZES = [12, 13, 14, 16, 18, 24];
const COLORS = ['#0f172a', '#dc2626', '#16a34a', '#0891b2', '#7c3aed', '#ea580c'];

const escapeText = s => String(s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeAttr = s => escapeText(s).replace(/"/g, '&quot;');

// Lightweight WYSIWYG editor for the app's description and note fields. Uses
// document.execCommand with styleWithCSS enabled so formatting comes out as
// span+style (not legacy <font>/<b> tags) — keeps the HTML predictable for
// the server-side sanitizer and the pdfkit renderer, which both only
// understand a small, known tag vocabulary.
export default function RichTextEditor({ value, onChange, placeholder }) {
  const editorRef = useRef(null);
  const lastValue = useRef(value);

  // The link dialog. Opening it moves focus out of the editor, which throws
  // away the selection the link is meant to apply to — so the range is kept
  // here and put back when the address is confirmed.
  const savedRange = useRef(null);
  const urlRef = useRef(null);
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkUrl, setLinkUrl] = useState('');
  const [linkText, setLinkText] = useState('');
  const [linkNeedsText, setLinkNeedsText] = useState(false);
  const [linkError, setLinkError] = useState('');

  // Sync against what's actually in the box rather than against a ref that
  // starts out equal to `value` — the editor mounts after the record has
  // loaded, so comparing refs meant the saved content was never written in
  // and the field looked empty. Skipped while the user is typing so their
  // caret isn't thrown to the start on every keystroke.
  useEffect(() => {
    const el = editorRef.current;
    if (!el) return;
    if (document.activeElement === el) return;
    const next = value || '';
    if (el.innerHTML === next) return;
    el.innerHTML = next;
    lastValue.current = value;
  }, [value]);

  useEffect(() => {
    if (linkOpen) urlRef.current?.focus();
  }, [linkOpen]);

  function focusEditor() {
    editorRef.current?.focus();
  }

  function exec(command, arg) {
    focusEditor();
    document.execCommand('styleWithCSS', false, true);
    document.execCommand(command, false, arg);
    handleInput();
  }

  function applyFontSize(px) {
    focusEditor();
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || sel.isCollapsed) return;
    const range = sel.getRangeAt(0);
    const span = document.createElement('span');
    span.style.fontSize = `${px}px`;
    try {
      range.surroundContents(span);
    } catch {
      const content = range.extractContents();
      span.appendChild(content);
      range.insertNode(span);
    }
    sel.removeAllRanges();
    const newRange = document.createRange();
    newRange.selectNodeContents(span);
    sel.addRange(newRange);
    handleInput();
  }

  function handleInput() {
    const html = editorRef.current?.innerHTML || '';
    lastValue.current = html;
    onChange(html);
  }

  // ---- Links ---------------------------------------------------------------

  // The <a> the caret is sitting in, if any — so clicking Link on an existing
  // one edits it instead of nesting a second link inside it.
  function anchorAt(node) {
    let n = node;
    while (n && n !== editorRef.current) {
      if (n.nodeType === 1 && n.tagName === 'A') return n;
      n = n.parentNode;
    }
    return null;
  }

  // A selection inside this editor, creating one at the end if focus had never
  // been here — otherwise the range belongs to whatever was focused last and
  // the link lands somewhere else entirely, or nowhere.
  function ownSelection() {
    const el = editorRef.current;
    if (!el) return null;
    el.focus();
    const sel = window.getSelection();
    if (!sel) return null;
    if (!sel.rangeCount || !el.contains(sel.getRangeAt(0).commonAncestorContainer)) {
      const end = document.createRange();
      end.selectNodeContents(el);
      end.collapse(false);
      sel.removeAllRanges();
      sel.addRange(end);
    }
    return sel;
  }

  function openLinkDialog() {
    const sel = ownSelection();
    if (!sel) return;
    let range = sel.getRangeAt(0);
    const existing = anchorAt(range.startContainer);
    if (existing) {
      range = document.createRange();
      range.selectNodeContents(existing);
      sel.removeAllRanges();
      sel.addRange(range);
    }
    savedRange.current = range.cloneRange();
    const selected = range.toString();
    setLinkNeedsText(!selected);
    setLinkText(selected);
    setLinkUrl(existing ? existing.getAttribute('href') || '' : '');
    setLinkError('');
    setLinkOpen(true);
  }

  function closeLinkDialog() {
    setLinkOpen(false);
    setLinkUrl('');
    setLinkText('');
    setLinkError('');
    savedRange.current = null;
  }

  function restoreRange() {
    const el = editorRef.current;
    const range = savedRange.current;
    if (!el || !range) return false;
    el.focus();
    const sel = window.getSelection();
    if (!sel) return false;
    sel.removeAllRanges();
    sel.addRange(range);
    return true;
  }

  // execCommand('createLink') writes a bare href. target and rel are added
  // here so what gets saved already carries them, rather than depending on the
  // sanitizer to put them back on the way out.
  function settleLinks() {
    const el = editorRef.current;
    if (!el) return;
    for (const a of [...el.querySelectorAll('a')]) {
      const href = safeLinkHref(a.getAttribute('href'));
      if (!href) { a.replaceWith(...a.childNodes); continue; }
      a.setAttribute('href', href);
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener noreferrer');
    }
  }

  function applyLink() {
    const href = normaliseLinkHref(linkUrl);
    if (!href) {
      setLinkError('Needs a web address, an email address or a phone number.');
      return;
    }
    if (!restoreRange()) { closeLinkDialog(); return; }
    const sel = window.getSelection();
    if (sel.getRangeAt(0).collapsed) {
      // Nothing was selected, so the link brings its own words. Taken as
      // typed, not trimmed — a leading space is how somebody separates the
      // link from the word in front of it. The trailing space is what lets
      // typing carry on after the link instead of inside it.
      const label = linkText.trim() ? linkText : (linkUrl.trim() || href);
      document.execCommand('insertHTML', false,
        `<a href="${escapeAttr(href)}" target="_blank" rel="noopener noreferrer">${escapeText(label)}</a>&nbsp;`);
    } else {
      // Unlinked first so changing the address on an existing link replaces it
      // rather than wrapping a second anchor around the same words.
      document.execCommand('unlink');
      document.execCommand('createLink', false, href);
    }
    settleLinks();
    closeLinkDialog();
    handleInput();
  }

  function removeLink() {
    const sel = ownSelection();
    if (!sel) return;
    const existing = anchorAt(sel.getRangeAt(0).startContainer);
    if (existing) {
      const whole = document.createRange();
      whole.selectNodeContents(existing);
      sel.removeAllRanges();
      sel.addRange(whole);
    }
    document.execCommand('unlink');
    handleInput();
  }

  function handleKeyDown(e) {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      openLinkDialog();
    }
  }

  // Paste keeps what was formatted.
  //
  // It used to take the plain text and drop the rest, so a scope of works
  // copied out of a previous quote arrived with its headings unbolded and its
  // bullets gone — and wearing whatever formatting the caret happened to be
  // sitting in, which is why one pasted in bold came out bold all through.
  //
  // The clipboard's HTML is rebuilt out of the tags this app uses before it
  // goes anywhere near the document; see lib/pasteHtml.js.
  function handlePaste(e) {
    e.preventDefault();
    const clip = e.clipboardData;
    const html = clip.getData('text/html');
    const cleaned = html ? cleanPastedHtml(html) : '';
    // Falling back to the text is not a failure: plenty of things put nothing
    // but text on the clipboard, and its line breaks are still worth keeping.
    // A copied URL arrives that way, and comes out of there as a link.
    const insert = cleaned || plainTextToHtml(clip.getData('text/plain'));
    if (!insert) return;
    document.execCommand('insertHTML', false, insert);
    handleInput();
  }

  return (
    <div className={styles.wrap}>
      <div className={styles.toolbar}>
        <button type="button" title="Bold" className={styles.toolBtn} onMouseDown={e => e.preventDefault()} onClick={() => exec('bold')}><b>B</b></button>
        <button type="button" title="Italic" className={styles.toolBtn} onMouseDown={e => e.preventDefault()} onClick={() => exec('italic')}><i>I</i></button>
        <button type="button" title="Underline" className={styles.toolBtn} onMouseDown={e => e.preventDefault()} onClick={() => exec('underline')}><u>U</u></button>

        <span className={styles.divider} />

        <select className={styles.select} title="Font size" defaultValue=""
          onMouseDown={e => e.preventDefault()}
          onChange={e => { if (e.target.value) applyFontSize(Number(e.target.value)); e.target.value = ''; }}>
          <option value="" disabled>Size</option>
          {FONT_SIZES.map(sz => <option key={sz} value={sz}>{sz}px</option>)}
        </select>

        <select className={styles.select} title="Text colour" defaultValue=""
          onMouseDown={e => e.preventDefault()}
          onChange={e => { if (e.target.value) exec('foreColor', e.target.value); e.target.value = ''; }}>
          <option value="" disabled>Colour</option>
          {COLORS.map(c => <option key={c} value={c} style={{ color: c }}>■ {c}</option>)}
        </select>

        <span className={styles.divider} />

        <button type="button" title="Bullet list" className={styles.toolBtn} onMouseDown={e => e.preventDefault()} onClick={() => exec('insertUnorderedList')}>•≡</button>
        <button type="button" title="Numbered list" className={styles.toolBtn} onMouseDown={e => e.preventDefault()} onClick={() => exec('insertOrderedList')}>1≡</button>

        <span className={styles.divider} />

        <button type="button" title="Add or edit a link (Ctrl+K)" className={styles.toolBtn}
          onMouseDown={e => e.preventDefault()} onClick={openLinkDialog}>Link</button>
        <button type="button" title="Remove the link, keeping the words" className={styles.toolBtn}
          onMouseDown={e => e.preventDefault()} onClick={removeLink}>Unlink</button>

        <span className={styles.divider} />

        <button type="button" title="Align left" className={styles.toolBtn} onMouseDown={e => e.preventDefault()} onClick={() => exec('justifyLeft')}>⇤</button>
        <button type="button" title="Align centre" className={styles.toolBtn} onMouseDown={e => e.preventDefault()} onClick={() => exec('justifyCenter')}>⇔</button>
        <button type="button" title="Align right" className={styles.toolBtn} onMouseDown={e => e.preventDefault()} onClick={() => exec('justifyRight')}>⇥</button>
      </div>

      {linkOpen && (
        <div className={styles.linkBar}>
          {linkNeedsText && (
            <input
              className={styles.linkField}
              placeholder="Text to show"
              value={linkText}
              onChange={e => setLinkText(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); applyLink(); } if (e.key === 'Escape') closeLinkDialog(); }}
            />
          )}
          <input
            ref={urlRef}
            className={styles.linkField}
            placeholder="https://…"
            value={linkUrl}
            onChange={e => { setLinkUrl(e.target.value); setLinkError(''); }}
            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); applyLink(); } if (e.key === 'Escape') closeLinkDialog(); }}
          />
          <button type="button" className={styles.linkApply} onClick={applyLink}>Link</button>
          <button type="button" className={styles.linkCancel} onClick={closeLinkDialog}>Cancel</button>
          {linkError && <span className={styles.linkError}>{linkError}</span>}
        </div>
      )}

      <div
        ref={editorRef}
        className={styles.editor}
        contentEditable
        suppressContentEditableWarning
        data-placeholder={placeholder}
        onInput={handleInput}
        onPaste={handlePaste}
        onKeyDown={handleKeyDown}
      />
    </div>
  );
}
