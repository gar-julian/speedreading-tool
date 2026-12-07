// sidepanel.js — the reader that runs inside sidepanel-global.html.

const settingsEl = document.getElementById('settings');
const playerEl = document.getElementById('player');
const slider = document.getElementById('wpm');
const valueLabel = document.getElementById('wpmValue');
const startBtn = document.getElementById('start');
const statusEl = document.getElementById('status');
const progressEl = document.getElementById('progress');
const stageEl = document.getElementById('stage');
const pauseBtn = document.getElementById('pause');
const repeatBtn = document.getElementById('repeat');
const nextBtn = document.getElementById('next');
const stopBtn = document.getElementById('stop');
const skipCitationsBox = document.getElementById('skipCitations');
const skipParensBox = document.getElementById('skipParens');
const previewEl = document.getElementById('preview');
const previewTextEl = document.getElementById('previewText');
const previewLabelEl = document.querySelector('#preview .preview-label');

let chunks = [];
let chunkSource = []; // chunkSource[i] = which paragraph on the page chunks[i] came from
let tabId = null; // the tab being read, for highlighting on the page
let current = 0;
let msPerWord = 1500;
let timer = null;

// ---------- Settings ----------
slider.value = localStorage.getItem('wpm') || 40;
valueLabel.textContent = slider.value;

slider.addEventListener('input', () => {
  valueLabel.textContent = slider.value;
});

skipCitationsBox.checked = localStorage.getItem('skipCitations') === 'true';
skipParensBox.checked = localStorage.getItem('skipParens') === 'true';
skipCitationsBox.addEventListener('change', () => {
  localStorage.setItem('skipCitations', skipCitationsBox.checked);
  updatePreview();
});
skipParensBox.addEventListener('change', () => {
  localStorage.setItem('skipParens', skipParensBox.checked);
  updatePreview();
});

// Removes the text the user chose to skip, and tidies the spaces it leaves.
function cleanChunk(text) {
  if (skipCitationsBox.checked) {
    text = text.replace(/\s*\[[^[\]]*\]/g, '');
  }
  if (skipParensBox.checked) {
    // Repeat so nested parentheses, like (a (b) c), are removed from the inside out.
    let before;
    do {
      before = text;
      text = text.replace(/\s*\([^()]*\)/g, '');
    } while (text !== before);
  }
  return text
    .replace(/\s+([,.;:!?])/g, '$1') // "word (aside)." -> "word."
    .replace(/\s+/g, ' ')
    .trim();
}

// Counts the words in text after cleaning, the same way chunks are split.
function countWords(text) {
  const cleaned = cleanChunk(text);
  return cleaned ? cleaned.split(' ').length : 0;
}

// Reads the active tab and returns its cleaned chunks, or an error message.
// startChunk/startWord say where reading begins: at the text highlighted on
// the page if there is any, otherwise at the first word.
async function loadActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab || !/^https?:/.test(tab.url || '')) {
    return {
      error:
        "Can't read this page. Extensions only work on regular web pages (not chrome:// pages or the Web Store)."
    };
  }
  let pageChunks, selStart;
  try {
    ({ chunks: pageChunks, start: selStart } = await getPageChunks(tab.id));
  } catch (error) {
    console.warn('Could not read the page:', String(error));
    return { error: "Can't read this page. Refresh the page and try again." };
  }
  const result = {
    tabId: tab.id,
    chunks: [],
    chunkSource: [],
    startChunk: 0,
    startWord: 0,
    fromSelection: false
  };
  pageChunks.forEach((text, i) => {
    const cleaned = cleanChunk(text);
    if (!cleaned) return; // the whole paragraph was skipped text
    result.chunks.push(cleaned);
    result.chunkSource.push(i);
  });
  if (result.chunks.length === 0) {
    return { error: "Couldn't find any text to read on this page." };
  }

  if (selStart) {
    // The first chunk that was kept at or after the highlighted paragraph.
    const i = result.chunkSource.findIndex((src) => src >= selStart.chunk);
    if (i !== -1) {
      let word = 0;
      if (result.chunkSource[i] === selStart.chunk) {
        word = countWords(selStart.prefix);
      }
      if (word < result.chunks[i].split(' ').length) {
        result.startChunk = i;
        result.startWord = word;
      } else {
        // The rest of the paragraph was skipped text; start at the next chunk.
        result.startChunk = Math.min(i + 1, result.chunks.length - 1);
      }
      result.fromSelection = true;
    }
  }
  return result;
}

startBtn.addEventListener('click', async () => {
  statusEl.textContent = '';
  const wpm = Number(slider.value);
  localStorage.setItem('wpm', wpm);
  msPerWord = 60000 / wpm;

  const loaded = await loadActiveTab();
  if (loaded.error) {
    statusEl.textContent = loaded.error;
    return;
  }
  ({ chunks, chunkSource, tabId } = loaded);

  settingsEl.hidden = true;
  playerEl.hidden = false;
  playChunk(loaded.startChunk, loaded.startWord);
});

