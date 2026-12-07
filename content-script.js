// content-script.js — runs on web pages and hands the page's text to the side panel as "chunks".
// Wrapped in a function so it can be injected again (see getPageChunks in
// sidepanel.js) without "already declared" errors.
(() => {
  const MIN_WORDS_PER_CHUNK = 4; // ignores tiny fragments like "Share" or captions

  // A chunk is one paragraph, list item, or block quote.
  // Headings are attached to the start of the chunk that follows them.
  const BLOCKS = 'h1,h2,h3,h4,h5,h6,p,li,blockquote';
  const IGNORE = 'nav,footer,aside,form,script,style,noscript,[aria-hidden="true"]';

  function isVisible(el) {
    return !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  }

  // The element each chunk came from, so the panel can highlight it.
  let chunkEls = [];
  // The heading attached to the start of each chunk ('' if none).
  let chunkHeadings = [];

  function extractChunks(root) {
    const chunks = [];
    const els = [];
    const headings = [];
    let pendingHeading = '';

    for (const el of root.querySelectorAll(BLOCKS)) {
      if (el.closest(IGNORE) || !isVisible(el)) continue;
      // Skip wrappers (like an <li> that holds a <p>); the inner element is used instead.
      if (el.querySelector(BLOCKS)) continue;

      const text = el.innerText.replace(/\s+/g, ' ').trim();
      if (!text) continue;

      if (/^H[1-6]$/.test(el.tagName)) {
        pendingHeading = text;
        continue;
      }

      if (text.split(' ').length < MIN_WORDS_PER_CHUNK) continue;

      chunks.push(pendingHeading ? `${pendingHeading} ${text}` : text);
      els.push(el);
      headings.push(pendingHeading);
      pendingHeading = '';
    }
    chunkEls = els;
    chunkHeadings = headings;
    return chunks;
  }

  function findChunks() {
    // Prefer the article body; fall back to the whole page.
    const roots = [
      document.querySelector('article'),
      document.querySelector('main, [role="main"]'),
      document.body
    ];
    for (const root of roots) {
      if (!root) continue;
      const chunks = extractChunks(root);
      if (chunks.length) return chunks;
    }
    return [];
  }

  // Where the text the user highlighted begins: the chunk it is in, and that
  // chunk's text before it (the panel counts its words to know where to start).
  // null when nothing is highlighted, or the highlight is after the last chunk.
  function findSelectionStart() {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
    const range = sel.getRangeAt(0);

    for (let i = 0; i < chunkEls.length; i++) {
      const el = chunkEls[i];
      const heading = chunkHeadings[i] ? chunkHeadings[i] + ' ' : '';

      if (el.contains(range.startContainer)) {
        const before = document.createRange();
        before.setStart(el, 0);
        before.setEnd(range.startContainer, range.startOffset);
        const text = before.toString().replace(/\s+/g, ' ').trimStart();
        // If the highlight starts in the middle of a word, start at that word.
        return { chunk: i, prefix: heading + text.replace(/\S+$/, '') };
      }

      // The highlight starts before this paragraph (in its heading, or in text
      // that isn't read), so start at the beginning of this one.
      const elRange = document.createRange();
      elRange.selectNode(el);
      if (range.compareBoundaryPoints(Range.START_TO_START, elRange) < 0) {
        return { chunk: i, prefix: '' };
      }
    }
    return null;
  }

  function getChunks() {
    const chunks = findChunks();
    return { chunks, start: findSelectionStart() };
  }

  // Tells the side panel when the highlight changes, so its "Starts at"
  // preview follows it.
  let selectionTimer = null;
  document.addEventListener('selectionchange', () => {
    clearTimeout(selectionTimer);
    selectionTimer = setTimeout(() => {
      try {
        // Fails harmlessly when the side panel isn't open.
        chrome.runtime.sendMessage({ type: 'selection_changed' }).catch(() => {});
      } catch {
        // The extension was reloaded; this old copy of the script can't talk to it.
      }
    }, 250);
  });

  // Marks the chunk being read with a pastel red background. index -1 clears it.
  function highlightChunk(index) {
    if (!document.getElementById('speedread-highlight-style')) {
      const style = document.createElement('style');
      style.id = 'speedread-highlight-style';
      // box-shadow pads the highlight without shifting the page layout.
      style.textContent =
        '.speedread-current { background-color: #ffd6d6 !important;' +
        ' color: #1f2933 !important; border-radius: 4px; box-shadow: 0 0 0 4px #ffd6d6; }';
      (document.head || document.documentElement).append(style);
    }

    document
      .querySelectorAll('.speedread-current')
      .forEach((el) => el.classList.remove('speedread-current'));

    const el = chunkEls[index];
    if (el && el.isConnected) {
      el.classList.add('speedread-current');
      // Only scrolls if the paragraph is off screen.
      el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }

  // The side panel calls these through chrome.scripting.executeScript, which
  // runs in this same isolated world (see runInTab in sidepanel.js). No message
  // listener is needed, so there is no "Receiving end does not exist" error.
  window.__speedread = { getChunks, highlightChunk };
})();
