// The owner's setup panel: paste an API key, have it checked and saved.
const KEYS = {
  claude: {
    title: 'Turn on real conversations',
    text: 'Paste your Claude API key. Calls then work using your browser’s voice.',
    link: ['Get a Claude key', 'https://platform.claude.com/settings/keys'],
  },
  elevenlabs: {
    title: 'Upgrade the voice',
    text: 'Add an ElevenLabs key for a natural voice, live interruptions, and later the person’s own cloned voice.',
    link: ['Get an ElevenLabs key', 'https://elevenlabs.io/app/settings/api-keys'],
  },
};

const make = (tag, properties, ...children) => {
  const node = Object.assign(document.createElement(tag), properties);
  node.append(...children);
  return node;
};

/** Waits for the app to restart with the new key. */
async function restarted(service) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    await new Promise(done => setTimeout(done, 750));
    try {
      const { setup } = await (await fetch('/api/persona')).json();
      if (!setup.includes(service)) return true;
    } catch { /* restarting */ }
  }
  return false;
}

function keyForm(service) {
  const { title, text, link } = KEYS[service];
  const input = make('input', { type: 'password', id: `key-${service}`, required: true, autocomplete: 'off', spellcheck: false, placeholder: 'Paste the key' });
  const button = make('button', { type: 'submit', textContent: 'Save key' });
  const status = make('p', { className: 'key-status' });
  status.setAttribute('role', 'status');
  const form = make('form', { className: 'key-form' },
    make('label', { htmlFor: input.id, textContent: title }),
    make('p', { textContent: `${text} ` }, make('a', { textContent: link[0], href: link[1], target: '_blank', rel: 'noopener' })),
    make('div', { className: 'key-row' }, input, button), status);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    button.disabled = true;
    status.textContent = 'Checking the key…';
    try {
      const response = await fetch('/api/keys', { method: 'POST', body: JSON.stringify({ service, key: input.value }) });
      const { error } = await response.json();
      if (error) { status.textContent = error; return; }
      status.textContent = 'Key saved. Restarting…';
      if (await restarted(service)) location.reload();
      else status.textContent = 'Key saved. Stop the app, start it again, then reload this page.';
    } catch {
      status.textContent = 'The app isn’t responding. Check that it is still running, then try again.';
    } finally { button.disabled = false; }
  });
  return form;
}

export function drawSetup(container, { setup, name, localBrain }) {
  if (localBrain) {
    KEYS.claude.title = 'Get better answers';
    KEYS.claude.text = 'Calls use the free AI on this computer. A Claude key should give fuller, more accurate answers.';
  }
  container.append(...setup.filter(item => KEYS[item]).map(keyForm));
  if (setup.includes('consent')) {
    container.append(make('p', { textContent: `Before you share this page or clone the voice, get ${name}'s written consent, then set consentConfirmed to true in persona/persona.json.` }));
  }
  container.hidden = !setup.length;
}
