import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { after, before, beforeEach, test } from 'node:test';
import WebSocket from 'ws';
import { resolve } from 'node:path';
import { createApp } from '../server/app.ts';
import { LocalBrain } from '../server/brain.ts';
import { setEnvValue } from '../server/keys.ts';
import { loadPersona } from '../server/persona.ts';
import { askedLanguage, asksToRepeat, comingUp, findQuestion } from '../server/questions.ts';
import { takeSpeakable } from '../server/sentences.ts';
import { listen, persona, startFakes } from './fakes.ts';

let fakes: Awaited<ReturnType<typeof startFakes>>;
let port: number;
let app: ReturnType<typeof createApp>;

before(async () => {
  fakes = await startFakes();
  app = createApp({ ...fakes, persona, mode: 'studio', setup: [], envFile: 'unused' });
  port = await listen(app);
});
after(() => { for (const s of [app, fakes.eleven.server, fakes.claude.server]) { s.close(); s.closeAllConnections(); } });
beforeEach(() => { fakes.claude.requests = []; fakes.claude.replies = []; fakes.eleven.spoken = []; fakes.eleven.msPerChar = 1; });

const sleep = (ms: number) => new Promise(done => setTimeout(done, ms));
async function until(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 300; i += 1) { if (check()) return; await sleep(10); }
  assert.fail(`Timed out waiting for ${what}`);
}

async function dial() {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/call`, { origin: `http://127.0.0.1:${port}` });
  const messages: any[] = [];
  let audioBytes = 0;
  socket.on('message', (data: Buffer, binary) => { if (binary) audioBytes += data.length; else messages.push(JSON.parse(data.toString())); });
  await once(socket, 'open');
  await until(() => audioBytes > 0, 'greeting audio');
  return { socket, messages, audio: () => audioBytes, hangUp: async () => { socket.close(); await once(socket, 'close'); await sleep(30); } };
}

test('greets, listens, and answers with the full conversation as context', async () => {
  const call = await dial();
  assert.deepEqual(call.messages[0], { type: 'ready', seconds: 60, sampleRate: 24000 });
  assert.equal(fakes.eleven.spoken.join('').trim(), persona.greeting.en);

  call.socket.send(Buffer.alloc(1600));
  await until(() => fakes.eleven.audioReceived >= 1600, 'caller audio to reach transcription');
  assert.match(fakes.eleven.sttUrls.at(-1)!, /language_code=en&secondary_languages=hi&secondary_languages=te/);

  await sleep(150); // greeting finishes playing
  fakes.claude.replies = ['నమస్కారం! మీరు ఎలా ఉన్నారు? చెప్పండి.'];
  fakes.eleven.hear('committed', 'నమస్తే');
  await until(() => fakes.eleven.spoken.join('').includes('చెప్పండి'), 'spoken reply');
  const request = fakes.claude.requests[0];
  assert.deepEqual(request.messages.map((m: any) => [m.role, m.content]), [
    ['user', '(The call has just connected.)'], ['assistant', persona.greeting.en], ['user', 'నమస్తే'],
  ]);
  assert.equal(request.output_config.effort, 'low');
  await call.hangUp();
});

test('an interruption stops the voice and keeps only what was heard', async () => {
  const call = await dial();
  await sleep(150);
  fakes.eleven.msPerChar = 20;
  const long = 'One two three four five six. Seven eight nine ten eleven twelve. Thirteen fourteen fifteen.';
  fakes.claude.replies = [long, 'Sure.'];
  fakes.eleven.hear('committed', 'Tell me a story');
  await until(() => fakes.eleven.spoken.join('').includes('fifteen'), 'long reply');
  await sleep(500);
  const before = call.messages.filter(m => m.type === 'stop').length;
  fakes.eleven.hear('partial', 'mm'); // too short to count
  await sleep(50);
  assert.equal(call.messages.filter(m => m.type === 'stop').length, before);
  fakes.eleven.hear('partial', 'wait a second');
  await until(() => call.messages.filter(m => m.type === 'stop').length > before, 'stop');
  fakes.eleven.hear('committed', 'Wait a second, stop.');
  await until(() => fakes.claude.requests.length === 2, 'second request');
  const heard = fakes.claude.requests[1].messages.at(-2);
  assert.equal(heard.role, 'assistant');
  assert.match(heard.content, /^One two three.*…$/);
  assert.ok(heard.content.length < long.length / 2, heard.content);
  await call.hangUp();
});

