import { BrowserCall } from './browser-call.js';
import { Call } from './call.js';
import { Preview } from './preview.js';
import { drawSetup } from './setup.js';
import { LANGUAGES, STRINGS } from './strings.js';

const $ = id => document.getElementById(id);
const make = (tag, properties, ...children) => {
  const node = Object.assign(document.createElement(tag), properties);
  node.append(...children);
  return node;
};
const persona = await (await fetch('/api/persona')).json();

/** During setup, the owner can look through the call screen without API keys. */
const previewing = !persona.mode && persona.setup.length > 0;
const usingBrowserVoice = persona.mode === 'browser';
const root = document.documentElement;

let call = null;
let muted = false;
/** Why the caller can't be heard: missing, blocked or unsupported. */
let unheard = null;
/** The page stays in English; only the voice follows the caller's language. */
const language = persona.languages.includes('en') ? 'en' : persona.languages[0];
/** What the greeting is spoken in. */
const greetingLanguage = navigator.languages.map(code => code.slice(0, 2)).find(code => persona.languages.includes(code)) ?? persona.languages[0];
let state = 'connecting';
let countdown;
let note = null; // A function giving the note in the current language.

for (const element of document.querySelectorAll('[data-name]')) element.textContent = persona.name;
for (const image of document.querySelectorAll('[data-portrait]')) image.alt = persona.name;
$('brand').textContent = $('call-brand').textContent = persona.brand;
const firstName = persona.name.split(' ')[0];
if (!persona.mode && !previewing) $('start').disabled = true;
// Once calls work, the page shows visitors' content only. Keys can still go in .env.
if (!persona.mode) drawSetup($('setup'), persona);

/** Runs a change to the page as a smooth transition, where the browser can. */
function animate(change) {
  if (document.startViewTransition && !matchMedia('(prefers-reduced-motion: reduce)').matches) document.startViewTransition(change);
  else change();
}

/** Writes everything on the page. */
function drawLanguage() {
  const words = STRINGS[language];
  root.lang = language;
  document.title = `${persona.name} | ${persona.brand}`;
  for (const element of document.querySelectorAll('[data-word]')) element.textContent = words[element.dataset.word];
  $('tagline').textContent = persona.tagline[language];
  $('bio').textContent = persona.bio[language];
  $('start-label').textContent = previewing ? words.preview : !persona.mode ? words.soon : words.start(firstName);
  $('topics').replaceChildren(...persona.topics[language].map(topic => make('li', { textContent: topic })));
  $('invitation').textContent = persona.invitation[language];
  $('back').setAttribute('aria-label', words.back);

  labelTheme();
  drawStatus();
  drawNote();
}

function labelTheme() { $('theme').setAttribute('aria-label', STRINGS[language].theme(root.dataset.theme === 'dark')); }

function notify(text) {
  $('notice').textContent = text ?? '';
  $('notice').hidden = !text;
}

function drawNote() {
  $('call-note').textContent = note?.() ?? '';
  $('call-note').hidden = !note?.();
}

function drawStatus() {
  const words = STRINGS[language];
  const labels = { preview: words.previewing, listening: words.noMicrophone[unheard] ?? words.listening, speaking: words.speaking(firstName) };
  $('call').dataset.state = state;
  $('status').textContent = muted && !unheard && state !== 'speaking' ? words.muted : labels[state] ?? words[state];
  $('mute').setAttribute('aria-pressed', String(muted || Boolean(unheard)));
  $('mute-label').textContent = unheard ? words.microphone : words.mute;
}

function setState(next) { state = next; drawStatus(); }

function setMuted(next) {
  muted = next;
  call?.setMuted(muted);
  drawStatus();
}

function setUnheard(reason) { unheard = reason; drawStatus(); }

function showTimeLeft(seconds) {
  $('timer').textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function show(view) {
  animate(() => {
    $('page').hidden = view !== 'profile';
    $('call').hidden = view !== 'call';
    $('site-header').hidden = view === 'call';
    document.body.dataset.view = view;
    scrollTo(0, 0);
    if (view === 'profile') $('start').focus({ focusVisible: false });
    else $('end').focus({ focusVisible: false });
  });
}

function endCall(message) {
  clearInterval(countdown);
  call = null;
  show('profile');
  notify(message);
}

async function startCall() {
  if (call) return;
  const ended = () => STRINGS[language].ended;
  if (persona.mode === 'studio' && !navigator.mediaDevices?.getUserMedia) return notify(ended().insecure);
  notify(null);
  const handlers = {
    onReady(seconds) {
      const endsAt = Date.now() + seconds * 1000;
      countdown = setInterval(() => showTimeLeft(Math.max(0, Math.round((endsAt - Date.now()) / 1000))), 500);
    },
    onState: setState,
    onMissingVoice(code) {
      note = () => STRINGS[language].missingVoice(LANGUAGES[code]);
      drawNote();
    },
    onMicrophone: () => setUnheard(null),
    onNoMicrophone: setUnheard,
    onEnd(reason, detail) { endCall(detail ? ended().detail(detail) : ended()[reason]); },
  };
  call = previewing ? new Preview(handlers, persona.greeting.en)
    : usingBrowserVoice ? new BrowserCall(handlers, persona.languages, greetingLanguage) : new Call(handlers);
  $('time').hidden = previewing;
  note = null;
  drawNote();
  setUnheard(null);
  $('mute').hidden = previewing;
  showTimeLeft(persona.callSeconds);
  setMuted(false);
  setState('connecting');
  show('call');
  try {
    await call.start();
    call?.setMuted(muted); // In case Mute was pressed while connecting.
  } catch (error) {
    endCall(ended()[{ NotAllowedError: 'blocked', NotFoundError: 'noMic' }[error.name] ?? 'micBusy']);
  }
}

$('theme').addEventListener('click', () => {
  const next = root.dataset.theme === 'dark' ? 'light' : 'dark';
  animate(() => { root.dataset.theme = next; labelTheme(); });
  try { localStorage.setItem('theme', next); } catch { /* storage blocked */ }
});
// Where he can't be interrupted by voice, a tap on his photo does it.
$('call-photo').addEventListener('click', () => call?.interrupt?.());
$('start').addEventListener('click', startCall);
$('back').addEventListener('click', () => call?.hangUp());
$('end').addEventListener('click', () => call?.hangUp());
$('mute').addEventListener('click', () => (unheard ? call?.openMicrophone() : setMuted(!muted)));
$('call').addEventListener('pointerdown', () => call?.wake());

drawLanguage();
$('page').hidden = false;
