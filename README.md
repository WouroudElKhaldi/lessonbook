# Lessonbook

A Chrome extension that turns the lesson you're watching into notes you can really use later, then helps you explain it **your** way.

## What you get from one lesson
- **Every concept in full:** what it is, how it works, an example, and why it matters. Not a five-line summary.
- **How they explained it:** the example, the comparison or the story the teacher used, next to each concept, with the minute in the video. Click the minute to go there.
- **Words, code, things to remember, and questions** to test yourself.
- **My way:** new angles to talk about the same idea in your own voice. Each one shows their way next to yours. It's told never to reuse the teacher's examples, and never to invent a story about you: it leaves a `[YOU: ...]` blank.

Everything is sorted by **course › group › lesson**, in the platform's own order. The course and lesson come from the address, the group comes from the lesson menu on the page. You can rename all three.

## Install
1. Download this repo (Code → Download ZIP) and unzip it, or clone it.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and choose the `extension` folder.
4. Click the Lessonbook icon, open **Settings**, and paste your [DeepSeek key](https://platform.deepseek.com/api_keys).

It needs Chrome 123 or newer. There is nothing to build, except for one optional step: to let Lessonbook **listen** to videos without captions, install [Node](https://nodejs.org) and run this once in the repo folder, then reload the extension:
```
npm install
npm run vendor
```
It copies the speech engine into `extension/vendor`.

## Use it
Open a lesson, click the Lessonbook icon, then **Take notes from this page**.

| The video | What happens |
|---|---|
| has captions, or a transcript on the page | Lessonbook reads them |
| is a player from another website | It asks for your permission first, for that player only |
| has no captions | Lessonbook plays the video, listens, and writes down what's said. Or paste a transcript (`.srt`, `.vtt` or text), or use only the page's text |

It can't see what's drawn on the screen.

### Listening
- Speech becomes text **on your computer**, with Whisper. The sound isn't sent anywhere. The first time, it downloads a speech model of about 80 MB.
- Play at x1, x1.5 or x2, skip or pause: the minutes in your notes stay right.
- Turn off "Let me hear it too" and it listens in silence while you do something else. Keep the panel and the lesson's tab open.
- What it hears is saved as it goes. Close the panel halfway, and you can continue from there.

## Your data
- Notes stay in your browser. There is no account, no server and no tracking.
- The lesson's text goes to DeepSeek only when you press a button.
- Lessonbook can read a page only after you click its icon there.
- Your key is kept in the browser's extension storage, without extra encryption. It's never in a backup file.
- Removing the extension deletes your notes: use **Settings → Save a backup**.

Keep the notes for yourself: lessons belong to the people who made them.

## How it works
| File | Job |
|---|---|
| `lib/read-page.js` | Runs inside the lesson: finds the text, the captions and the place in the menu |
| `lib/place.js` | Course, group and lesson from the address and the page |
| `lib/transcript.js` | Reads every kind of transcript, and splits long ones |
| `lib/listen.js`, `lib/sound.js`, `lib/listen-worker.js` | Follows the video, cuts the sound in quiet moments, turns it into text |
| `lib/notes.js`, `lib/prompts.js` | Detailed notes part by part, then one last question to tie them together |
| `lib/store.js` | Saving, backup and restore |

Two details I like:
- **AI answers are never trusted.** They're checked, shown as plain text (never HTML), and an invented minute is moved to a real one or removed.
- **The access is tiny.** The extension doesn't ask to read all your websites.

## Tests
```
npm install
npm test                                  # the logic
npx playwright-core install chromium
npm run test:browser                      # the real extension on a fake course, with a fake AI
npm run test:listen -- speech.webm "words said in it"   # real listening, slow, not in CI
```

## Your own voice
Write how you sound in **Settings**, or put it in `extension/my-voice.txt`, which Git ignores.

## License
MIT. The speech engine isn't in this repo. It's [Transformers.js](https://github.com/huggingface/transformers.js) (Apache 2.0) and [ONNX Runtime](https://github.com/microsoft/onnxruntime) (MIT). The fonts, Bricolage Grotesque and JetBrains Mono, are under the [SIL Open Font License](https://openfontlicense.org).