test('a caller who keeps talking while we think gets one combined turn', async () => {
  const call = await dial();
  await sleep(150);
  fakes.eleven.hear('committed', 'I was wondering');
  fakes.eleven.hear('committed', 'if you could help');
  await until(() => fakes.claude.requests.some(r => r.messages.length === 4), 'combined request');
  const last = fakes.claude.requests.find(r => r.messages.length === 4);
  assert.deepEqual(last.messages.slice(-2).map((m: any) => m.content), ['I was wondering', 'if you could help']);
  await call.hangUp();
});

test('refuses other websites, extra callers, and files outside public/', async () => {
  const foreign = new WebSocket(`ws://127.0.0.1:${port}/call`, { origin: 'https://evil.example' });
  const [error] = await once(foreign, 'error');
  assert.match(String(error), /403/);

  const call = await dial();
  const second = new WebSocket(`ws://127.0.0.1:${port}/call`, { origin: `http://127.0.0.1:${port}` });
  const [code] = await once(second, 'close');
  assert.equal(code, 4001);
  await call.hangUp();

  const base = `http://127.0.0.1:${port}`;
  assert.equal((await fetch(`${base}/..%2fpackage.json`)).status, 404);
  assert.equal((await fetch(`${base}/portrait`)).status, 200);
  assert.doesNotMatch(await (await fetch(`${base}/api/persona`)).text(), /secret-key|speakingStyle|knowledge/);
});

test('splits speech at sentence ends in all three languages', () => {
  assert.deepEqual(takeSpeakable('Hello there. How a', true), ['Hello there. ', 'How a']);
  assert.deepEqual(takeSpeakable('यह ठीक है। और', false), ['यह ठीक है। ', 'और']);
  assert.deepEqual(takeSpeakable('అవును, నిజమే! మరి', true), ['అవును, నిజమే! ', 'మరి']);
  assert.deepEqual(takeSpeakable('Well, yes', true), ['', 'Well, yes']);
});

test('browser mode: takes turns, and remembers only what was heard before an interruption', async () => {
  const browserApp = createApp({ ...fakes, persona, mode: 'browser', setup: [], envFile: 'unused' });
  const browserPort = await listen(browserApp);
  const socket = new WebSocket(`ws://127.0.0.1:${browserPort}/call`, { origin: `http://127.0.0.1:${browserPort}` });
  const messages: any[] = [];
  socket.on('message', data => messages.push(JSON.parse(data.toString())));
  const replies = () => messages.filter(m => m.type === 'reply_end').length;
  await until(() => replies() === 1, 'greeting');

  fakes.claude.replies = ['First sentence here. Second sentence here.'];
  socket.send(JSON.stringify({ type: 'turn', text: 'Hello' }));
  await until(() => replies() === 2, 'first answer');
  assert.deepEqual(messages.filter(m => m.type === 'say').map(m => m.text.trim()), [persona.greeting.en, 'First sentence here.', 'Second sentence here.']);

  socket.send(JSON.stringify({ type: 'interrupt', heardChars: 14 }));
  socket.send('not json');
  socket.send(JSON.stringify({ type: 'turn', text: 'Something else' }));
  await until(() => replies() === 3, 'second answer');
  assert.deepEqual(fakes.claude.requests.at(-1).messages.map((m: any) => m.content),
    ['(The call has just connected.)', persona.greeting.en, 'Hello\n(Reply only in English.)', 'First sentence…', 'Something else\n(Reply only in English.)']);
  socket.close();
  browserApp.close();
  browserApp.closeAllConnections();
});

