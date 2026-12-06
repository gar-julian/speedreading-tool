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

let chunks = [];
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

startBtn.addEventListener('click', async () => {
  statusEl.textContent = '';
  const wpm = Number(slider.value);
  localStorage.setItem('wpm', wpm);
  msPerWord = 60000 / wpm;

  // Ask the page in the active tab for its chunks (see content-script.js).
  try {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    const response = await chrome.tabs.sendMessage(tab.id, { type: 'get_chunks' });
    chunks = response?.chunks ?? [];
    tabId = tab.id;
  } catch (error) {
    statusEl.textContent =
      "Can't read this page. Refresh the page and try again. (Extensions can't run on chrome:// pages.)";
    console.error(error);
    return;
  }

  if (chunks.length === 0) {
    statusEl.textContent = "Couldn't find any text to read on this page.";
    return;
  }

  settingsEl.hidden = true;
  playerEl.hidden = false;
  playChunk(0);
});

// ---------- Reading flow ----------
// Words are drawn around a red "pivot" letter that always sits in the middle
// of the stage, under the guide line. Messages are shown as plain text.
function show(text, isMessage = false) {
  stageEl.classList.toggle('message', isMessage);
  if (isMessage || !text) {
    stageEl.textContent = text;
    return;
  }
  const p = Math.max(0, Math.ceil(text.length / 3) - 1);
  stageEl.innerHTML =
    `<div id="word"><span class="before">${escape(text.slice(0, p))}</span>` +
    `<span class="pivot">${escape(text[p] || '')}</span>` +
    `<span class="after">${escape(text.slice(p + 1))}</span></div>`;
  fitWord();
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

function playChunk(index) {
  clearTimeout(timer);
  current = index;
  words = chunks[index].split(' ');
  wordPos = 0;
  progressEl.textContent = `Chunk ${index + 1} of ${chunks.length}`;
  highlight(index);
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
  chrome.tabs.sendMessage(tabId, { type: 'highlight_chunk', index }).catch(() => {
    // The tab was closed or reloaded; nothing to highlight.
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
// Follows the system setting until the user clicks the toggle; the choice
// is remembered in localStorage (synchronous, so no flash of the wrong theme).
const themeBtn = document.getElementById('theme');
const systemDark = window.matchMedia('(prefers-color-scheme: dark)');

function savedTheme() {
  try {
    return localStorage.getItem('theme');
  } catch {
    return null;
  }
}

function isDark() {
  const t = savedTheme();
  return t ? t === 'dark' : systemDark.matches;
}

function applyTheme() {
  const t = savedTheme();
  if (t) document.documentElement.dataset.theme = t;
  else delete document.documentElement.dataset.theme;
  themeBtn.textContent = isDark() ? 'Light mode' : 'Dark mode';
}

themeBtn.addEventListener('click', () => {
  try {
    localStorage.setItem('theme', isDark() ? 'light' : 'dark');
  } catch {}
  applyTheme();
  themeBtn.blur(); // keep Space/Enter for the reader shortcuts
});

systemDark.addEventListener('change', applyTheme);
applyTheme();