// ---------- "Starts at" preview ----------
// Shows the first few words that will be read on the start screen: from the
// text highlighted on the page, or else the first chunk. Refreshed when the
// tab, page or highlight changes.
const PREVIEW_WORDS = 8;
let previewRequest = 0;

async function updatePreview() {
  if (settingsEl.hidden) return;
  const request = ++previewRequest;
  const loaded = await loadActiveTab();
  if (request !== previewRequest) return; // a newer update already started
  if (loaded.error) {
    previewEl.hidden = true;
    return;
  }
  const words = loaded.chunks[loaded.startChunk].split(' ').slice(loaded.startWord);
  previewTextEl.textContent =
    words.slice(0, PREVIEW_WORDS).join(' ') + (words.length > PREVIEW_WORDS ? '…' : '');
  previewLabelEl.textContent = loaded.fromSelection ? 'Starts at your highlight' : 'Starts at';
  startBtn.textContent = loaded.fromSelection
    ? 'Start reading from highlight'
    : 'Start reading this page';
  previewEl.hidden = false;
}

chrome.tabs.onActivated.addListener(updatePreview);
chrome.tabs.onUpdated.addListener((id, info, tab) => {
  if (tab.active && info.status === 'complete') updatePreview();
});
chrome.windows.onFocusChanged.addListener(updatePreview);
// Sent by content-script.js when text is highlighted on a page.
chrome.runtime.onMessage.addListener((message) => {
  if (message.type === 'selection_changed') updatePreview();
});

// Runs fn inside the tab, in the same world as content-script.js, and returns
// what it returns. Unlike chrome.tabs.sendMessage, this doesn't need a message
// listener on the page, so it can't fail with "Receiving end does not exist".
async function runInTab(id, fn, args = []) {
  const [result] = await chrome.scripting.executeScript({ target: { tabId: id }, func: fn, args });
  return result?.result;
}

// Tabs that were open before the extension was installed or reloaded don't
// have content-script.js yet, so add it first when it's missing.
// Returns { chunks, start }, where start is where the page's highlighted text
// begins (see findSelectionStart in content-script.js) or null.
async function getPageChunks(id) {
  // An older copy of the script (from before the extension was updated)
  // returns a plain array; treat it as missing so the new one is added.
  const read = () => {
    const page = window.__speedread?.getChunks();
    return page && !Array.isArray(page) ? page : null;
  };
  let page = await runInTab(id, read);
  if (page === null) {
    await chrome.scripting.executeScript({ target: { tabId: id }, files: ['content-script.js'] });
    page = await runInTab(id, read);
  }
  return page ?? { chunks: [], start: null };
}

// ---------- Reading flow ----------
// Words are drawn around a red "pivot" letter that always sits in the middle
// of the stage, under the guide line. Messages are shown as plain text.
function show(text, isMessage = false) {
  stageEl.classList.toggle('message', isMessage);
  if (isMessage || !text) {
    stageEl.textContent = text;
    return;
  }
  const p = pickPivot(text);
  stageEl.innerHTML =
    `<div id="word"><span class="before">${escape(text.slice(0, p))}</span>` +
    `<span class="pivot">${escape(text[p] || '')}</span>` +
    `<span class="after">${escape(text.slice(p + 1))}</span></div>`;
  fitWord();
}

// Picks which letter is red (and sits on the guide line): a random letter,
// skipping punctuation, and skipping the first and last letters when the word
// is long enough that there are others to choose from.
function pickPivot(word) {
  let letters = [];
  for (let i = 0; i < word.length; i++) {
    if (/[\p{L}\p{N}]/u.test(word[i])) letters.push(i);
  }
  if (letters.length === 0) return 0; // e.g. "—" or "..."
  if (letters.length >= 3) letters = letters.slice(1, -1);
  return letters[Math.floor(Math.random() * letters.length)];
}

// The side panel is narrow, so shrink a long word until the letters on each
// side of the (fixed, centered) pivot fit in their half of the stage.
function fitWord() {
  const wordEl = document.getElementById('word');
  if (!wordEl || wordEl.clientWidth <= 0) return;
  const before = wordEl.querySelector('.before');
  const after = wordEl.querySelector('.after');
  const overflows = () =>
    before.scrollWidth > before.clientWidth || after.scrollWidth > after.clientWidth;
  let size = 44;
  wordEl.style.fontSize = size + 'px';
  while (size > 14 && overflows()) {
    size -= 1;
    wordEl.style.fontSize = size + 'px';
  }
  // The guide line's gap around the word scales with the font size.
  stageEl.style.setProperty('--word-size', size + 'px');
}

window.addEventListener('resize', fitWord);

