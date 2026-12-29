# Digital human

A web page where people hold a live voice call with an AI version of a real person, in that person's cloned voice. It speaks English, Hindi and Telugu, and callers can interrupt it.

## Set up

You need Node 24 or later and a [Claude API key](https://platform.claude.com/settings/keys).

1. Run `npm install`, then `npm run dev`, and open http://localhost:3000 in Chrome or Edge.
2. Paste the Claude key into the box on the page. The app checks it and saves it in `.env`. The box appears only on your own computer, and only until calls work; after that, put keys in `.env` yourself.
3. Click the call button and allow the microphone.

To change the person, replace `persona/portrait.jpg` (portrait shape, face in the upper half) and edit `persona/persona.json` and `persona/knowledge.md`. The app restarts when you save; reload the page afterwards. Use `npm start` on a real server.

## Run it free, without a Claude key

Install [Ollama](https://ollama.com), run `ollama pull gemma4:e4b` (6.6 GB), and set `LOCAL_MODEL=gemma4:e4b` in `.env`. A processor is too slow to write answers during a call, so in browser-voice calls this AI only finds the ready-made answer in `persona/questions.json` that fits what the caller means. When none fits, the caller hears one of the `unknownAnswers` in `persona/persona.json`, in turn; each offers another topic, and `next` names the question answered if the caller says yes. With the studio voice it writes replies itself; they are more likely to be wrong than Claude's. A Claude key, once saved, takes over. Speech still goes through the browser's speech service.

## Two kinds of call

| | Browser voice | Studio voice |
| --- | --- | --- |
| Keys | Claude, or none with a local AI | The same, plus ElevenLabs |
| Voice | The browser's built-in voice | Any ElevenLabs voice, including a clone of the person |
| Without a microphone | The greeting plays, and the call asks for a microphone; one plugged in works at once | Not available |
| Interrupting | Just start talking; on phones, tap the photo | Just start talking |
| Language | Detected automatically on computers; phones hear only the browser's own language | Detected automatically |
| Browsers | Chrome or Edge; Edge has a Telugu voice | Any current browser |

The app uses the studio voice as soon as an ElevenLabs key is saved, unless `VOICE_ENGINE` is set (see below).

## Questions and languages

`persona/questions.json` holds common questions, each with an answer in English, Hindi and Telugu. A caller who asks one hears that exact answer about a second after they stop talking, without the AI. The wording needn't be exact: add other ways of asking under `also`. Questions worded quite differently are matched by the AI, which adds about a second. The more questions you add, the more callers can ask. Have the person approve every answer.

There is no language to choose. The browser writes down what the caller says in all three languages at once, and `public/language.js` picks the one that makes sense. The words on the page stay in English; only the voice changes language. The greeting is spoken in the first of the three found in the browser's language settings. A caller can also ask for a language ("tell me about Rotomaker in Telugu", "say that in Hindi").

The tagline, bio, topics, invitation and greeting in `persona/persona.json` also have one text per language. The other words on the page are in `public/strings.js`.

## Clone the voice

### Free, on this computer

`voice-engine/` holds the OmniVoice model, its Python environment (`env/`) and a short sample of the person's voice for each language. `VOICE_ENGINE=voice-engine` in `.env` turns it on; it then replaces both the browser voice and ElevenLabs. No recording leaves the computer.

To change the voice, replace `reference-en.wav`, `reference-hi.wav` or `reference-te.wav` with 4 to 7 seconds of clear, lively speech by one person, ending at a pause, and put its exact words in the `.txt` file of the same name. A wrong transcript spoils the voice, and a recording cut off mid-word adds that word to the start of everything it says. Restart the app afterwards.

On a processor alone, making speech takes about as long as saying it. Greetings and the answers in `persona/questions.json` are made ahead of time and kept in `voice-engine/prepared/`, so they play at once. After you change them, the first start takes 10 to 20 minutes; calls work meanwhile, only slower. The OmniVoice model weights are licensed for non-commercial use (CC BY-NC); a public or commercial site needs the owners' permission or another voice service.

### With ElevenLabs

1. Get the person's written consent, then set `consentConfirmed` to `true` in `persona/persona.json`. Public calls stay off until you do.
2. With an ElevenLabs plan that includes instant voice cloning, put one to two minutes of clear speech in `voice-samples/` and run:

   ```
   npm run clone-voice -- --they-consented voice-samples/recording.mp3
   ```

3. Copy the voice ID it prints into `.env`, then set `usesOwnVoice` to `true` in `persona/persona.json`. Until then, the AI tells callers who ask that the voice is a stand-in.

## How a studio call works

```
microphone → Scribe v3 Live (speech to text, decides when the caller has finished)
           → Claude or the local AI (writes the reply)
           → Eleven v4 Turbo → speaker
```

In a browser-voice call, the browser does the first and last steps.

| File | Job |
| --- | --- |
| `server/session.ts` | One studio call: turns, interruptions, conversation history, time limits |
| `server/browser-session.ts` | One browser-voice call |
| `server/questions.ts` | Recognises a common question however it is worded |
| `public/ears.js`, `public/language.js` | Listening in three languages at once |
| `server/keys.ts` | Checks and saves API keys |
| `server/brain.ts` | Writes the replies, with Claude or a local AI |
| `server/listener.ts` | Live transcription |
| `server/speech.ts` | The cloned voice, one connection per reply |
| `server/voice.ts`, `scripts/voice_server.py`, `scripts/fast_voice.py` | The cloned voice made on this computer |
| `server/persona.ts` | Loads the persona and builds Claude's instructions |
| `server/app.ts` | Web server and call endpoint |
| `public/` | The page, the browser side of both kinds of call, and the key-free preview |

Calls end after `CALL_MINUTES`, or after 90 seconds of silence. API keys stay on the server, and this app stores no audio or transcripts. Anthropic (unless a local AI writes the replies), plus ElevenLabs or the browser's speech service, process them under their own retention terms.

## Check changes

`npm run typecheck` and `npm test`. The tests use stand-ins for the paid services, so they cost nothing.

## Before going public

- Serve it over HTTPS. Browsers block the microphone on plain HTTP, except on localhost.
- Add sign-in or a per-visitor limit. `MAX_CALLS` limits calls at one time, not total spend.
- Publish a privacy policy covering voice data.
