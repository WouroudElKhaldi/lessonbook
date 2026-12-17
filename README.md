# Lessonbook

One book for everything you learn online. A Chrome extension that turns the lesson or video you're on into notes you can study, then helps you talk about it **your** way.

## Screenshots

Made with sample lessons.

<p align="center">
  <img src="docs/screenshots/lesson-laptop.webp" width="74%" alt="One lesson in the book on a laptop" />
  <img src="docs/screenshots/lesson-phone.webp" width="22%" alt="One lesson in the book on a phone" />
</p>

## What you get from one lesson
- **A summary you read in one minute:** one sentence, a few short points, an example, and one thing to do now. It's made for people who lose focus in long texts.
- **Every concept in full:** what it is, how it works, an example, and why it matters.
- **How they explained it:** the example, the comparison or the story the teacher used, next to each concept, with the minute in the video. Click the minute to go there.
- **Study notes:** what to keep in mind, what people mix up, what the lesson leaves out, exercises and questions.
- **The transcript:** what they say in the video, and what is written on the page.
- **Content ideas:** first an honest answer to "is it worth posting?", then new angles in your own voice: one piece, several, or a series of short parts. Each one shows their way next to yours. It's told never to reuse the teacher's examples, and never to invent a story about you: it leaves a `[YOU: ...]` blank.

Everything is sorted by **program › course › group › lesson**, in the platform's own order. The course and lesson come from the address, the group comes from the lesson menu on the page. You can change all of them.

**Programs** are the things you follow: a software accelerator, a guitar channel on YouTube, a project management course on Coursera. Lessonbook asks once per course, and remembers. The AI is told what the program is about, and you choose for each one if you want content ideas from it. On YouTube, the channel is the course.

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
- Speech becomes text **on your computer**, with Whisper, and the sound isn't sent anywhere. The first time, it downloads a speech model: about 80 MB for English, 570 MB for other languages.
- **Arabic mixed with English** works: choose "Arabic + English". It needs a graphics chip that supports WebGPU (most laptops from the last few years). The notes come out in the language you choose in Settings.
- What it misheard in Arabic is corrected by DeepSeek before the notes are written. Words nobody can understand become `[unclear]`, and the notes say where they had to guess. For lessons you already have: open the lesson in the panel, then **Transcript → Correct this lesson**.
- **Get the words without playing it** reads the sound directly from players that send a video in small pieces (HLS), through the lesson's own page. Nothing is saved except the words. It doesn't work on protected videos: Lessonbook leaves those alone, and you can still let it listen.
- If you add a [Groq](https://console.groq.com) key, you choose each time under **Turn speech into text**: on Groq (faster and more accurate, but the sound leaves your computer) or on your computer, the original way. It remembers your last choice.
- Play at x1, x1.5 or x2, skip or pause: the minutes in your notes stay right.
- **You can close the panel.** Listening and writing go on in the background. The icon shows "…" while it works, "✓" when your notes are ready and "!" if something went wrong.
- The lesson's tab must stay open, because the video plays there. You can use other tabs meanwhile, and the laptop won't go to sleep by itself.
- Turn off "Let me hear it too" and it listens in silence while you do something else.
- What it hears is saved as it goes. If the lesson's tab is closed halfway, you can continue from there.
- If it has to stop early, it tells you where and why, and offers to continue. It never writes half a lesson in silence.

## Your book
Everything you learn, on one shelf: each program, its courses, and their lessons in order, to read like a book. It's a small website on your own computer, so it needs [Node](https://nodejs.org) 24, but no internet.

Double-click `OPEN-MY-BOOK.cmd`, or run `npm run book`. It opens at `http://127.0.0.1:4950`. New lessons come in by themselves, also the ones you made while it was closed. You can search in everything, go from one lesson to the next, and mark what you've read. **Change the order** lets you drag courses, modules and lessons into your own order.

At the end of a lesson, **Export this lesson** saves all of it as a PDF, a Word file or Markdown. The PDF is made by the Chrome on your computer, so nothing is sent anywhere.

The lessons are saved in `my-lessons`, which Git ignores. They stay there even if you remove the extension.

## Your data
- Notes stay in your browser, and in your book if you use it. There is no account, no online server and no tracking.
- The lesson's text goes to DeepSeek only when you press a button. Sound goes to Groq only if you add its key.
- Lessonbook can read a page only after you click its icon there.
- Your key is kept in the browser's extension storage, without extra encryption. It's never in a backup file.
- **Settings → Delete all lessons** empties it. Your keys and programs stay.
- You can move or rename the folder: the `key` in the manifest keeps the extension the same for Chrome, with its notes.
- Removing the extension deletes your notes: use **Settings → Save a backup**.
- Finished lessons can also go to a program of your own. Lessonbook offers each one to `http://127.0.0.1:4949/lesson` (your own computer), as JSON with five Markdown files. If nothing answers, the lesson waits. See `lib/folder.js`.

Keep the notes for yourself: lessons belong to the people who made them.

## How it works
| File | Job |
|---|---|
| `lib/read-page.js` | Runs inside the lesson: finds the text, the captions and the place in the menu |
| `lib/place.js` | Course, group and lesson from the address and the page |
| `lib/transcript.js` | Reads every kind of transcript, and splits long ones |
| `worker.js`, `lib/work.js` | A hidden page that does the long work, so the panel can be closed |
| `background.js` | Opens the panel, and does for the hidden page what Chrome doesn't let it do |
| `lib/listen.js`, `lib/sound.js`, `lib/engines.js`, `lib/listen-worker.js` | Follows the video, cuts the sound in quiet moments, turns it into text |
| `lib/stream.js` | Reads the sound without playing the video, when the player allows it |
| `lib/notes.js`, `lib/prompts.js` | Detailed notes part by part, then one last question to tie them together |
| `lib/markdown.js`, `lib/folder.js` | The five files of a lesson, and sending them to your own program |
| `lib/book.js`, `book/` | Puts every lesson in your book, and the website that shows it |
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
