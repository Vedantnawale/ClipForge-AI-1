# Design: smart framing, timeline editor, transitions

Status: Phases 1–3 done (smart framing → transitions + timeline render → timeline UI, 15 Dec 2026); Phase 4 testing results are in the README (*Verified results*) and the work log.
Everything stays local and CPU-only; no new paid or cloud services. New dependencies: none (FFmpeg 4.4 filters, OpenCV already present).

## Phase 1: what exists today (facts from the code)

| Area | Where | How it works now |
|---|---|---|
| Source → clip | `backend/src/queues/processors/analyzeProcessor.js` | one source video per project; clips are `{start,end}` ranges on it |
| Framing | `backend/src/services/framingService.js`, `ai-service/app/faces.py` | **one** set of face regions per clip, averaged over 8 frames sampled across the whole clip (Haar cascades) |
| Layout maths | `backend/src/lib/layout.js` (mirror: `frontend/src/utils/layout.js`) | `computeLayout(source,{layout,regions,aspectRatio,resolution})` → static bands `{crop,out,mode}`; fill = one crop, split/three = stacked crops around region centres, screenshare = webcam strip + fitted screen |
| Render | `backend/src/lib/ffmpeg.js buildRenderArgs`, `renderProcessor.js` | `-ss/-t` on the source, `-vf crop,scale,subtitles` or `filter_complex split→crop/scale→vstack→subtitles`; libx264/aac |
| Preview | `frontend/src/components/LayoutCanvas.jsx`, `ClipEditor.jsx` | hidden `<video>` of the source + canvas drawing the same static bands |
| Audio | render args | original track only, `volume=` filter; no mixing |
| Jobs | BullMQ `cf-processing`, `cf-render` | preview + export renders already run in the render queue with progress + cancel |

### Why content gets cut off (verified on the two shared exports)
The source is a multi-camera edit: it cuts between a wide two-shot and close-ups. Regions are detected once per clip, mostly from the two-shot frames. When the source cuts to a close-up, the split bands keep cropping the old coordinates: band 1 cuts the speaker's head, band 2 shows the poster behind her. Nothing tracks movement within a shot either. There is no "whole frame" mode for screen content, so text can be cropped.

### What can be reused
`computeLayout`/`cropAround` (per segment), `cluster_boxes` + Haar detection (per frame instead of per clip), `buildRenderArgs` (extended, not replaced), ASS caption pipeline (unchanged: captions are applied after the video chain), preview/export job flow, `LayoutCanvas` (draw bands for the current time), `LayoutPicker`, zod schemas, storage keys.

### Bottlenecks
Haar detection ≈ 60–100 ms per frame at 640 px; FFmpeg scene detection ≈ 1.3× realtime on a 320 px proxy; x264 export ≈ 0.7× realtime at 1080p. Everything else is negligible.

## Phase 2: technical design

### A. Automatic smart framing

**1. Shot detection (backend, FFmpeg).** `detectShots(source, start, end)` runs `scale=320:-2,select='gt(scene,0.25)',showinfo` on the clip range and turns cut timestamps into shots `[{start,end}]` (minimum shot length 0.8 s; shorter ones merge into the previous shot). Measured: 25 raw cuts in a 48 s podcast clip (≈ 10 shots after merging cuts within 0.5 s and dropping shots under 0.8 s), 1.3 s of CPU.

**2. Per-frame analysis (AI service, OpenCV).** New `POST /analyze-framing {video_path, start, end, step=0.5, shots}`: one pass over the clip sampling a frame every `step` seconds (≤ 400 frames per clip); for each frame: face boxes (existing cascades) and a *screen score* (edge density from Canny + fraction of flat colour columns: screen recordings and slides score high, people/rooms score low). Faces are clustered **per shot** with the existing `cluster_boxes`, and each person keeps a `track` of `{t,cx,cy,w,h}` samples. Response: `{shots:[{start,end,persons:[{cx,cy,w,h,hits,track:[…]}],screen:0..1,frames}]}`.

**3. Layout decision (backend, pure `lib/smartFraming.js`).** Project/clip setting `layout` gains `auto` (new default). Per shot:

| persons | screen score | auto picks | fixed layout fallback |
|---|---|---|---|
| ≥ 3 | low | `three` | as chosen |
| 2, horizontally separated (Δcx > 0.22) | low | `split` | `split` keeps both; `fill` follows the larger |
| 2, close together | low | `fill` around both (crop spans both centres if it fits, else the larger) | |
| 1 | low | `fill` following the person | `split`/`three` with 1 person → `fill` (never crop a face to fill an empty band) |
| ≥ 1 | high | `screenshare` (webcam = largest person, screen = full frame fitted) | |
| 0 | high | `fit` (new mode: whole frame scaled to width, blurred background fills the rest, text stays readable) | |
| 0 | low | `fill` centred (focus from the motion centroid when available) | |

The user's chosen layout is a *preference*: it is used whenever the shot has what it needs and degrades per shot otherwise. Manual regions on a segment are never overwritten.

