# ClipForge AI

Local-first AI video clipper. Upload a long video (talk, podcast, tutorial), let it transcribe on your CPU with an open-source multilingual model, pick the strongest moments with transparent heuristics, edit captions/framing in a real editor, and export watermark-free clips with FFmpeg.

- **Stack**: React + Vite + Tailwind/DaisyUI + Redux Toolkit · Node/Express + MongoDB + BullMQ/Redis + Socket.IO · Python FastAPI + faster-whisper · FFmpeg/libass
- **Languages**: Hindi, Hinglish (code-switched), English. Speech is **never translated**; the original language is preserved in transcript and captions.
- **Hardware target**: CPU only. Default model `medium` (int8, ~1.5 GB download, ≈3 GB RAM while transcribing) because it is the smallest model that keeps the English words spoken inside Hindi sentences; set `WHISPER_MODEL=small` on an 8 GB machine (faster, but Hinglish quality drops sharply, see below). No paid API required.
- **No watermark, ever.** Exports carry no logo or overlay.
- **Animated captions**: every clip gets auto captions burned in, animated word by word and timed to the audio (karaoke, comic, pill, pop, reveal, or classic).
- **Smart framing**: every shot framed for vertical. The default `auto` layout detects the cuts in a clip, finds the people in every shot (OpenCV, CPU), picks fill / split / three / screenshare / fit per shot and follows a moving speaker. Fixed layouts are still available; any shot can be overridden by hand in the editor.
- **Timeline editor**: join clips in any order, insert extra video, trim/split/reorder, undo/redo, and nine transitions on every cut (fade, cross dissolve, smooth zoom, slide ×4, wipe, blur). Each clip on the timeline carries its own picture-in-picture overlays, music and sound effects (edited by selecting the clip; no separate tracks), so they move, trim and split with the clip and never affect another clip. Rendered preview and export use the same FFmpeg pipeline as the clips.
- **Hinglish captions**: Hindi speech is captioned as romanized Hinglish by default (*"To agar tum ko problem lagri hai"*), not Devanagari; switchable per project.

---

## Contents