function escape(s) {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

// The player is always in one of these states:
//   'playing'  words are flashing
//   'paused'   stopped mid-chunk; Resume continues from the same word
//   'prompt'   the chunk finished; asks whether to repeat it
//   'finished' the last chunk is done
let state = 'playing';
let words = [];
let wordPos = 0;

// startWord lets the first chunk begin partway through, at the highlighted text.
function playChunk(index, startWord = 0) {
  clearTimeout(timer);
  current = index;
  words = chunks[index].split(' ');
  wordPos = startWord;
  progressEl.textContent = `Chunk ${index + 1} of ${chunks.length}`;
  highlight(chunkSource[index]);
  show('');
  setState('playing');
  timer = setTimeout(nextWord, 600); // short pause before the first word
}

function nextWord() {
  if (wordPos < words.length) {
    show(words[wordPos++]);
    timer = setTimeout(nextWord, msPerWord);
  } else {
    askToRepeat();
  }
}

// Marks chunk `index` on the page (see content-script.js). -1 clears it.
function highlight(index) {
  if (tabId === null) return;
  runInTab(tabId, (i) => window.__speedread?.highlightChunk(i), [index]).catch(() => {
    // The tab was closed or moved to a page we can't access; nothing to highlight.
  });
}

function pause() {
  if (state !== 'playing') return;
  clearTimeout(timer);
  setState('paused');
}

function resume() {
  if (state !== 'paused') return;
  setState('playing');
  nextWord();
}

function togglePause() {
  if (state === 'playing') pause();
  else if (state === 'paused') resume();
}

function askToRepeat() {
  show('Repeat this chunk?', true);
  setState('prompt');
}

function nextChunk() {
  if (current >= chunks.length - 1) finish();
  else playChunk(current + 1);
}

function finish() {
  clearTimeout(timer);
  highlight(-1);
  progressEl.textContent = '';
  show("That's the article!", true);
  setState('finished');
}

// Shows the right buttons and labels for the new state.
function setState(next) {
  state = next;
  const isLast = current === chunks.length - 1;
  pauseBtn.hidden = state === 'prompt' || state === 'finished';
  pauseBtn.textContent = state === 'paused' ? 'Resume' : 'Pause';
  repeatBtn.hidden = state === 'finished';
  if (state === 'finished') nextBtn.textContent = 'Done';
  else nextBtn.textContent = isLast ? 'Finish (N)' : 'Next (N)';
  stageEl.classList.toggle('paused', state === 'paused');
}

function stop() {
  clearTimeout(timer);
  highlight(-1);
  playerEl.hidden = true;
  settingsEl.hidden = false;
  show('');
  updatePreview();
}

function onNextClick() {
  if (state === 'finished') stop();
  else nextChunk();
}

repeatBtn.addEventListener('click', () => playChunk(current));
pauseBtn.addEventListener('click', togglePause);
nextBtn.addEventListener('click', onNextClick);
stopBtn.addEventListener('click', stop);

// ---------- Keyboard shortcuts (work while the side panel has focus) ----------
//   Space / Enter   pause or resume; at the end of a chunk, go to the next one
//   R / Left        repeat this chunk
//   N / Right       next chunk
//   Esc             back to the start screen
document.addEventListener('keydown', (event) => {
  if (playerEl.hidden) return;
  if (event.target.tagName === 'SELECT') return; // arrow keys belong to the theme menu

  if (event.key === 'Escape') {
    stop();
    return;
  }

  const key = event.key.toLowerCase();
  const onButton = event.target.tagName === 'BUTTON';

  if (key === 'r' || key === 'arrowleft') {
    if (state !== 'finished') playChunk(current);
  } else if (key === 'n' || key === 'arrowright') {
    onNextClick();
  } else if ((key === ' ' || key === 'enter') && !onButton) {
    // Space/Enter on a focused button already triggers that button.
    event.preventDefault();
    if (state === 'playing' || state === 'paused') togglePause();
    else onNextClick();
  }
});

// ---------- Theme ----------
// The theme dropdown in the header. "System" follows the computer's light/dark
// setting; the choice is remembered in localStorage (synchronous, so the panel
// never flashes the wrong theme). The colors live in sidepanel-global.html.
const themeSelect = document.getElementById('theme');
const systemDark = window.matchMedia('(prefers-color-scheme: dark)');
const THEMES = [...themeSelect.options].map((o) => o.value);

function savedTheme() {
  try {
    const t = localStorage.getItem('theme');
    return THEMES.includes(t) ? t : 'system';
  } catch {
    return 'system';
  }
}

function applyTheme() {
  const choice = savedTheme();
  themeSelect.value = choice;
  document.documentElement.dataset.theme =
    choice === 'system' ? (systemDark.matches ? 'dark' : 'light') : choice;
}

themeSelect.addEventListener('change', () => {
  try {
    localStorage.setItem('theme', themeSelect.value);
  } catch {}
  applyTheme();
  themeSelect.blur(); // keep Space/Enter/arrows for the reader shortcuts
});

systemDark.addEventListener('change', applyTheme);
applyTheme();

updatePreview();