**4. Dynamic framing inside a shot.** Each person's track is smoothed (two-pass moving average over 1.5 s), passed through a dead zone (moves under 4% of the frame are ignored) and decimated to keyframes ≥ 0.5 s apart. Keyframes become piecewise-linear `t` expressions on FFmpeg's `crop` filter (`x='if(lt(t,T1),X0+(X1-X0)*(t-T0)/(T1-T0),…)'`), verified to work in FFmpeg 4.4. The crop size is fixed per segment (no zoom pumping); only the centre moves.

**5. Data model.** `clip.framing` keeps `layout/regions/manual/...` (used as the primary segment, so old clips and the existing editor keep working) and gains `auto: boolean` and `segments: [{start,end,layout,regions,tracks:[[{t,cx,cy}]],manual,note}]` (times absolute on the source).

**6. Render.** `buildRenderArgs` accepts `segments` (each with its own `computeLayout` result and optional tracks). Chain: `[0:v]split=K` → per segment `trim=S:E,setpts=PTS-STARTPTS` → crop/scale/stack (or fit-with-blur) → `concat=n=K:v=1:a=0` → subtitles → format. Segment boundaries sit exactly on the source's own cuts, so there are no black frames or flicker; audio is mapped untouched. Single-segment clips use today's path.

**7. Editor.** `computeLayoutAt(source, framing, t)` (shared maths, mirrored in the frontend) picks the segment for `t` and interpolates region centres from tracks; `LayoutCanvas` redraws per frame from it. A shot strip under the preview shows segments with their layout; clicking one lets the user override the layout or drag/slide regions for that segment only (`manual` per segment). "Detect people again" re-runs the whole analysis.

### B. Transitions (FFmpeg `xfade` / `acrossfade`, all present in 4.4)

| UI name | FFmpeg | Notes |
|---|---|---|
| Fade in / Fade out | `fade=t=in/out` + `afade` | clip or timeline start/end |
| Cross dissolve | `xfade=dissolve` | |
| Smooth zoom | `xfade=dissolve` + crop-expression zoom on the outgoing tail and incoming head | 4.4 has no `zoomin`; the zoom is built from `crop` + `scale` with `t` expressions |
| Slide left/right/up/down | `xfade=slideleft/…` | |
| Wipe | `xfade=wipeleft` | |
| Blur | `xfade=hblur` | |
| Fade through black | `xfade=fadeblack` | |

Audio uses `acrossfade` with the same duration so there is no click or gap. Items without a transition are `concat`ed. Transition duration is clamped to half of the shorter neighbour.

### C. Timeline editor

**Model `Composition`** (new collection; a clip is untouched):
```
{ owner, project, title, aspectRatio, resolution, fps: 30,
  captionsEnabled, captionStyle,
  video:   [{ id, kind:'source'|'asset'|'clip', assetId?, clipId?, in, out, framing, volume, muted }],
  overlay: [{ id, assetId, start, in, out, box:{x,y,w,h}, opacity }],
  audio:   [[{ id, assetId, start, in, out, volume, fadeIn, fadeOut, muted }], …],   // one array per track
  transitions: [{ afterItemId, type, duration }],
  fadeIn, fadeOut }
```
**Assets**: `Asset` model + `POST /projects/:id/assets` (multer; mp3/wav/aac/m4a/mp4/mov/webm; ffprobe validates; stored under `media/assets/<projectId>/`), `GET /assets/:id/stream`, `DELETE`.

**Render** (`renderProcessor.runComposition`, same FFmpeg helper, same queue): every file is an input; each video item becomes `trim,setpts,<layout chain>,fps=30,format=yuv420p,settb=AVTB` at the composition size; audio items `atrim,asetpts,volume,afade,adelay`; video chain joined with concat/xfade, then overlays (`overlay=enable='between(t,s,e)'`), captions (ASS shifted to the timeline), `amix=normalize=0` for all audio; `-map [vout] -map [aout]`. Streams are processed by FFmpeg frame by frame; nothing is loaded into memory by Node.

**Preview**: the same render at 480p (`POST /compositions/:id/preview`, cached until the composition changes) is the exact preview; the editor also scrubs live by showing the active item's frame through the existing `LayoutCanvas` (no transitions) for instant feedback.

**UI** (`/app/projects/:id/timeline/:compositionId`): preview panel; multi-track timeline (video, overlay, music tracks; drag to move, trim handles, split at playhead, delete, snap to item edges); transition chips between video items with a picker (type, duration, apply to all); inspector for the selected item (trim, volume, fades, layout via the existing picker); asset panel (upload / drag in); undo/redo (history of composition states, Ctrl+Z / Ctrl+Shift+Z); aspect ratio + resolution controls; export button → same `Export` records and Exports page.

### D. Interaction between automatic framing and manual editing
Automatic framing writes `segments`; any user change marks that segment `manual` and later re-detection keeps manual segments. A composition item of kind `clip` inherits the clip's framing (segments included); the same `buildSegmentChain` is used for clip exports and compositions, so what the user saw in the clip editor is what the timeline renders.

### E. Testing plan (Phase 4)
Unit: smart framing decisions (table above), track smoothing/keyframes, crop expressions, segment tiling, xfade/concat chain building, composition validation. Live: the two shared clips (split + close-ups), a one-person moving clip, a screen recording with text, 16:9/1:1/4:5 exports, a 3-item timeline with music and three transition types, a 10-minute composition for memory/time.