test('keys: other websites and malformed keys are refused; saving keeps other settings', async () => {
  const url = `http://127.0.0.1:${port}/api/keys`;
  const post = (origin: string, key: string) =>
    fetch(url, { method: 'POST', headers: { Origin: origin }, body: JSON.stringify({ service: 'claude', key }) });
  assert.equal((await post('https://evil.example', 'x'.repeat(40))).status, 403);
  assert.equal((await post(`http://127.0.0.1:${port}`, 'bad\nHOST=0.0.0.0')).status, 422);
  assert.equal(setEnvValue('A=1\nKEY=\nB=2\n', 'KEY', 'v$&'), 'A=1\nKEY=v$&\nB=2\n');
  assert.equal(setEnvValue('A=1', 'KEY', 'v'), 'A=1\nKEY=v\n');
});

test('local AI: joins text split across network chunks, and reports failures plainly', async () => {
  let body: any;
  const ollama = createServer(async (request, response) => {
    let raw = '';
    for await (const part of request) raw += part;
    body = JSON.parse(raw);
    const lines = Buffer.from('{"message":{"content":"నమ"}}\n{"message":{"content":"స్తే."}}\n{"message":{"content":""},"done":true}\n');
    response.write(lines.subarray(0, 26));
    await sleep(20);
    response.end(lines.subarray(26));
  });
  const url = `http://127.0.0.1:${await listen(ollama)}`;
  const write = async () => {
    let text = '';
    for await (const part of new LocalBrain(url, 'm').write('system', [{ role: 'user', content: 'hi' }], new AbortController().signal)) text += part;
    return text;
  };
  assert.equal(await write(), 'నమస్తే.');
  assert.deepEqual(body.messages.map((m: any) => m.role), ['system', 'user']);
  ollama.closeAllConnections();
  await new Promise(done => ollama.close(done));
  await assert.rejects(write(), /local AI isn't running/);
});

test('interrupting: hears the caller over the reply, but not its own echo', async () => {
  // @ts-expect-error browser module without types
  const { callerWords } = await import('../public/echo.js');
  const said = 'I started Rotomaker in two thousand eight. It began with about fifteen people. Start by learning the fundamentals.';
  assert.equal(callerWords('i started roto maker in 2008 it began with about 15 people', said), '');
  assert.equal(callerWords('start by learning the fundamental', said), '');
  assert.equal(callerWords('yeah okay', said), '');
  assert.equal(callerWords('about fifteen people but how do I join', said), 'but how do I join');
  assert.equal(callerWords('wait', said), 'wait');
  assert.equal(callerWords('ఆగండి', 'రోటోమేకర్ రెండు వేల ఎనిమిదిలో మొదలైంది.'), 'ఆగండి');
  assert.equal(callerWords('రోటోమేకర్ రెండు వేల ఎనిమిదిలో', 'రోటోమేకర్ రెండు వేల ఎనిమిదిలో మొదలైంది.'), '');
  assert.equal(callerWords('मुझे कोर्स की फीस बताइए', 'पहले काम की क्वालिटी पर ध्यान दें।'), 'मुझे कोर्स की फीस बताइए');
});

test('cloned voice: replies carry audio in order, and an interruption cancels speech being made', async () => {
  let cancelled = 0;
  const voice = {
    speak: (text: string, signal: AbortSignal) => new Promise<Buffer>((done, failed) => {
      const timer = setTimeout(() => done(Buffer.from(text)), text.startsWith('First') ? 80 : 10);
      signal.addEventListener('abort', () => { cancelled += 1; clearTimeout(timer); failed(new Error('aborted')); });
    }),
  };
  const voiceApp = createApp({ ...fakes, persona, voice, mode: 'browser', setup: [], envFile: 'unused' });
  const voicePort = await listen(voiceApp);
  const socket = new WebSocket(`ws://127.0.0.1:${voicePort}/call`, { origin: `http://127.0.0.1:${voicePort}` });
  const messages: any[] = [];
  socket.on('message', data => messages.push(JSON.parse(data.toString())));
  const ends = () => messages.filter(m => m.type === 'reply_end').length;
  await until(() => ends() === 1, 'greeting');
  fakes.claude.replies = ['First sentence here. Second sentence here.', 'First one again. Never heard.', 'All good now.'];
  socket.send(JSON.stringify({ type: 'turn', text: 'Hello' }));
  await until(() => ends() === 2, 'answer');
  const said = messages.filter(m => m.type === 'say');
  assert.deepEqual(said.map(m => m.text.trim()), [persona.greeting.en, 'First sentence here.', 'Second sentence here.']);
  assert.ok(said.every(m => Buffer.from(m.audio, 'base64').toString() === m.text));

  socket.send(JSON.stringify({ type: 'turn', text: 'More' }));
  await sleep(50);
  cancelled = 0;
  socket.send(JSON.stringify({ type: 'interrupt', heardChars: 0 }));
  socket.send(JSON.stringify({ type: 'turn', text: 'Stop' }));
  await until(() => ends() === 3, 'last answer');
  assert.ok(cancelled >= 1);
  assert.equal(messages.filter(m => m.type === 'say').at(-1).text.trim(), 'All good now.');
  assert.ok(!messages.some(m => m.text?.includes('again')));
  socket.close();
  voiceApp.close();
  voiceApp.closeAllConnections();
});

test('browser mode: known questions skip the AI and are answered in the language asked', async () => {
  const quickApp = createApp({ ...fakes, persona, mode: 'browser', setup: [], envFile: 'unused' });
  const quickPort = await listen(quickApp);
  const socket = new WebSocket(`ws://127.0.0.1:${quickPort}/call?language=hi`, { origin: `http://127.0.0.1:${quickPort}` });
  let messages: any[] = [];
  socket.on('message', data => messages.push(JSON.parse(data.toString())));
  /** Sends a message, waits for the reply to end, and returns what was said. */
  const say = async (message?: object): Promise<string> => {
    if (message) socket.send(JSON.stringify(message));
    await until(() => messages.some(m => m.type === 'reply_end'), 'reply');
    const said = messages.filter(m => m.type === 'say').map(m => m.text).join('');
    messages = [];
    return said;
  };
  assert.equal(await say(), persona.greeting.hi);
  assert.equal(await say({ type: 'turn', text: 'who are you', language: 'en' }), 'Part one. Part two.');
  assert.equal(await say({ type: 'turn', text: 'మీరు ఎవరు?', language: 'en' }), 'మొదటిది.');
  assert.equal(await say({ type: 'turn', text: 'who are you in Telugu', language: 'en' }), 'మొదటిది.');
  assert.equal(await say({ type: 'turn', text: 'say that in Hindi', language: 'en' }), 'पहला।');
  assert.equal(await say({ type: 'turn', text: 'ఇంగ్లీష్‌లో చెప్పండి', language: 'te' }), 'Part one. Part two.');
  assert.equal(fakes.claude.requests.length, 0);

  fakes.claude.replies = ['ठीक है।'];
  assert.equal(await say({ type: 'turn', text: 'Something new', language: 'hi' }), 'ठीक है।');
  assert.match(fakes.claude.requests.at(-1).messages.at(-1).content, /^Something new\n.*Hindi/);
  socket.close();
  quickApp.close();
  quickApp.closeAllConnections();
});

test('live answers: the AI writes every reply after the greeting, knowing the approved answers', async () => {
  const brain = {
    asked: [] as { system: string; last: string }[],
    async *write(system: string, messages: { content: string }[]) { this.asked.push({ system, last: messages.at(-1)!.content }); yield 'Written just now.'; },
    choose: () => assert.fail('must not pick a prepared answer'),
  };
  const liveApp = createApp({ ...fakes, brain, config: { ...fakes.config, readyAnswers: false }, persona, mode: 'browser', setup: [], envFile: 'unused' });
  const livePort = await listen(liveApp);
  const socket = new WebSocket(`ws://127.0.0.1:${livePort}/call`, { origin: `http://127.0.0.1:${livePort}` });
  const messages: any[] = [];
  socket.on('message', data => messages.push(JSON.parse(data.toString())));
  const ends = () => messages.filter(m => m.type === 'reply_end').length;
  await until(() => ends() === 1, 'greeting');
  socket.send(JSON.stringify({ type: 'turn', text: 'who are you', language: 'en' }));
  await until(() => ends() === 2, 'reply');
  assert.deepEqual(messages.filter(m => m.type === 'say').map(m => m.text), [persona.greeting.en, 'Written just now.']);
  assert.equal(brain.asked[0]!.last, 'who are you');
  assert.match(brain.asked[0]!.system, /Who are you\? Part one\. Part two\./);
  socket.close();
  liveApp.close();
  liveApp.closeAllConnections();
});

test('the same question is answered in other words, until every wording was used', async () => {
  const texts = ['One.', 'Two.', 'Three.', 'Not ready.'].map(en => ({ en, hi: `${en} hi`, te: `${en} te` }));
  const question = { ...persona.questions[0]!, answer: texts[0]!, otherAnswers: texts.slice(1) };
  const voice = { speak: async () => Buffer.alloc(2), isReady: (text: string) => !text.startsWith('Not') };
  const app = createApp({ ...fakes, voice, persona: { ...persona, questions: [question] }, mode: 'browser', setup: [], envFile: 'unused' });
  const port = await listen(app);
  const socket = new WebSocket(`ws://127.0.0.1:${port}/call`, { origin: `http://127.0.0.1:${port}` });
  const said: string[] = [];
  let ends = 0;
  socket.on('message', data => {
    const message = JSON.parse(data.toString());
    if (message.type === 'say') said.push(message.text);
    if (message.type === 'reply_end') ends += 1;
  });
  await until(() => ends === 1, 'greeting');
  for (const [i, text] of ['who are you', 'who are you', 'who are you', 'who are you', 'say that in Hindi'].entries()) {
    socket.send(JSON.stringify({ type: 'turn', text, language: 'en' }));
    await until(() => ends === i + 2, text);
  }
  const [, first, second, third, fourth, inHindi] = said;
  assert.deepEqual([first, second, third].sort(), ['One.', 'Three.', 'Two.']);
  assert.equal(fourth, first);
  assert.equal(inHindi, `${fourth} hi`);
  socket.close();

  // The next call goes on with the next wording.
  await until(() => socket.readyState === WebSocket.CLOSED, 'first call closed');
  const next = new WebSocket(`ws://127.0.0.1:${port}/call`, { origin: `http://127.0.0.1:${port}` });
  const heard: string[] = [];
  next.on('message', data => {
    const message = JSON.parse(data.toString());
    if (message.type === 'say') heard.push(message.text);
  });
  await until(() => heard.length === 1, 'second greeting');
  next.send(JSON.stringify({ type: 'turn', text: 'who are you', language: 'en' }));
  await until(() => heard.length === 2, 'answer on the second call');
  assert.equal(heard[1], second);
  next.close();
  app.close();
  app.closeAllConnections();
});

test('known questions are recognised as speech-to-text writes them, and others are left to the AI', async () => {
  const { questions } = loadPersona(resolve(import.meta.dirname, '../persona'));
  const found = (asked: string) => findQuestion(questions, asked)?.ask.en;
  const heard: Record<string, string[]> = {
    'How did you start Rotomaker?': ['how did you  start roto maker', 'how did you star how to make her', 'so how did you start your company sir', 'आपने रोटी मेकर कैसे शुरू किया', 'మీరు రోడ్డు మేకర్  ఎలా మొదలుపెట్టారు'],
    'What does Rotomaker do?': ['what is  your company do', 'आपकी कंपनी क्या करती है', 'మీ కంపెనీ  ఏమి చేస్తుంది'],
    'Tell me about Rotomaker': ['tell me about roto maker', 'can you tell me about your company', 'रोटोमेकर के बारे में बताओ', 'మీ కంపెనీ గురించి చెప్పండి', 'రోటో మేకర్ గురించి చెప్పు'],
    'Can you tell me about your academy?': ['can you tell me about  your Academy', 'मुझे अपनी अकादमी के बारे में बताइए', 'మీ అకాడమీ గురించి  చెప్పండి'],
    'Where did you work before?': ['where did you  work before', 'आप पहले कहां काम करते थे', 'ఎందుకు ముందు మీరు  ఎక్కడ పని చేశారు'],
    'Did you win any awards?': ['did you win any  awards', 'क्या आपको कोई अवार्ड मिला है', 'మీకు ఏమైనా  అవార్డులు వచ్చా'],
    'Are you a real person?': ['are you a  real person', 'क्या आप असली इंसान हैं', 'మీరు  నిజమైన మనిషే'],
    'What is rotoscoping?': ['what is rotoscoping', 'रोटोस्कोपिंग क्या होता है', 'రోటోస్కోపింగ్ అంటే ఏమిటి'],
    'Tell me about your family': ['tell me about your family', 'మీ కుటుంబం గురించి చెప్పండి', 'अपने परिवार के बारे में बताइए'],
    'How many people work at Rotomaker?': ['how many people work at roto maker'],
    'How are you?': ['how are you', 'आप कैसे हैं', 'మీరు  ఎలా ఉన్నారు'],
  };
  for (const [question, ways] of Object.entries(heard)) for (const way of ways) assert.equal(found(way), question, way);
  for (const other of [
    'What is your age?', 'Can you tell me about your movies?',
    'అపార్ట్‌మెంట్ గురించి చెప్పండి',
    'आपके कितने बच्चे हैं?', 'आप कहाँ रहते हैं?', 'మీకు పిల్లలు ఉన్నారా?', 'మీరు ఎక్కడ ఉంటారు?',
  ]) assert.equal(found(other), undefined, other);
});

test('holidays: each is found in every language, and the next one follows the date', () => {
  const { questions } = loadPersona(resolve(import.meta.dirname, '../persona'));
  const found = (asked: string) => findQuestion(questions, asked)?.ask.en;
  for (const [asked, question] of [
    ['when is diwali', 'When is Diwali?'], ['is ugadi a holiday', 'When is Ugadi?'], ['संक्रांति कब है', 'When is Sankranti?'], ['దసరా ఎప్పుడు', 'When is Dussehra?'],
    ['is there a holiday in april', 'When is Ugadi?'], ['which holidays are in november', 'Which months have no holidays?'], ['is tomorrow a holiday', 'When is the next holiday?'],
    ['happy diwali', 'Happy new year'], ['who is mahatma gandhi', 'Who is Mahatma Gandhi?'],
  ]) assert.equal(found(asked!), question, asked);
  const next = (year: number, month: number, day: number) => comingUp(questions, new Date(year, month - 1, day, 23))?.ask.en;
  assert.equal(next(2026, 12, 30), 'When is New Year?');
  assert.equal(next(2027, 1, 26), 'When is Republic Day?');
  assert.equal(next(2027, 1, 27), 'When is Shivaratri?');
  assert.equal(next(2027, 12, 26), undefined);
});

test('local AI in a browser call: finds the answer that fits by meaning, or offers another topic', async () => {
  const picks = [' 1', '0', 'sorry', '0'];
  let warmedUp = false;
  const ollama = createServer(async (request, response) => {
    let raw = '';
    for await (const part of request) raw += part;
    const hello = JSON.parse(raw).messages.at(-1).content === 'Caller: Hello';
    if (hello) warmedUp = true;
    response.end(JSON.stringify({ message: { content: hello ? '0' : picks.shift() } }));
  });
  const brain = new LocalBrain(`http://127.0.0.1:${await listen(ollama)}`, 'm');
  const localApp = createApp({ ...fakes, brain, persona, mode: 'browser', setup: [], envFile: 'unused' });
  const localPort = await listen(localApp);
  const socket = new WebSocket(`ws://127.0.0.1:${localPort}/call`, { origin: `http://127.0.0.1:${localPort}` });
  const said: string[] = [];
  let ends = 0;
  socket.on('message', data => {
    const message = JSON.parse(data.toString());
    if (message.type === 'say') said.push(message.text);
    if (message.type === 'reply_end') ends += 1;
  });
  await until(() => ends === 1 && warmedUp, 'greeting');
  for (const [i, [text, language]] of [['your identity', 'en'], ['cricket', 'hi'], ['weather', 'te'], ['yes please', 'en'], ['yes please', 'en']].entries()) {
    socket.send(JSON.stringify({ type: 'turn', text, language }));
    await until(() => ends === i + 2, text!);
  }
  assert.deepEqual(said, [persona.greeting.en, 'Part one. Part two.', 'मेरे बारे में?', 'నా గురించి?', 'Part one. Part two.', 'Ask about me?']);
  socket.close();
  localApp.close();
  localApp.closeAllConnections();
  ollama.close();
  ollama.closeAllConnections();
});

test('notices when the caller asks for a language', () => {
  assert.deepEqual(askedLanguage('tell me about Rotomaker in Telugu'), { language: 'te', rest: 'tell me about Rotomaker' });
  assert.deepEqual(askedLanguage('रोटोमेकर के बारे में हिंदी में बताइए'), { language: 'hi', rest: 'रोटोमेकर के बारे में बताइए' });
  assert.deepEqual(askedLanguage('రోటోమేకర్ గురించి తెలుగులో చెప్పండి'), { language: 'te', rest: 'రోటోమేకర్ గురించి చెప్పండి' });
  assert.equal(askedLanguage('do you work in Hindi films'), undefined);
  assert.equal(askedLanguage('can you speak Telugu'), undefined);
  assert.ok(asksToRepeat(askedLanguage('से था इन हिंदी')!.rest));
  assert.ok(asksToRepeat('can you say that again'));
  assert.ok(!asksToRepeat('tell me about roto'));
});

test('automatic language: picks the language whose everyday words were heard', async () => {
  // @ts-expect-error browser module without types
  const { pickLanguage } = await import('../public/language.js');
  // What Chrome really wrote for the same speech in each language.
  const cases: [string, Record<string, string>][] = [
    ['en', { en: 'what is your company do', hi: 'व्हाट इस योर कंपनी दो', te: 'వాట్ ఇస్ యువర్ కంపెనీ' }],
    ['en', { en: 'did you win any awards', hi: 'डिड यू विन अन्य अवार्ड', te: 'డిడ్ యు వేన్ ఎనీ వర్' }],
    ['hi', { en: 'aapki company kya karti hai', hi: 'आपकी कंपनी क्या करती है', te: 'ఆప్ కి కంపెనీ క్యా కర్తీ' }],
    ['hi', { en: 'main VFX sikhana chahta hun', hi: 'मैं वीएफएक्स सीखना चाहता हूं', te: 'మే బి ఎఫ్ ఎక్స్ సికినా చాహ' }],
    ['te', { en: 'Meri Rohtak', hi: 'मेरी रोटोमिकल', te: 'మీరు రోడ్డు మేకర్ ఎలా మొదలుపెట్టా' }],
    ['te', { en: 'award locha', hi: 'मेरे को यह महीना अवार्ड', te: 'మీకు ఏమైనా అవార్డులు వచ్చా' }],
    ['te', { en: 'Veeru nijamaina manushya', hi: 'वीरू निजामैना मनुष्य', te: 'మీరు నిజమైన మనిషే' }],
  ];
  for (const [language, heard] of cases) for (const usual of ['en', 'hi', 'te']) assert.equal(pickLanguage(heard, usual), language, JSON.stringify(heard));
});
