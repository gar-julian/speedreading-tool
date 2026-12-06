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

  function extractChunks(root) {
    const chunks = [];
    const els = [];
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
      pendingHeading = '';
    }
    chunkEls = els;
    return chunks;
  }

  function getChunks() {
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