1. [Architecture](#architecture)
2. [Prerequisites](#prerequisites)
3. [Setup (Linux/macOS)](#setup-linuxmacos)
4. [Setup (Windows)](#setup-windows)
5. [Running](#running)
6. [Environment variables](#environment-variables)
7. [Workflow and pages](#workflow-and-pages)
8. [Hindi / Hinglish / English](#hindi--hinglish--english)
9. [Animated captions](#animated-captions)
   - [Reel themes and caption designs](#reel-themes-and-caption-designs)
10. [Layouts and smart framing](#layouts-and-smart-framing)
11. [Timeline editor and transitions](#timeline-editor-and-transitions)
12. [Highlight selection](#highlight-selection)
13. [API reference](#api-reference)
14. [Background jobs and reliability](#background-jobs-and-reliability)
15. [Security notes](#security-notes)
16. [Tests and checks](#tests-and-checks)
17. [Limitations and performance](#limitations-and-performance)
18. [Troubleshooting](#troubleshooting)

---

## Architecture

```
clipforge-ai/
├── frontend/      React (Vite) SPA – proxies /api and /socket.io to the backend in dev
├── backend/       Express API + BullMQ workers (same process by default, or `npm run worker`)
│   ├── src/ai/highlight   heuristic highlight selection (+ optional LLM re-ranker)
│   ├── src/ai/transcription  HTTP client for the Python service
│   ├── src/lib/ffmpeg.js  probe / extract audio / silencedetect / render (argument arrays only)
│   ├── src/lib/captions.js ASS subtitle builder (libass) · romanize.js Devanagari→Latin
│   ├── src/queues/        processors: import, analyze, preview, export
│   └── media/             sources/ previews/ exports/ tmp/  (configurable MEDIA_DIR)
├── ai-service/    FastAPI + faster-whisper; background transcription jobs with progress + cancel
├── docker-compose.yml  MongoDB 7 + Redis 7 (infrastructure only)
├── .env.example
└── scripts/dev.sh | dev.ps1
```

Pipeline for one project:

```
upload/import ──▶ ffprobe ──▶ [analyze job: processing queue]
                              extract audio (16 kHz mono wav)
                              ▶ POST ai-service /transcribe   (polls progress, cancellable)
                              ▶ ffmpeg silencedetect
                              ▶ highlight selection ──▶ Clip documents
                              ▶ enqueue [preview job: render queue] → fast 480p mp4 per clip
clip editor ──▶ PATCH /clips/:id (persisted editor settings)
            ──▶ POST /clips/:id/export ──▶ [export job: render queue] → crop/scale/ASS captions/audio → file
```

Live updates: workers publish to a Redis channel; the API forwards to Socket.IO rooms (one per user). The UI falls back to polling when the socket is down.

---

## Prerequisites

| Component | Version | Notes |
|---|---|---|
| Node.js | ≥ 18.17 | 18 and 20 tested |
| Python | 3.9 – 3.12 | for `ai-service` |
| FFmpeg + FFprobe | ≥ 4.4 | must include `libx264`, `libass` (subtitles filter); `libvpx-vp9`+`libopus` for webm |
| MongoDB | ≥ 6 | native install or Docker |
| Redis | ≥ 6.2 recommended | BullMQ warns below 6.2 but works on 6.0; Docker Compose ships Redis 7 |
| Fonts | | a font with Devanagari glyphs for Hindi captions (e.g. *Lohit Devanagari*, *Noto Sans Devanagari*). libass falls back via fontconfig |

Verify FFmpeg:

```bash
ffmpeg -version
ffmpeg -hide_banner -filters | grep subtitles     # must list the "subtitles" filter
ffmpeg -hide_banner -encoders | grep -E "libx264|libvpx-vp9"
```

---

## Setup (Linux/macOS)

```bash
# 1. Infrastructure (skip if MongoDB/Redis already run locally)
docker compose up -d

# 2. Backend
cp .env.example backend/.env           # edit JWT_SECRET (>= 32 chars) at minimum
cd backend && npm install && cd ..

# 3. Frontend
cd frontend && npm install && cd ..

# 4. AI service (faster-whisper)
cd ai-service
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
#   If "ensurepip is not available": sudo apt install python3-venv
#   or without sudo:  python3 -m venv --without-pip .venv && curl -sSL https://bootstrap.pypa.io/get-pip.py | .venv/bin/python
#   or with uv:       uv venv .venv && uv pip install -r requirements.txt
cp .env.example .env
cd ..
```

Model download: the first transcription (or `POST /warmup`) downloads the model from Hugging Face into `ai-service/models/` (`WHISPER_DOWNLOAD_ROOT`). Sizes: tiny ≈ 75 MB · base ≈ 145 MB · small ≈ 480 MB · **medium ≈ 1.5 GB (default)** · large-v3 ≈ 3 GB. If the Hugging Face download stalls at 0 bytes (seen on a corporate network with the hub's `xet` CDN), fetch `model.bin` with `curl -L -C -` from `https://huggingface.co/Systran/faster-whisper-<size>/resolve/main/model.bin` into the matching `models/models--Systran--faster-whisper-<size>/blobs/<sha256>` file and symlink it as `snapshots/<rev>/model.bin`. Pre-download with:

```bash
cd ai-service && .venv/bin/uvicorn app.main:app --port 8001 &   # then
curl -X POST http://127.0.0.1:8001/warmup && curl http://127.0.0.1:8001/health
```

---

## Setup (Windows)

```powershell
# Install: Node.js LTS, Python 3.11, FFmpeg (https://www.gyan.dev/ffmpeg/builds/ – add bin\ to PATH), Docker Desktop (for Mongo/Redis) or native MongoDB + Memurai/Redis
docker compose up -d

copy .env.example backend\.env        # edit JWT_SECRET
cd backend; npm install; cd ..
cd frontend; npm install; cd ..

cd ai-service
py -3 -m venv .venv
.\.venv\Scripts\pip install -r requirements.txt
copy .env.example .env
cd ..
```

If `ffmpeg` is not on PATH set `FFMPEG_PATH=C:\ffmpeg\bin\ffmpeg.exe` and `FFPROBE_PATH=...\ffprobe.exe` in `backend\.env`. Install a Devanagari font (e.g. Nirmala UI ships with Windows; set `CAPTION_FONT=Nirmala UI`).

---

## Running

Three processes (plus Mongo/Redis). Either use the launcher:

```bash
./scripts/dev.sh                      # Linux/macOS
powershell -File scripts\dev.ps1      # Windows (opens 3 windows)
```

or three terminals:

```bash
cd ai-service && .venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8001
cd backend    && npm run dev          # API on :4000 with the worker embedded (WORKER_EMBEDDED=true)
cd frontend   && npm run dev          # http://localhost:5173
```

Production-like: `WORKER_EMBEDDED=false`, run `npm start` (API) and `npm run worker` (jobs) separately; `npm run build` in `frontend/` and serve `dist/` behind the same origin as the API (or set `CORS_ORIGIN`).

Health: `GET http://127.0.0.1:4000/api/v1/meta/health` reports Mongo, Redis, FFmpeg capabilities and the AI service/model state. The Settings page shows the same.

---

## Environment variables

See [`.env.example`](.env.example) for the full annotated list. Key ones:

| Variable | Default | Purpose |
|---|---|---|
| `JWT_SECRET` | – (required, ≥32 chars) | signs the HTTP-only auth cookie |
| `MONGODB_URI` | `mongodb://127.0.0.1:27017/clipforge` | |
| `REDIS_URL` | `redis://127.0.0.1:6379` | BullMQ queues + event bus |
| `MEDIA_DIR` | `./media` | where sources/previews/exports live (never in MongoDB) |
| `MAX_UPLOAD_MB` / `MAX_SOURCE_DURATION_SEC` | 2048 / 7200 | upload limits |
| `FFMPEG_THREADS` | 2 | threads per render; keep low on small machines |
| `AI_SERVICE_URL` | `http://127.0.0.1:8001` | |
| `TRANSCRIBE_ENGINE` | `local` | `local` (faster-whisper on CPU) or `groq` (Groq cloud API: a 14 min video in about 10–30 s instead of ~20 min; the audio is sent to Groq, and needs `GROQ_API_KEY`) |
| `GROQ_MODEL` | `whisper-large-v3-turbo` | `whisper-large-v3` is also accepted, but on Hinglish it returned English translations or garbled text in 3 of 4 identical requests; turbo gave the same text every time |
| `GROQ_CHUNK_SEC` / `GROQ_FALLBACK_LOCAL` | 600 / true | audio per upload (Groq's limit is 25 MB); use the local model when Groq fails |
| `GROQ_MIN_LOGPROB` | -0.8 | Hinglish/Hindi/auto on Groq: transcribed as Hindi first (an English pass translates Hindi speech); stretches Groq scores below this, returns empty, or returns with almost no words (usually English speech garbled into Devanagari) are redone in English |
| `PROCESSING_CONCURRENCY` / `RENDER_CONCURRENCY` | 1 / 1 | keep at 1 on 8 GB CPU-only boxes |
| `WORKER_EMBEDDED` | true | run workers inside the API process |
| `HIGHLIGHT_LLM_PROVIDER` | `none` | `openai-compatible` enables re-ranking via any `/v1/chat/completions` endpoint (e.g. local Ollama) |
| `CAPTION_FONT` | `DejaVu Sans` | font name passed to libass |
| `FONTS_DIR` | `shared/fonts` | folder of the fonts shipped for themes and caption designs |
| `CHROME_PATH` | *(google-chrome / chromium on PATH)* | browser that draws titles containing emoji, so the emoji export in colour; without one they export in a single colour |
| `WHISPER_PRELOAD` (ai-service) | `true` | load the model in the background when the AI service starts; `false` = load on first transcription / `POST /warmup` |
| `WHISPER_MODEL` (ai-service) | `medium` | tiny/base/small/medium/large-v3; `medium` keeps English words inside Hindi speech, `small` drops or garbles them |
| `WHISPER_COMPUTE_TYPE` | `int8` | int8 is the memory-friendly CPU choice |
| `WHISPER_CPU_THREADS` | 8 | lower to 4 on a 4-core machine |
| `WHISPER_WORD_TIMESTAMPS` | true | word-level timing used by the animated captions (small slowdown) |
| `WHISPER_MULTILINGUAL` | false | auto mode only: re-detect the language on every 30 s window. Opt-in: several times slower on CPU and with `small` it leaked English translations |
| `WHISPER_INITIAL_PROMPT` | `none` | `mixed` primes whisper with a Devanagari + English prompt; measured the same English retention as `none` with `medium` but 4× slower |
| `WHISPER_TEMPERATURES` | `0,0.2,0.4` | fallback temperatures per window; whisper's default `0,…,1.0` re-decodes noisy windows up to six times |
| `WHISPER_CONDITION_ON_PREVIOUS_TEXT` | `false` | feed the previous window as context; on Hinglish it produced translation echoes and repetition loops |

---

## Workflow and pages

1. **Landing** `/` – value proposition, CTA.
2. **Register / Login** – bcrypt-hashed passwords, JWT in an HTTP-only `SameSite=Lax` cookie.
3. **Dashboard** `/app` – project cards (thumbnail, status, clip count), search/filter, recent jobs with live progress.
4. **New project** `/app/new` – drag-and-drop upload (ext + MIME + file-signature + ffprobe validation) or direct video URL import; language mode, clip count, target length, aspect ratio, **layout** (auto smart framing, or fixed fill / split / three / screenshare / fit), captions.
5. **Project details** `/app/projects/:id` – source metadata, analysis settings, **Analyse** / **Regenerate clips** (reuses transcript), cancel, stage-based progress panel with logs and errors, transcript viewer/editor with Original/Romanized display, clip gallery with real preview renders, manual clip creation, export all.
6. **Clip editor** `/app/clips/:id` – canvas preview that draws the chosen layout from the source with the same crop maths FFmpeg uses, live word-by-word caption animation, layout picker (Auto + fixed layouts) + *Detect people again*, a **shot strip** under the scrubber showing what smart framing chose per shot, a per-shot panel to override one shot's layout/positions (or hand it back to auto), per-person position/zoom sliders for fixed layouts, trim, aspect ratio 9:16 / 16:9 / 1:1 / 4:5 / source, caption text + timing editing, caption style (animation, size, position, text/highlight colour, words per line, uppercase, background, outline, bold), audio on/off + volume, resolution/format, save (persists), re-render preview, export, per-clip export list with progress/retry/download.
6b. **Clip extras** – the clip editor has an *Overlays, music & sound effects* card (same per-clip editor as the timeline): upload a file, add it as an overlay, music or sound effect at the playhead, trim / position / fade it. They live on the clip's own timeline (one composition per clip, created when the editor opens, `Composition.clip`), are saved with the clip, and the clip's **Export** (and the project's batch export) renders that timeline when any exist, so the export carries them with the clip's current framing, captions and audio settings.
7. **Timeline** `/app/projects/:id/timeline/:compositionId` – a video track with the clip-based editor: media panel with the project's clips and uploaded files, live scrub preview, drag to reorder, edge trim, split at playhead, transition picker on every cut with duration and *apply to all*, inspector for the selected clip (volume/mute/layout plus its **Overlays / Music / Effects** tabs: add a file at the playhead, start-in-clip, trim, volume, fades, position box, opacity, split, remove), output settings, undo/redo (Ctrl+Z / Ctrl+Shift+Z), save, 480p rendered preview, export. Dropping an audio file onto a clip adds it as that clip's music; the media panel's overlay / music / sound-effect buttons add to the selected clip. Created from the project page (*Timelines* section).
8. **Exports** `/app/exports` – history with status, progress, retry, cancel, delete, download (real file); timeline exports link back to their timeline.
9. **Settings** `/app/settings` – profile, password, project defaults, theme (dark/light), system status.
10. Empty, loading, error states on every page; 404 page.

---

## Hindi / Hinglish / English

| Mode | What the AI service does |
|---|---|
| `auto` | language detection on the first three spoken windows (`detect_language`), then transcription in that language; Hindi, Marathi, Urdu, Punjabi, Nepali take the `hi` path below |
| `hi` | `language="hi"`, no prompt. With `medium` the Hindi comes back as Devanagari or Latin-script Hinglish (speaker dependent) and the English words inside the sentences are kept as English (*"To agar tumko problem lag rahi hai ki main addicted hoon phone se"*, *"Aapka one of the most famous videos is Focus"*) |
| `hinglish` | same as `hi`; kept as a mode for the UI and existing projects. The romanized output is produced by the backend, not by prompting |
| `en` | `language="en"` |

**Why `medium` is the default.** Measured on a 60 s cut of a real two-person Hinglish interview (CPU int8):

| Model / options | Time | English words kept | Notes |
|---|---|---|---|
| `small`, `hi` | 111 s | 0 | Hindi itself garbled (*अपका बनो दो मोदे फैमश विडियो*) and every English word dropped or rewritten in Devanagari |
| `small`, `hi` + mixed-script prompt | 118 s | 0 | worse: 8 segments, mostly noise |
| `small`, `hi` + prompt + `hotwords` | 53 s | 44 | **translated** half of the Hindi into English: unacceptable |
| `small`, auto + `multilingual` | 132 s | 13 | one window came back as an English translation |
| `medium`, `hi` | 70 s | 144 | clean Hinglish, all English words kept, correct segment boundaries |
| `medium`, `hi` + mixed-script prompt | 299 s | 48 + Devanagari | same words, Devanagari for the Hindi, 4× slower (temperature fallbacks) |
| `medium`, auto + `multilingual` | > 9 min, stopped | – | unusable on CPU |

A second round on a 75 s passage where the full run had **echoed English translations** after Hindi segments (*"वो सब हम कर सकते हैं। we can do all those."*, a known whisper hallucination):

| Options (`medium`, `hi`) | Time | Result |
|---|---|---|
| default: previous text as context, 6 fallback temperatures | 362 s* | no echo on this slice but slow: noisy windows are decoded up to six times |
| previous text as context, temperature 0 only | 255 s* | repetition loop *तो वेडिक्षन छुटा* × 8 for the last 35 s |
| **no previous-text context, temperature 0** | 119 s | clean; one duplicated sentence (dropped by the repeat filter below) |

\* measured while two stale experiment processes were still running, so treat these as upper bounds.

So the service runs `medium` with plain `language="hi"`, no prompt, `multilingual` off, **`condition_on_previous_text=false`**, temperatures `0,0.2,0.4` (a bounded fallback) and two hallucination filters: a **repeat filter** that drops a segment of four or more words identical to the one before it, and a **loop filter** that collapses a stuck token (*हम अब अब अब अब …*) to one word and drops the segment when nothing else is left (short repeats such as *नहीं नहीं* are real speech and kept). Beam 5, VAD and word timestamps are unchanged. Videos that mix Hindi and English passages still work in this setup: whisper with the Hindi token transcribes an English sentence as English (see the *"Focus is something which is very personal"* and *"It's a great thing for achievers"* segments above), and the romanizer only touches Devanagari, so English segments pass through untouched.

- `task` is always `transcribe` – never `translate`. Mixed sentences such as *"Maine aapko bataya tha ki this feature kaise kaam karta hai"* are kept as spoken.
- **Caption script** (`transcriptDisplay`, per project / user default): `auto` (default) shows **romanized Hinglish** whenever the project is in `hi`/`hinglish` mode or whisper detected Hindi, so a Devanagari segment such as *तो अगर तुम को प्रोब्लम लगरी है* is captioned as *To agar tum ko problem lagri hai*; `original` keeps Devanagari; `romanized` forces romanization. It applies everywhere the text is shown or burned: transcript panel, clip captions, editor preview, SRT and exports (also per word, so animations stay aligned).
- Romanization (`backend/src/lib/romanize.js`) is rule-based and deterministic: syllable analysis with schwa deletion (*aapko, lagti, kamre*), everyday short vowels (*bataya, chahta, kaam, baat*), anusvara handling (*maine, mein, hain*), a dictionary of ~150 high-frequency words with conventional spellings (*yeh, kyunki, nahi, zyada*), and a loanword map of ~500 spellings that writes English words spelled in Devanagari in English (*प्रोब्लम → problem, कॉम्पिटीशन → competition, इम्पोर्टेंट → important, डिसीजन → decision, वीडियो → video*; exact phonetic-key matches only, so Hindi words such as *दे, बस, कर* are never turned into English ones). It is a transliteration, not a translation, and it is approximate by nature.
- Transcript text can be edited before captions are rendered (`PUT /projects/:id/transcript`, then *Regenerate clips*; or edit captions per clip in the editor).
- Original audio is kept in every render unless the user disables it or changes the volume.
- Devanagari captions need a Devanagari-capable font at render time (`CAPTION_FONT` or fontconfig fallback).

---

## Animated captions

Every clip gets auto captions from the transcript. With word timestamps enabled (default), the captions animate **word by word, timed to the audio**. Styles (`editor.captionStyle.animation`):

| Style | Look |
|---|---|
| `karaoke` (default) | the highlight colour sweeps across each word as it is spoken (`\kf`) |
| `comic` | bold uppercase words, the spoken word jumps out in the highlight colour with a thicker outline |
| `pill` | the spoken word sits on a rounded highlight-colour shape with dark text |
| `pop` | words appear one by one with a scale bounce; the spoken word is highlighted |
| `reveal` | words fade in one by one |
| `none` | classic one-line-per-sentence subtitles |

Other style options: `fontSize`, `position`, `fontColor`, `highlightColor`, `maxWordsPerLine` (1–8, default 4), `uppercase`, `background`, `outline`, `bold`. Captions are split into short word groups so each line stays readable at 9:16.

How it works: `backend/src/lib/captions.js` writes a standard ASS subtitle file with override tags (`\kf`, `\t`, `\alpha`, `\fscx/\fscy`, `\3c/\xbord`) and FFmpeg burns it with libass; nothing else is needed. Word timings come from faster-whisper (`words` on each segment, stored on the transcript and copied to each clip's captions). If you edit a caption's text, its words are re-timed proportionally across the caption window, so the animation still runs. Previews (480p) render the same captions as exports. The editor shows a live approximation of each style over the canvas preview.

---

## Reel themes and caption designs

A **reel theme** changes the whole look of a clip in one click: colour grade, picture effects, the scene, the caption design, the transition for joins and the lettering of titles. Twenty themes ship in four groups (Cinematic, Social media creator, Documentary & storytelling, Creative). The editor's **Theme** tab shows each one as a small live preview on a frame of your own clip. Applying a theme never changes caption text or timing, and every value can be changed afterwards.

**Where the code is**

| Part | File |
|---|---|
| Theme library (pure data, one entry per theme) | `shared/themes/index.js` |
| Effects: defaults, the colour-grade maths, CSS preview | `shared/themes/effects.js` |
| Effects as FFmpeg filters | `backend/src/lib/themeFilters.js` |
| Caption styles, defaults, safe zones | `shared/captions/style.js` |
| Caption layout engine (the "plan") | `shared/captions/plan.js` |
| Plan to libass (export) | `shared/captions/ass.js` |
| Plan at a moment in time (preview) | `shared/captions/state.js` |
| Twelve caption presets | `shared/captions/presets.js` |
| Fonts and their measurements | `shared/fonts/`, `shared/fonts.js`, `shared/fontMetrics.js` |
| Preview components | `frontend/src/components/CaptionOverlay.jsx`, `frontend/src/components/theme/` |
| Saved themes API | `backend/src/routes/themes.js` (`/api/v1/themes`) |

`shared/` is imported by both the backend and the frontend, so a layout or a colour is decided in one place.

**Adding a theme** is adding one object to `THEMES` in `shared/themes/index.js`. No renderer code changes.

**Caption designs** (`captionStyle.animation`): the six original looks plus `highlight`, `emphasis`, `typewriter`, `kinetic`, `magazine`, `story` and `lowerthird`. New optional style fields: `accentFont`, `italic`, `align`, `letterSpacing`, `lineSpacing`, `shadow`, `outlineWidth`, `outlineColor`, `backgroundColor`, `backgroundOpacity`, `borderRadius`, `positionY`, `safeZones`, `avoidFaces`, `speed`, `enter`, `exit`, `gradient`, `gradientColor`, `depth`. A style that uses none of them and one of the six original looks is rendered by the old code, so existing clips export exactly as before.

**Effects** (`editor.theme.effects`): colour grade (15 grades with a strength), film grain, vignette, glow, light leak, film flicker, colour fringe, cinema bars, camera shake, slow zoom, motion blur, duotone, and an opening / ending (fade, flash, zoom). **Scene** (`editor.theme.scene`): the full-frame picture, or the picture as a rounded card on a coloured page with caption lines that can go behind the card.

**Preview and export.** Caption layout comes from one plan, so line breaks, sizes and positions are the same in both. The colour grade is one matrix and three curves (`gradeModel`) that the export writes as FFmpeg filters and the preview as an SVG filter. Grain, light leak and glow are drawn with CSS in the preview and are a close match, not pixel-identical. Motion blur is only in the export.

**Not included:** text behind the speaker's body (needs person segmentation), speed ramping (it would move audio and caption timing), and bundled sound effects (upload your own under Sound effects). Face avoidance uses the framing layout's face bands, not per-frame detection.

**Fonts.** `shared/fonts` holds 30 open-licence font files (SIL OFL / Apache 2.0, see `shared/fonts/README.md`). After adding a font run `node shared/scripts/font-metrics.mjs`. libass matches a family by its name and bold / italic flag, so only Regular, Bold and Italic cuts are used.

---

## Layouts and smart framing

Pick a layout when you add a video (and change it per clip, or per shot, in the editor):

| Layout | Framing |
|---|---|
| `auto` (default) | **smart framing**: cuts are detected, people are found in every shot, and each shot gets the best layout below; a single speaker is followed as they move |
| `fill` | one speaker: a single crop that follows the detected face (falls back to the centre / manual pan) |
| `split` | two people (e.g. a podcast): one band each, stacked vertically for 9:16 / 4:5, side by side for 16:9 / 1:1 |
| `three` | three-way call: three bands |
| `screenshare` | webcam band on top (30 %), the full screen recording fitted below (70 %, letterboxed) |
| `fit` | the whole frame, fitted, over a blurred and zoomed copy of itself (slides, screen recordings, text cards: nothing is cropped) |

**How smart framing works** (`backend/src/services/framingService.js` → `lib/smartFraming.js`, AI service `app/framing.py`):

1. **Shots.** FFmpeg scene detection on a 320 px proxy (`select='gt(scene,0.25)'`) gives the cut times of the clip; cuts closer than 0.5 s are merged and shots shorter than 0.8 s join their neighbour. A 48 s multi-camera podcast clip gives ≈ 10 shots in ≈ 1.3 s of CPU.
2. **People per shot.** `POST /analyze-framing` samples a frame every 0.5 s, runs the Haar cascades (frontal + profile), links hits across frames into per-person **tracks** (`{t, cx, cy}`), and scores every frame for "screen content" (Canny edge density; talking heads score 0.3–0.4, slides and text cards 0.5–0.7). Persons seen in fewer than 40 % of a shot's frames are dropped.
3. **Layout per shot** (`chooseLayout`): ≥ 3 people → `three`; 2 people far apart → `split`, close together → one `fill` crop around both; 1 person → `fill` following the track; people + screen content → `screenshare`; screen content (score ≥ 0.5; slides and screen recordings measure 0.52–0.70, talking heads 0.28–0.39) without people → `fit`; nobody → `fill` centre. A fixed layout preference is kept where the shot supports it and degraded otherwise (e.g. `split` on a close-up becomes `fill`).
4. **Tracks → keyframes.** Tracks are smoothed (1.5 s moving average, 4 % dead zone) and reduced to ≤ 40 keyframes; the crop position becomes a piecewise-linear `t` expression in the FFmpeg `crop` filter, so the crop follows a walking speaker without jitter.
5. **Render.** The clip range is split per shot: `[0:v]split → trim/setpts → crop/scale/stack per shot → setsar=1 → concat`, then captions as before. The same maths runs in the browser (`frontend/src/utils/layout.js`) so the editor canvas shows the exact framing at every time, shot by shot.

The clip stores `framing.segments[] {start, end, layout, regions, tracks, manual, note}`. In the editor, every shot can be changed by hand (layout or positions): that shot is marked manual and is never overwritten by a later detection, and *Let auto frame this shot again* hands it back. Fixed layouts without smart framing (the old one-region-per-clip path) still work and are used as a fallback when the AI service is down.

---

## Timeline editor and transitions

A **composition** (timeline) belongs to a project and is edited at `/app/projects/:id/timeline/:compositionId` (the API can also attach one to a single clip with `clipId`; that one follows the clip's range and settings, but the UI uses project-level timelines). It has:

- a **video track**: items of kind `clip` (a project clip, using its captions and its smart framing unless a fixed layout is set on the item), `asset` (an uploaded video) or `source` (a range of the project's source), each with `in/out`, volume, mute and an optional layout override;
- on every video item, its own **overlays** (picture-in-picture videos with a position box in fractions of the frame, default the full frame, opacity, optional audio and `hideCaptions`, which drops the burned-in captions while the overlay is on screen), **music** and **sfx** (items from uploaded `mp3/wav/aac/m4a/ogg/flac` or the audio of a video, with volume, fade in/out and mute). All three carry `at` (seconds from the clip's start) and `in/out` inside their own file; they are clamped to the clip's length at render time and are divided between the halves when the clip is split. Timelines saved before this change (separate `overlays[]` / `audio[]` tracks) are migrated onto the clip playing at each item's start the first time they are loaded (`migrateLegacyTracks`);
- **transitions** between neighbouring video items: `fade` (through black), `dissolve`, `zoom` (dissolve + smooth zoom), `slideleft/right/up/down`, `wipe`, `blur`; duration 0.2–3 s, clamped to half of the shorter neighbour; the two items overlap by that length, audio cross-fades (`acrossfade`), so there is never a gap, black frame or audio drop;
- global fade in / fade out, aspect ratio, resolution, format and captions on/off.

Rendering (`backend/src/lib/timeline.js buildCompositionArgs`) is a single FFmpeg command: every item is an input seeked with `-ss/-t`, framed with the same per-shot filter chain as clip exports, normalised to `fps=30, yuv420p, setsar=1`, joined with `xfade`/`acrossfade` (or `concat` when there is no transition), overlays applied with `overlay=…:enable='between(t,…)'`, per-clip overlays / music / sfx placed at `clip start + at` (`placeAttachments`) and mixed with `amix` after `adelay`/`afade`/`volume`, captions of clip items shifted to their timeline position and burned in once. The 480p **rendered preview** and the final export use this same path. The browser timeline mirrors the position maths (`frontend/src/utils/timeline.js`) and shows the active item's framing live while scrubbing.

Uploaded files are **assets** (`POST /assets`, multipart `file` + `projectId`; probed with ffprobe; stored under `media/assets/<project>/`) and can be deleted when no timeline uses them.

---

## Highlight selection

`backend/src/ai/highlight/heuristic.js` (strategy `heuristic`, the default, no network):

1. Normalise/sort transcript segments; compute per-segment features – word count, speech rate, cue words (English + Hinglish + Devanagari lists), question marks/words, numbers, exclamation, sentence completeness, gaps before/after.
2. Build candidate windows that start on a clean boundary (sentence end, pause ≥0.7 s, or after a detected silence) and end on a sentence boundary within `[minDuration, maxDuration]`.
3. Score = content density + fit to target duration + hook bonus (cue/question in the first 2 segments) + question→answer bonus + boundary quality + speech density (penalised by `silencedetect` intervals) + length.
4. Rank, suppress overlaps (>20 % of the shorter clip), return top *N* with start/end, title, reason, excerpt, score and caption segments.

Optional strategy `heuristic+llm` (enabled when `HIGHLIGHT_LLM_PROVIDER=openai-compatible`) sends the top candidates to a chat-completions endpoint for re-ranking and titling; any failure falls back to the heuristic order. Works with a local Ollama (`LLM_BASE_URL=http://127.0.0.1:11434/v1`, `LLM_MODEL=llama3.2`).

The UI labels the method (`heuristic` / `heuristic+llm`) and the candidate count on the project page. This is not human-level understanding of the content.

---

## API reference

Prefix `/api/v1`. All non-auth routes require the auth cookie. Errors are `{ "error": { "code", "message", "details?" } }`.

| Method | Path | Notes |
|---|---|---|
| POST | `/auth/register` · `/auth/login` · `/auth/logout` | |
| GET / PATCH | `/auth/me` | profile, preferences, password change |
| POST / GET | `/projects` | create, list (`page`, `limit`, `status`, `q`) |
| GET / PATCH / DELETE | `/projects/:id` | |
| POST | `/videos/upload` | multipart `video` + `projectId` |
| POST | `/videos/import-url` | `{ projectId, url }` – direct media URLs only, SSRF-guarded, runs as a job |
| GET | `/videos/:projectId/status` | source + latest import job |
| POST | `/projects/:id/analyze` | start full pipeline (`{ settings? }`) → 202 + job |
| POST | `/projects/:id/regenerate-clips` | re-select clips using the stored transcript |
| POST | `/projects/:id/cancel` | cancel the active job |
| GET | `/projects/:id/progress` | active job + recent jobs |
| GET / PUT | `/projects/:id/transcript` | `?display=original|romanized|auto`; PUT replaces segments |
| GET | `/projects/:id/source` · `/thumbnail` | range-capable media |
| GET / POST | `/projects/:id/clips` | list; POST creates a manual clip `{ start, end, title? }` |
| POST | `/projects/:id/export` | batch export (`{ clipIds?, editor? }`) |
| GET | `/projects/:id/exports` | |
| GET / PATCH / DELETE | `/clips/:id` | PATCH: `title`, `start`, `end`, `captions[]`, `editor{}`, `framing{ layout, regions?, segments? }` (per-shot overrides), `rerenderPreview` |
| GET | `/clips/:id/preview` · `/clips/:id/captions.srt` | |
| POST | `/clips/:id/export` | `{ start?, end?, editor?, captions?, transcriptDisplay? }` → 202 |
| POST | `/clips/:id/detect-faces` | re-run smart framing (or region detection for a fixed layout) → updated clip |
| GET / POST | `/compositions` | `?projectId` lists project-level timelines; POST `{ projectId, title?, clipIds? }` creates one, `{ projectId, clipId }` returns or creates the clip's own timeline (201 / 200) |
| GET / PATCH / DELETE | `/compositions/:id` | GET returns the composition + project summary, clips, assets, transition catalogue; PATCH takes any subset of `title, aspectRatio, resolution, format, captionsEnabled, captionStyle, video[] (each with overlays[], music[], sfx[]), transitions[], fadeIn, fadeOut` |
| POST / GET | `/compositions/:id/preview` | POST renders a 480p preview (202, cached when the version matches); GET streams it |
| POST / GET | `/compositions/:id/export` · `/compositions/:id/exports` | full export → 202 |
| GET / POST | `/assets` | `?projectId`; POST multipart `file` + `projectId` (audio or video) |
| GET / DELETE | `/assets/:id/stream` · `/assets/:id` | |
| GET | `/exports` · `/exports/:id/status` · `/exports/:id/download` | |
| POST | `/exports/:id/retry` · `/exports/:id/cancel` · DELETE `/exports/:id` | |
| GET | `/jobs` · `/jobs/:id` · POST `/jobs/:id/cancel` | |
| GET | `/meta/health` · `/meta/capabilities` | no auth |

AI service (`:8001`): `GET /health`, `POST /warmup`, `POST /transcribe {audio_path, language_mode, duration}` → `202 {job_id}`, `GET /transcribe/{job_id}` (progress/result), `POST /transcribe/{job_id}/cancel`, `POST /detect-faces`, `POST /analyze-framing {video_path, start, end, shots[], step?, max_regions?}` → per-shot persons/tracks/screen scores. Socket.IO events: `job:update`, `export:update`, `project:update`, `project:deleted`, `clip:update`, `clips:changed`, `composition:update`.

---

## Background jobs and reliability

- Two BullMQ queues: `cf-processing` (import, analyze, regenerate) and `cf-render` (preview, export); concurrency from env (default 1/1).
- Every job has a `ProcessingJob` document: type, status (`queued → running → completed|failed|cancelled`, `running → queued` only for a retry), stage + label, progress, attempts, heartbeat, logs (last 200), user-safe error and developer details. Illegal transitions are ignored and logged.
- BullMQ job id = ProcessingJob id → duplicate enqueues are impossible; the API also returns 409 if a project already has an active job.
- Retries only for errors flagged non-permanent (AI service down, download timeout), max 2 attempts; permanent errors (no speech, bad file, ffmpeg failure) fail immediately with a clear message.
- On worker start, jobs left `queued/running` without a live queue entry are marked `failed: INTERRUPTED` and the project is reset so nothing hangs forever.
- Cancellation: `POST /projects/:id/cancel` (or per job/export). Workers check a cancel token between stages, kill the FFmpeg child process, and ask the AI service to stop (it checks between segments).
- Temp files (extracted wav, ASS files, failed downloads/uploads) are deleted on success or failure; deleting a project removes its media folders.

---

## Security notes

- Passwords hashed with bcrypt (cost 10); JWT in an HTTP-only, SameSite=Lax cookie, `Secure` in production; CORS limited to `CORS_ORIGIN`; helmet headers; rate limits on auth, upload/import and processing routes plus a global limiter.
- Ownership is enforced on every project/clip/job/export query (`owner` filter → 404 for other users).
- Uploads: extension allow-list, MIME check, file-signature sniff, ffprobe (must contain video + audio), duration/size limits, random server-side filenames, storage keys validated against path traversal.
- FFmpeg is always spawned with argument arrays (no shell); filter paths are escaped.
- URL import: http(s) only, no credentials in URL, hostname block-list, private/reserved IP ranges blocked after DNS resolution, each redirect re-validated, content-type must be video, byte cap, platform hosts (YouTube, Instagram, TikTok, …) refused with guidance to upload instead. Known gap: DNS rebinding between validation and connect is not pinned (documented limitation).
- Secrets only via environment; `.env` files are git-ignored.

---

## Tests and checks

```bash
cd backend  && npm run lint && npm test        # node --test; needs local MongoDB (uses db clipforge_test) and Redis
cd frontend && npm run lint && npm run build
cd ai-service && .venv/bin/python -m pytest -q # does not need the model
```

Backend tests cover: auth + authorization, project CRUD + ownership isolation, upload validation (bad extension, fake signature, no audio, real probe), SSRF guard, URL import blocking, transcript/caption time maths, highlight selection (empty, short, English, Hindi, dead-air, silence-aware, count), clip range validation, FFmpeg argument construction (crop/scale/subtitles/audio/webm, filter_complex layouts, no overlays), ASS/SRT generation for every caption animation, word timing helpers, layout maths (fill/split/three/screenshare/fit), smart framing (shot building, layout choice, weak-person filter, track smoothing/keyframes, segment planning, manual-segment preservation, per-shot render args, export snapshot), timeline (transition mapping/clamping, positions, caption shifting, xfade/acrossfade/concat graphs, zoom expressions, silence for muted items, music/overlay/fade/subtitle graph, validation), romanization (Hinglish spellings, loanwords, per-word), display resolution, job transitions, storage traversal, clip PATCH persistence, export snapshot + duplicate guard + ownership, analyze enqueue + double-submit + cancel, health/capabilities, error shape. AI-service tests cover language modes, the job lifecycle, face clustering, `/detect-faces` validation, shot grouping, screen scoring and `/analyze-framing` validation.

See **Verified results** at the end for what was actually run.

---

## Limitations and performance

- **CPU/RAM**: `medium` int8 (default) needs ≈2.5–3 GB RAM while transcribing and ran at ≈1.2× real time with 8 threads and word timestamps on the build machine (60 s of audio in 70 s; first load 1–5 min depending on free RAM). `small` needs ≈1–1.5 GB and is faster, but drops the English words inside Hindi sentences and garbles noisy Hindi. `tiny`/`base` are fast but weak on Hindi/Hinglish.
- Rendering: `libx264 veryfast` at 720p runs faster than real time on most CPUs; 1080p and webm (VP9) are slower. One render at a time by default.
- Hinglish: whisper has no "Hinglish" mode; Roman output relies on the prompt heuristic. Romanization is rule-based and approximate. Speaker diarization is not implemented.
- Highlight selection is transcript-driven; it does not analyse visuals or audience reactions.
- Word timings come from whisper's alignment and are good, not perfect; a caption whose text you edit is re-timed proportionally. Hand-added captions animate with estimated timing.
- The `pill` style is a thick rounded outline (libass in FFmpeg 4.4 draws per-line, not per-word, boxes). The editor preview approximates the ASS styles with CSS; the export is the reference.
- People detection uses Haar cascades: faces turned away, very small, or heavily lit may be missed, printed faces (posters, book covers behind the speaker) can be picked up as a person, and the crop does not track movement within a clip (one framing per clip). Default positions + the editor sliders (and *Detect people again*) cover those cases. No speaker diarization, so `split`/`three` do not switch to whoever is talking.
- Word timestamps roughly double transcription time: on the build machine `small` int8 with 4 threads took 312 s for 180 s of Hindi conversation (≈1.7× real time). Set `WHISPER_WORD_TIMESTAMPS=false` to go back to ≈0.5× real time with classic (segment-level) captions, or raise `WHISPER_CPU_THREADS`.
- Hindi recognition quality with `small` is poor on multi-speaker audio (garbled words become garbled Hinglish, English words vanish); `medium` is the practical minimum for Hinglish. Per-window language switching (`WHISPER_MULTILINGUAL`) is opt-in because on CPU it was several times slower and, with `small`, produced translated English for Hindi speech. Whether a Hindi/Hinglish speaker's text comes back in Devanagari or Latin script is decided by whisper per video; the caption script setting normalises it to romanized Hinglish either way.
- URL import handles direct file links only. Platform pages, DRM, paywalled or private content are not supported – upload the file instead.
- Single-node local storage; an object-storage adapter would implement the same `storage` interface.
- Redis 6.0 works but BullMQ recommends ≥ 6.2 (use the Docker Compose Redis 7 if you see issues).

Next steps: per-clip motion tracking of the speaker, active-speaker switching for split/three (diarization), audio-energy features in scoring, S3 adapter, per-user quotas.

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| `Invalid environment configuration: JWT_SECRET` | set a ≥32-char secret in `backend/.env` |
| `AI service unreachable at http://127.0.0.1:8001` | start `uvicorn app.main:app --port 8001` in `ai-service/`; check `AI_SERVICE_URL` |
| Transcription job fails with `MODEL_LOAD_FAILED` | no internet for the first download, or disk full; set `WHISPER_MODEL=base` to test, see `ai-service/models/` |
| `ffmpeg not found` | install FFmpeg or set `FFMPEG_PATH`/`FFPROBE_PATH` |
| Captions missing from export | `ffmpeg -filters` must list `subtitles` (libass build); check `/api/v1/meta/capabilities` → `captionsSupported` |
| Devanagari captions render as boxes | install a Devanagari font and set `CAPTION_FONT` |
| Jobs stay `queued` | Redis not reachable or no worker running (`WORKER_EMBEDDED=true` or `npm run worker`) |
| `INTERRUPTED` job after restart | expected after a crash; press Analyse/Export again |
| `python3 -m venv` fails with ensurepip | `sudo apt install python3-venv`, or the `--without-pip` + get-pip workaround above, or `uv` |
| Upload says `no audio track` | the file has no audio stream; transcription needs speech |
| MongoDB indexes | created automatically by Mongoose on startup; no migrations needed |

---

## Verified results

From the build session on the development machine (Ubuntu 22.04, Node 18.20.8, Python 3.10.12, FFmpeg 4.4.2, 12 cores, 15 GB RAM; local MongoDB 8.0 and Redis 6.0.16; model `small` int8, 4 threads), 15 Dec 2026:

| Check | Command | Result |
|---|---|---|
| Backend lint | `cd backend && npm run lint` | clean |
| Backend tests | `cd backend && npm test` | 47 tests, 47 pass, 0 fail, 0 skipped (2.7 s) |
| Frontend lint | `cd frontend && npm run lint` | clean |
| Frontend build | `cd frontend && npm run build` | OK (432 kB JS / 99 kB CSS before gzip) |
| AI service tests | `cd ai-service && .venv/bin/python -m pytest -q` | 6 passed |
| End-to-end (HTTP API) | register → create project → upload 90 s / 20 MB mp4 with real English speech → analyze | upload probed (640×360, 89.7 s); audio extracted; transcription 74 s for 90 s of audio, 24 segments, language `en` p=1.00; silences detected; 3 clips selected from 111 candidates (heuristic); 3 previews rendered |
| Clip edit + export | PATCH clip (1:1, captions top, volume 0.8) → POST export → download | export completed in ~6 s: 360×360 h264/aac, 27.17 s, 1.7 MB; `ffprobe` on the downloaded file OK; frame inspection shows the captions burned in at the top |
| Batch export | POST `/projects/:id/export` | 3 exports queued, all completed |
| Regenerate | POST `/projects/:id/regenerate-clips` (count 2) | transcript reused, 2 new clips, old previews deleted |
| Devanagari captions | `buildAss` + FFmpeg render of a mixed Hindi/English caption with *Lohit Devanagari* | glyphs render correctly in a 9:16 crop |
| Cleanup | media dir after the run | only `sources/`, `previews/`, `exports/` files remain; temp wav/ass removed |

Feature update, same day (animated captions, layouts, Hinglish captions):

| Check | Command | Result |
|---|---|---|
| Backend tests | `cd backend && npm test` | 69 tests, 69 pass, 0 fail (new: word timing, ASS animations, layout maths, filter_complex args, romanizer, display resolution, word timings through selection) |
| Backend / frontend lint, frontend build | `npm run lint`, `npm run build` | clean / OK (455 kB JS before gzip) |
| AI service tests | `pytest -q` | 11 passed (face clustering, `/detect-faces` validation) |
| Face detection, live | `detect_faces()` on a real 1080p two-person interview, 3 ranges × 8 frames | both people found in every range, 1.3–1.7 s per range on CPU; printed faces on a poster occasionally detected (see limitations) |
| Render matrix | split+karaoke, split+pop, fill+comic, screenshare+pill, three+reveal at 608×1080 from the real video | all rendered (0.7–1.6 s per 5 s clip, ultrafast preset); frames inspected: sweep, pop, uppercase highlight, pill outline and fade all visible |
| End-to-end (HTTP API) | 3-min cut of the interview, `languageMode: hinglish`, `layout: split`, 3 clips | transcription 312 s (18 segments, language `hi`, word timings present); framing stage found 2 people in each clip; 3 previews 480×852 with burned animated captions; transcript and clip captions returned romanized by default (`display: romanized`), original script available with `?display=original` |
| Editor flows (API) | PATCH caption style → pop; PATCH `framing.layout` → fill then `POST /clips/:id/detect-faces` | layout change reset detection ("Detection pending"), re-detection found the speaker, previews re-queued |
| Exports | two exports (split+pop, fill+comic) | both completed at 608×1080 h264/aac (32.4 s / 2.6 MB and 42.7 s / 4.9 MB), downloads 200, frames show the expected layout and captions; romanized SRT served |

Smart framing + timeline update, same day (model `medium`, 8 threads):

| Check | Command | Result |
|---|---|---|
| Backend tests | `cd backend && npm test` | 99 tests, 99 pass (new: smart framing, timeline graph building, composition API) |
| Backend / frontend lint, frontend build | `npm run lint`, `npm run build` | clean / OK |
| AI service tests | `pytest -q` | 17 passed (shot grouping, screen score, `/analyze-framing`) |
| Problem clip 1 (multi-camera podcast, 48 s, heads cropped before) | `layout: auto` → detect → render | 25 raw cuts → 10 shots in 1.3 s; fill 69 % / split 26 % / fit 5 %; render 8.8× realtime; frame tiles show both close-ups framed on the face, two-shots as split, the disclaimer card as fit |
| Problem clip 2 (70 s) in the browser | Auto → *Detect people again* | 5 shots, split 74 % / fill 26 %, close-up shot framed as fill (screenshot) |
| Screen recording | `POST /analyze-framing` on a 1080×1920 gameplay clip | screen score 0.53–0.56 ≥ 0.5 → fit; talking-head frames 0.28–0.39 |
| Timeline in the browser | create from 5 clips, zoom transition on all cuts, upload mp3 + mp4, music track, overlay drag, insert video (fit), save, render preview, export | preview 480p in ≈ 60 s; export 608×1080, 4:44, 32.7 MB in ≈ 3 min; frames show overlay + split layout + captions, zoom dissolve at the cut, inserted clip fit on blurred background; aac 48 kHz stereo throughout |
| Timeline API E2E (test project) | 2 clips + inserted asset, zoom + slide transitions, music with fades, overlay, fade in/out | preview 480×852, 18.6 s (= 8 + 4 + 8 − 0.8 − 0.6), tiles verified |
| Aspect ratios | PATCH `aspectRatio` 16:9 / 1:1 / 4:5 → export | 1280×720, 720×720, 720×900, 18.6 s each |

Not verified live: a one-person *moving* clip (no suitable sample on the machine; track smoothing and crop keyframes are unit-tested) and a 10-minute composition (longest rendered: 4 min 44 s).

Not verified live (no Hindi speech sample was available on the build machine): Hindi/Hinglish transcription quality from faster-whisper. The language-mode wiring (`hi`, `hinglish` prompt, no translation) is unit-tested in the AI service and the Devanagari caption/romanization path is verified as above. URL import was verified only for its rejection paths (private IPs, platform hosts); no public direct video URL was fetched during the build.

## Admin panel and analytics

`admin/` is a separate web app for the owner: totals, visitors (where they came from, country and city, device, pages, funnel, feature use), users, jobs, storage and system state. It reads from the same backend under `/api/v1/admin/*`, which only admins can call.

```bash
cd backend && npm run make-admin -- you@example.com   # once: make your account an admin
cd admin && npm install && npm run dev                 # http://localhost:5180
```

The main app records page views, time on page and a few editor actions through `POST /api/v1/track`. A random id kept in the browser stands for the visitor; no IP address and no raw user-agent is stored, bots are dropped, and browsers that ask not to be tracked send nothing. Build the main app with `VITE_ANALYTICS=off` to turn tracking off.

What to set when it goes on the internet (all in the backend `.env`, see `.env.example`):

| Setting | For |
|---|---|
| `ADMIN_EMAILS` | who may open the admin panel (or use `npm run make-admin`) |
| `ANALYTICS_ENABLED`, `ANALYTICS_RETENTION_DAYS` | tracking on / off and how long events are kept |
| `GEOIP_DB` | visitor location without a proxy that adds it; behind Cloudflare the country comes from its `CF-IPCountry` header with no key (city needs Cloudflare's "Add visitor location headers" setting) |
| `CORS_ORIGIN` | the main app's and the admin panel's addresses, comma-separated, when they are not served from the API's own domain |

Serve the built admin panel (`admin/dist`) on its own address and forward its `/api` to the backend, the same way as the main app; then the login cookie works without further settings. Tagged links such as `https://your.site/?utm_source=instagram&utm_campaign=launch` show up under Visitors → Tagged links.

