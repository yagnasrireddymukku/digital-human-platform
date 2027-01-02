# Mike's digital twin

A web page where people hold a live voice call with the digital twin of Madhav Reddy Yatham (Mike), founder and CEO of Rotomaker, in his cloned voice. It speaks English, Hindi and Telugu, and callers can interrupt it.

## What we use, and why

| Software | What it does here | Why we use it |
| --- | --- | --- |
| [Node.js](https://nodejs.org) 24 or later | Runs the app: opens the page, keeps the call connected, finds the answer and sends the voice | Free, good at live connections, and runs TypeScript directly |
| TypeScript | The language of the server code | Catches mistakes before the app runs |
| HTML, CSS and JavaScript | The page callers see | Works in the browser with no framework to install or update |
| WebSocket ([`ws`](https://github.com/websockets/ws)) | The live line between the page and the server | Both sides can send at any moment, so replies are quick and can be interrupted |
| Chrome's speech recognition | Turns the caller's speech into text | Free, and understands English, Hindi and Telugu. Chrome sends the speech to Google |
| [Ollama](https://ollama.com) with `gemma4:e4b` | Writes Mike's answers during the call | Free, and runs on this computer |
| OmniVoice (Python and PyTorch) | Makes the cloned voice | Free for non-commercial use, and recordings stay on this computer |

Claude and ElevenLabs are optional paid services. The app can use them, but doesn't need them.

### What happens in a call

```
caller speaks → Chrome turns it into text → Ollama writes an answer from Mike's facts
              → OmniVoice speaks it in his voice, sentence by sentence → Chrome plays it
```

## How to run it

These steps are for Windows.

### From the ZIP, with Mike's voice

1. Install [Node.js](https://nodejs.org) 24 or later.
2. Install [Ollama](https://ollama.com) and keep it open.
3. Unzip the folder and open it. Double-click `START.bat`: it downloads the AI model the first time (6.6 GB) and starts the app. Wait until it says the local AI and the voice are ready, then go to step 5.
4. To start it by hand instead, click the address bar at the top, type `cmd`, press Enter and run these one at a time.

   ```
   ollama pull gemma4:e4b
   npm install
   npm start
   ```

5. Open http://localhost:3000 in Chrome, click the call button and allow the microphone.

To stop, press Ctrl + C. Next time, open Ollama and run only `npm start`.

### From GitHub

Mike's voice files and the settings file `.env` are private, so they are not on GitHub. Without them the app speaks in the browser's own voice.

1. Install Node.js and Ollama as above.
2. Download the code and open a command window in its folder.
3. Run `copy .env.example .env`, open `.env` in Notepad, set `LOCAL_MODEL=gemma4:e4b` and save.
4. Follow steps 4 and 5 above.

To add Mike's voice, get the `voice-engine` folder from the project owner, put it in the project folder, set `VOICE_ENGINE=voice-engine` in `.env` and restart.

### If something goes wrong

| Problem | What to do |
| --- | --- |
| The page doesn't open | Check that `npm start` is still running in the command window |
| "The local AI isn't running" | Open Ollama from the Start menu and call again |
| The app can't hear you | Connect a microphone and allow it in Chrome |
| The voice isn't Mike's | Check that `voice-engine` is there and `VOICE_ENGINE=voice-engine` is in `.env` |

## Change the person or the answers

Use `npm run dev` while you make changes: the app restarts when you save, and you then reload the page. Replace `persona/portrait.jpg` (portrait shape, face in the upper half) and `persona/portrait-cutout.webp`, the same photo without its background, which is the one shown (delete it to show the plain photo), and edit `persona/persona.json`, `persona/questions.json` and `persona/knowledge.md`. The full voice model is needed: a ZIP that holds only prepared clips cannot speak new answers.

## The local AI and Claude

The AI writes every answer itself, using `persona/knowledge.md` and the approved answers in `persona/questions.json` as facts. Only the greeting is prepared. On a processor the voice starts about 6 to 15 seconds after the question, and the local AI needs a minute or two to get ready when the app starts.

For faster calls with approved wording only, set `READY_ANSWERS=true` in `.env`. The local AI then only finds the ready-made answer that fits what the caller means. When none fits, the caller hears one of the `unknownAnswers` in `persona/persona.json`, in turn; each offers another topic, and `next` names the question answered if the caller says yes. Replies the local AI writes are more likely to be wrong than Claude's.

To use Claude instead, put a [Claude API key](https://platform.claude.com/settings/keys) in `.env` as `ANTHROPIC_API_KEY`. It takes over from the local AI.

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

`persona/questions.json` holds common questions, each with an answer in English, Hindi and Telugu. Normally the AI uses the English answers as facts. The rest of this paragraph is about `READY_ANSWERS=true`. A caller who asks one hears that exact answer about a second after they stop talking, without the AI. The wording needn't be exact: add other ways of asking under `also`. `otherAnswers` holds the same answer in other words: a caller who asks again hears a different one, and none comes back until all were used. A language model wrote these ahead of time, because writing and speaking a new answer during a call takes over 20 seconds on a processor. Questions worded quite differently are matched by the AI, which adds about a second. The more questions you add, the more callers can ask. `date` gives the day a question is about (the 2027 holidays have one), and a question with `nextDate`, such as "When is the next holiday?", is answered with the nearest of them that isn't over. Have the person approve every answer.

There is no language to choose. The browser writes down what the caller says in all three languages at once, and `public/language.js` picks the one that makes sense. The words on the page stay in English; only the voice changes language. The greeting is spoken in the first of the three found in the browser's language settings. A caller can also ask for a language ("tell me about Rotomaker in Telugu", "say that in Hindi").

The tagline, bio, topics, invitation and greeting in `persona/persona.json` also have one text per language. The other words on the page are in `public/strings.js`.

## Clone the voice

### Free, on this computer

On the owner's computer, `voice-engine/` holds the OmniVoice model, a complete Python (`python/`, the official embeddable Python 3.13 with every package the voice needs) and a short sample of the person's voice for each language. `VOICE_ENGINE=voice-engine` in `.env` turns it on; it then replaces both the browser voice and ElevenLabs. No recording leaves the computer.

`python/` works on any 64-bit Windows computer, with nothing to install. An `env/` folder (a normal Python virtual environment) is used only when `python/` is missing; it works only on the computer where it was made, so leave it out when you share the project.

To change the voice, replace `reference-en.wav`, `reference-hi.wav` or `reference-te.wav` with 4 to 7 seconds of clear, lively speech by one person, ending at a pause, and put its exact words in the `.txt` file of the same name. A wrong transcript spoils the voice, and a recording cut off mid-word adds that word to the start of everything it says. Restart the app afterwards.

On a processor alone, making speech takes about as long as saying it. Greetings, and with `READY_ANSWERS=true` the answers in `persona/questions.json`, are made ahead of time and kept in `voice-engine/prepared/`, so they play at once. Each new or changed answer takes about 15 seconds per language to make, so the whole set takes several hours the first time. Calls work meanwhile: finished answers play at once, the others are slower. The OmniVoice model weights are licensed for non-commercial use (CC BY-NC); a public or commercial site needs the owners' permission or another voice service.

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
| `public/light.js`, `public/voice.js` | The light behind the page, which moves with his voice, and the voice drawn as bars |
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
