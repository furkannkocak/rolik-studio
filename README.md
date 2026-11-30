# Rolik Studio

A local-first studio that edits Reels and TikToks for you. You give it a raw talking-head video and a folder of B-roll pictures. It cuts the pauses, tracks your face, transcribes every word with a timestamp using Whisper, turns key words into events (a picture, a label, a flip clock, a Notes card, a zoom), gives every event a sound, shows the whole edit in a live 9:16 preview, and exports a finished 1080×1920 60fps MP4. Canvas draws the frames, FFmpeg encodes the video and music.

The studio itself needs no npm packages. It runs on Node's built-in modules.

## Setup on a new Mac

You need [Homebrew](https://brew.sh) and Node 18 or newer (`brew install node`).

```bash
brew install ffmpeg            # required: pause cutting, export
pip3 install faster-whisper    # local word-level transcription (recommended)
git clone <this repo> rolik-studio
cd rolik-studio
npm start                      # → http://localhost:8787
```

Face tracking uses Apple's Vision framework through `swiftc`, which comes with the Xcode Command Line Tools (`xcode-select --install`). Without it, the frame simply stays centred.

The earshot sound pack (`assets/sfx/earshot/`) is already in the repo. To render it again or change it, install [earshot](https://github.com/Leonxlnx/earshot) (needs Python 3.10+) and run the pack script:

```bash
brew install python@3.12
python3.12 -m venv .tools/earshot
.tools/earshot/bin/pip install "earshot @ git+https://github.com/Leonxlnx/earshot"
npm run sfx:earshot            # edit the list in scripts/earshot-pack.mjs first
```

The **rolik-demo** project opens first. It has sample word timestamps, 8 picture cards, music and an ending sticker, so you can try every control before you upload anything.

No Whisper installed? Copy `.env.example` to `.env` and set `OPENAI_API_KEY=…`. The studio then uses the OpenAI Whisper API with word timestamps.

## Making a reel

1. Click **+ Upload Video & B-Roll**. Pick a `.mp4` or `.mov` file, some pictures (or a whole folder) and optional music. You can also drop the files into `inbox/` (video and music) and `inbox/broll/` (pictures), then click **Import from inbox**.
2. The studio cuts the pauses out of your voice, tracks your face, and Whisper transcribes the cut video word by word. The matcher then turns well-spaced key phrases into events: a **picture** when one of your pictures fits the words (by filename) or was uploaded with this video, a **flip clock** for numbers, a **Notes** card for lists and writing, otherwise a **label**. It never fills a slot with an unrelated picture.
3. Edit the reel in the studio:
   * **Fonts:** the hook / chapter font, the hook colour, the hook text and its `[tag]`, and the subtitle font.
   * **Picture animation:** Bounce pop, Sticker, Flash, Slide up or Hard cut, plus subtitle position and size.
   * Click a word to jump to it. Click an underlined word, or right-click any word, to change the event type, add or remove an event, make the word bold, or start a chapter title there.
   * Click an event card to open the drawer: switch its type, edit its text, swap the picture, or move it between `bottom` and `above head`.
   * **Sound effects:** one sound per event type (from the earshot pack; the picture sound follows the animation), or one sound for all.
4. Click **Export MP4** and keep the studio page open: it draws every frame, then FFmpeg encodes. The file goes to `exports/`, and a download link appears.

Every change saves automatically to `projects/<id>/project-state.json`. The page reloads by itself when anything in `public/` changes.

## How it works

| Piece | File |
|---|---|
| HTTP server, uploads (streamed to disk), SSE live status, export jobs | `server.js`, `lib/multipart.js` |
| Pause cutting (FFmpeg `silencedetect`, then trim + concat) | `lib/pauses.js` |
| Face tracking (Apple Vision) and smoothing | `scripts/facetrack.swift`, `lib/face.js` |
| Whisper runner (faster-whisper → openai-whisper → OpenAI API) | `scripts/transcribe.py`, `lib/transcribe.js` |
| Key-word scoring, event spacing, event types, picture matching by filename tokens and synonyms | `lib/matcher.js` |
| Procedural `.wav` sound effects and two music beds; earshot sound pack | `lib/audiogen.js`, `scripts/earshot-pack.mjs` |
| Timeline rules shared by the preview and the export (caption pages, zoom beats, widget windows, animations, face crop, sound cues) | `public/js/shared.js` |
| Canvas renderer, used for both the preview and the export frames | `public/js/preview.js` |
| FFmpeg export: face-centred 9:16 reframe, zoom jump cuts, Canvas overlay frames, sounds, music ducked with `sidechaincompress` | `lib/render.js` |

* **Matching works better with descriptive filenames.** `coffee-cup.jpg` or `city at night.png` will land on the words that mention them. Pictures with generic camera names like `IMG_1234.jpg` are only used when you upload them together with the video.
* **Encoder.** On macOS the export uses `h264_videotoolbox` and falls back to `libx264` if that fails. Set `DISABLE_HWACCEL=1` to always use `libx264`.
* **Fonts.** Loaded from Google Fonts in the page (Helvetica Neue comes with macOS), so the export needs an internet connection the first time.
* **Settings.** `.env.example` lists optional settings: Whisper model and language, `CUT_PAUSES=0` to keep pauses, `PAUSE_MIN`, `DISABLE_HWACCEL`.
* **Usage history.** `usage-history.json` records which pictures appear in which reels.

## Folders

```
assets/broll    your B-roll pool (demo pictures included)
assets/sfx      generated sound effects (.wav) + earshot/ sound pack
assets/music    music beds (+ your uploads)
inbox/          drop a video here, pictures in inbox/broll/
projects/       one folder per reel (source video, project-state.json); not in git
exports/        finished MP4s; not in git
```
