# Ghost Light

**A rehearsal partner that never gets tired.** Ghost Light reads the other characters' lines aloud, listens while you say yours, and moves on as soon as it hears your cue, with no tapping. It runs in the browser and installs on a phone like an app.

**[Try it live →](https://mikigrubic.github.io/ghost-light/)**  ·  open it in Safari on iPhone or in Chrome on a computer, then press **Start run** on the sample scene.

<p>
  <img src="docs/rehearsal.png" alt="Running a scene: the current line is highlighted while the app listens for the cue word" width="300">
  &nbsp;&nbsp;
  <img src="docs/summary.png" alt="Run summary with word accuracy and line calls" width="300">
</p>

*The name comes from the single lamp theaters leave burning on an empty stage.*

## Why

Line-running apps either make you tap after every line or lock their voice-cue features behind a subscription. I'm a musical theater performer and a computer science student, and I wanted something free that behaves like a real scene partner: it waits for you, prompts you when you call "line," and tells you which words you dropped.

## Features

- **Voice cues.** The reader waits for the last one to three words of your line, then continues.
- **Call "line."** Say it at any point to hear your next words, then keep going.
- **Word accuracy.** Each line gets a score, missed words are underlined, and the end of a run lists the lines to work on.
- **Memorization modes.** Show your lines in full, as first letters only (`W. Y c b?`), or hidden.
- **Learning mode.** The reader says your line first, and you repeat it.
- **Script import.** Paste text or upload `.txt` or `.pdf` files. It handles `NAME: line`, acting-edition `NAME. line`, and screenplay layouts, plus stage directions, act and scene breaks, and shared lines (`SANDRA & MAX: Nana!`).
- **Run any slice.** Run the whole script, one scene, or from any line you tap. Back and Next work mid-run.
- **Per-character voices** and adjustable reader speed.
- **Installable and offline.** It's a PWA with a service worker, keeps the screen awake during a run, and stores scripts locally on your device.

## How it works

**Half-duplex listening.** The microphone is on only during your lines. Each of your lines starts a fresh `SpeechRecognition` session, which is aborted as soon as the line is done. That keeps the recognizer from transcribing the reader's voice and avoids iOS's conflict between the mic and the speaker. iOS can refuse to start recognition without a tap, so the first session starts inside the Start click to get permission. If a later automatic start is refused, that line falls back to a one-tap "Tap to listen" button instead of failing.

**Fuzzy cue matching.** Speech recognition is noisy ("6" vs "six", "clocks" vs "clock", filler words), so heard words are normalized, then compared with a Levenshtein-based similarity. Short words must match exactly and longer words tolerate slips. A cue counts only when it appears in the last few words heard *and* enough of the line has been covered, so a cue word that comes up mid-line doesn't end the line early. If the recognizer garbles the cue, a silence timeout moves on once 85% of the line has been heard.

**Scoring.** Accuracy is the longest common subsequence between the expected and heard words, using the same fuzzy equality. Skipped or added words don't throw off the alignment, and the backtrack shows exactly which words were missed.

**Cancellation.** The run engine walks the script with `async/await`. Pause, Back, Next and jump-to-line cancel in-flight speech and listening by bumping a run token that every continuation checks, instead of tracking individual timers and promises.

## Project structure

```
index.html            markup
css/styles.css        styles (light and dark themes)
js/core.js            pure logic: script parser, normalization, fuzzy matching, scoring
js/app.js             UI, storage, speech output, speech recognition, run engine
sw.js                 service worker (network first, offline fallback)
tests/core.test.js    unit tests for the core logic
```

No framework, build step or dependencies.

## Run it locally

```bash
python3 -m http.server 8000   # then open http://localhost:8000
npm test                      # runs the unit tests with Node's built-in test runner
```

Browsers allow the microphone only on `https://` or `localhost`.

## Install on iPhone

1. Open the live link in **Safari** and press **Start run** once. Allow the microphone and speech recognition.
2. Tap **Share → Add to Home Screen**.

Some iOS versions block speech recognition in home-screen apps. If the app says so, use it from a Safari tab instead. For better reader voices, download an "Enhanced" voice under Settings → Accessibility → Spoken Content → Voices.

## Limitations

- Speech recognition comes from the browser. It needs Safari or Chrome, usually needs an internet connection, and struggles with invented names and old-fashioned language.
- A web page can't listen while the phone is locked. A native app would be the next step.
- Scripts are saved per browser. Nothing syncs between devices, and Safari may clear the data of sites you don't open for a week (the home-screen app is exempt).
- Scanned (image-only) PDFs have no text to import. Run them through OCR first.

## Credits

Designed and built by Miroslav (Miki) Grubić, with AI assistance (Claude) during development.

Licensed under the [MIT License](LICENSE).
