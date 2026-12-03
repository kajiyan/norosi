# The 8th Wall AR route (`/ar`, née `/ar8`) — Sky Effects migration

> **Status: migration COMPLETE.** GO decided 2026-07-06, production flipped
> 2026-07-08 (#283), the **ONNX subsystem was removed** after the flip
> verified on device, and the route was **renamed back to `/ar`** (its
> pre-migration URL). The `/ar8` → `/ar` redirect that covered old links was
> removed in 2026-10; `/ar8` now opens the map like any unknown path. Internal names
> (this `ar8/` docs dir, `components/features/ar8/`, `ARView8`,
> the `NEXT_PUBLIC_AR8_*` debug flags) intentionally
> KEEP the ar8 lineage — they identify the 8th Wall implementation, not the
> URL. Historical sections below refer to the route as `/ar8`, which was its
> URL at the time. See "ONNX removal record" for the ONNX deletion ledger.

## ONNX removal record (the `onnx-skyseg-final` git tag)

The entire ONNX sky-segmentation AR subsystem was **removed from the working
tree** once the 8th Wall migration stabilized in production. Everything below
remains fully retrievable from git history — the annotated tag
**`onnx-skyseg-final`** marks the last commit that contains the complete,
working implementation:

```bash
git checkout onnx-skyseg-final               # browse the full ONNX implementation
git show onnx-skyseg-final:packages/frontend/src/hooks/useSkySegmentation.ts
```

What was removed (high level; the removal PR carries the full file ledger):

- **Route**: `src/app/ar/[[...coords]]/` — `/ar` now 307-redirects to `/ar8`
  (temporary on purpose: `/ar8` may later be renamed back to `/ar`).
- **R3F AR tree**: `ARView`, `components/sky/` (SkySegmentation + SkyMask),
  `WebcamBackground`, `NFTObjects`/`NFTObject`/`LocationObject`,
  `components/features/sensors/` (LocAR `LocationBased`,
  `DeviceOrientationControls`, context).
- **ONNX pipeline**: `lib/skySeg/` (ORT session, pre/post-process, worker,
  perf markers), `hooks/useSkySegmentation`, `config/skySegConfig`,
  `public/models/skyseg/` (~575 MB of U-2-Net models + ORT WASM, committed as
  regular git blobs → still in history), `scripts/copy-onnx-files.js` and the
  `copy:onnx` build step.
- **Hooks orphaned with the tree**: `useTapSelection` (the /ar8 analog lives
  in `norosiPlacement` + the `norosi-smoke` hitbox), `useNativeGPS`;
  `fetchElevationForAR` (elevationSlice).
- **Headers**: the `/ar` COI block (COOP `same-origin` + COEP `require-corp`)
  and the `/models/skyseg` + `/_next/static` worker-COEP blocks (Issues
  #80/#99) left `next.config.ts`.
- **Deps**: `onnxruntime-web`, `locar`, `@react-three/drei` (`three` and
  `@react-three/fiber` STAY — mint-animation and the ar8 modules use them).
- **Still here but inert**: `useArPopupWalletGuard` (its `isOnAr` /
  `shouldBlockOnchainMint` are permanently false without the COI route;
  retiring the whole guard is a Phase 8 follow-up), the `'onnx'` member of
  the `ar_engine` analytics union (historical GA4 data), and ARView8's
  flag-off placeholder (CI builds run without `NEXT_PUBLIC_AR_ENGINE`).

Historical sections below this point describe the migration as it happened
and intentionally keep their ONNX references.

## Migration decision — GO (2026-07-06)

- **Evidence**: Gate 0 (license/self-host/keyless/CSP) GO with adversarial
  verification; Gates 1–5c (engine boot, GPS anchoring, smoke/text port, real
  NFT data, billboard, tap → detail panel) all passed on iPhone Safari; sky-mask
  quality + stability judged decisively better than ONNX at the same location
  once the real sky was visible (PR #265).
- **Consequence in code**: the full NFT path (GPS → Redux → `useNearbyNFTs` →
  placement → billboard → tap → `NFTDetailPanel`) now runs whenever the engine
  boots (`NEXT_PUBLIC_AR_ENGINE=8thwall`) — it is no longer behind
  `NEXT_PUBLIC_AR8_NFT_DEBUG` (flag removed post-GO). SLAM is always preloaded
  and `xrweb`/`xrconfig` are always on the scene (world tracking is a production
  requirement; the Gate-1 "sky-only, SLAM-free" build is no longer a shipping
  configuration).
- **Fallback**: Option C (keep ONNX) remains available until ONNX removal — flip
  the flag back to `onnx` and redeploy.

## Why this exists

The current AR view runs **its own sky segmentation** (ONNX Runtime Web + a
U-2-Net model under `public/models/skyseg/`, a Web Worker, and a drei
`RenderTexture` + shader mask that composites Norosi/NFT objects into the sky).
That pipeline carries a high, recurring maintenance cost (model-variant
management, iOS WebGPU OOM, worker restarts, COEP/SharedArrayBuffer tuning —
open issues #64/#72/#75/#77/#78/#94).

The goal is to evaluate whether **8th Wall's Sky Effects / Sky Segmentation**
can replace the custom model so we stop reinventing/optimizing it — **without
breaking the existing `/ar` experience** (camera background, sky-only
compositing, NFT/Norosi rendering, GPS placement, device orientation, tap
selection, mobile/iOS stability, build/test safety, rollback).

## Decision (validated with the user)

- **Approach = Option D (hybrid, PoC-first).** Build an **isolated `/ar8`
  route**, keep `/ar` (ONNX) untouched, and **gate** the migration on real
  device evidence. If 8th Wall clearly beats the ONNX path, migrate gradually;
  otherwise fall back to **Option C (keep ONNX, trim the optimization
  roadmap).**
- **Winning end-state (if 8th Wall wins) = an isolated `/ar8` using the
  lower-risk documented binding — A-Frame (`xrlayerscene`) or vanilla Three.js
  (`XR8.Threejs` `layerScenes: ['sky']`), decided in Phase 1.** A **React Three
  Fiber**-specific bridge (Option B) is **not** the primary path — XR8 owns the
  GL context/loop, so an R3F integration is unproven.

### Why "just swap `useSkySegmentation`" does **not** work — and which binding to use

8th Wall **owns the camera, the WebGL context, and the render loop**
(`XR8.run()`). The current app owns its own `getUserMedia`, its R3F
`WebGLRenderer`, and drives the camera via LocAR — so adopting Sky Effects is a
**camera/render/tracking pipeline replacement**, not a `useSkySegmentation`
drop-in, and it collides with NOROSI's core **GPS-anchored placement**
(`lonLatToWorldCoords`). Route-level isolation (`/ar8` as a separate page) is
what makes the PoC safe: only one camera pipeline runs at a time.

There are **two documented engine bindings for sky compositing** — the PoC must
evaluate both and pick the lower-risk one (do **not** pre-commit to a full
A-Frame rewrite):

- **A-Frame** — `xrlayerscene="name: sky"` (the most documented path).
- **Vanilla Three.js** — `XR8.Threejs.configure({ layerScenes: ['sky'] })`, then
  render into `XR8.Threejs.xrScene().layerScenes.sky.scene` / `.camera`. This is
  closer to our existing three.js / R3F stack, but it runs in **8th Wall's own
  three.js scene (XR8-owned renderer/loop)**; a **React Three Fiber**-specific
  bridge (Option B) is still unproven and not the primary path. A low-level
  `XR8.LayersController.pipelineModule()` also exposes
  `LayerOutput.texture: WebGLTexture` (the raw sky mask).

## Gate 0 — RESULTS (2026-06-26): GO

Empirically validated against primary sources (8th Wall GitHub repos, npm
tarballs, the live official Sky Effects sample, `8thwall.org` docs), with
adversarial verification of the two kill-criteria (license, app-key).
**Decision: GO — self-host `@8thwall/engine-binary`.**

| Gate item                 | Verdict                | Key finding                                                                                                                                                                                                                                                           |
| ------------------------- | ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| License (release blocker) | GO                     | MIT path (engine framework + 8frame + xrextras + landing-page) is clean. `engine-binary` is proprietary but **expressly self-hostable in original form**; NOROSI passes the conjunctive bar (free app, sky = one feature) → permitted, **conditionally** (see below). |
| App key (kill criterion)  | GO                     | **No app key / cloud auth.** The official self-hosted migration guide says to remove the `appKey` script tag; the engine-binary runs keyless. App keys were a hosted-platform construct (retired 2026-02-28).                                                         |
| Self-host viability       | GO                     | **`engine-binary` is a drop-in** (chosen). The MIT Bazel build is heavy (Bazel + WASM toolchain, undocumented), **excludes SLAM**, and is "a work in progress".                                                                                                       |
| CSP / COEP                | GO                     | **Cross-origin isolation (COEP `require-corp`) is NOT required** — the live official sample runs on GitHub Pages with no COEP/COOP; the engine gate checks only getUserMedia + WASM + DeviceOrientation.                                                              |
| iOS Safari minimal sky    | GO (documented-viable) | iOS 13+ floor (standalone Safari), HTTPS already in place, motion permission via tap-to-start (we already hand off the iOS grant for `/ar`). **Real-device Gate 1 still pending.**                                                                                    |

### Chosen path: self-host `@8thwall/engine-binary` v1.0.0

Drop-in: copy `dist/` to our origin and point one async `<script src=".../xr.js">`
at it; `xr.js` derives its base URL from `document.currentScript.src`, so all lazy
chunks + workers + `.tflite` models resolve relatively from
`public/vendor/8thwall/` — no CDN, no build toolchain, no peer deps. Sky
Segmentation is included. ~30 MB vendored `dist/` (xr.js ≈ 1 MB; the rest lazy).
Plus `8frame-1.5.0.min.js` (A-Frame) + `@8thwall/xrextras` for the A-Frame sky
scene. Exact file list + git-lfs steps:
[`../public/vendor/8thwall/README.md`](../public/vendor/8thwall/README.md).

### License conditions for the binary (MUST be honoured — PR-3b)

`@8thwall/engine-binary` is proprietary (**XR Engine License Agreement**, not MIT).
Self-hosting is permitted, but:

1. **Serve the COMPLETE dist, byte-for-byte original form.** Place the **entire**
   published `dist/` under `public/vendor/8thwall/` — Next.js serves `public/`
   verbatim (no bundler transform), satisfying the no-modify / no-rebundle clause.
   **Never** import the binary into our webpack/Turbopack bundle, re-minify it, or
   **delete files** from `dist/` (§1.1 grants distribution only "in the original
   form distributed by Niantic Spatial" — ship the full set, incl. `xr-face.js` /
   face models / dom-tablet, unless legal confirms a subset is allowed).
2. **Attribution (web = source-visible).** Per 8thwall.org/docs/open-source, a
   **web** project is compliant when the unmodified files + LICENSE are publicly
   source-visible. We already meet this: `xr/xr.js` begins with the required
   Niantic Spatial notice (visible via devtools) and `xr/LICENSE` is served
   publicly. A visible **in-experience** notice is only required for
   **compiled/packaged apps**, NOT web — so `/ar8` needs **no attribution UI**
   (one is optional). Exact text in `THIRD_PARTY_NOTICES`.
3. **Accept the legal terms.** The license is **revocable on 5 days' notice** and
   carries an indemnity + Feedback IP-assignment — sign off before launch.
4. The conjunctive §1.2 bar flips to **prohibited** only if NOROSI ever BOTH charges
   a fee AND derives substantial value from the engine — re-evaluate on monetization.

### CSP / COEP for `/ar8` (resolved)

- **No COEP / cross-origin isolation** needed → no change to `/ar8` COOP/COEP, and
  no COEP/CORP headers on `/vendor/8thwall/`.
- The engine's CSP needs are same-origin `'self'` for the vendored
  scripts/workers/models/fonts, `worker-src 'self' blob:`, WASM via
  `'wasm-unsafe-eval'`, and `connect-src data:` for its data:-URI WASM fetch
  (confirmed via Report-Only at Gate 1; no `blob:` connect was ever flagged).
  These used to live in a route-scoped `CSP_HEADER_VALUE_AR8`; since Issue #386
  they are part of the ONE global policy in `cspPolicy.ts` so every route ships
  identical headers and Map ⇄ AR is a client-side navigation.

### Engine bring-up plan (PR-3b — needs the artifacts + a real device)

1. Vendor the **complete** engine `dist/` + `8frame` (+ `8frame-LICENSE`) +
   `xrextras` + `landing-page` under `public/vendor/8thwall/` **via git-lfs** (see
   vendor README); keep each lib's `LICENSE`. Enable LFS in the CI/deploy
   checkouts (`actions/checkout` `lfs: true`) and add the vendored dir to
   `.prettierignore` (minified JS would fail `format:check`).
2. `ARView8.tsx` (boots the engine only when `NEXT_PUBLIC_AR_ENGINE === '8thwall'`
   — the **same** flag that routes the ViewToggle to `/ar8`; default/`onnx` →
   placeholder, so CI smoke stays green — no second flag): inject scripts in order
   `8frame → xrextras → landing-page → xr.js`, then **wait for the engine's
   `xrloaded` event (window.XR8 ready) BEFORE creating the `<a-scene>`** (+ a
   `window.XR8` polling safety-net). This is delivery-speed independent — the
   official "scene in the initial DOM" pattern loses the race and throws
   `Can't find variable: XR8` when self-hosted (validated on the self-hosted PoC page; tag `ar8-poc-final`).
   Scene — the validated PoC's **full** component set (so `landing-page`
   tap-to-start, loading, runtime-error and sky-coaching activate):
   `<a-scene xrlayers xrextras-loading xrextras-runtime-error landing-page sky-coaching-overlay sky-recenter renderer="colorManagement: true">`
   with `<a-entity xrlayerscene="name: sky">`.
3. (Optional) a small in-app credit — **not required for web** (see condition #2).
4. Add `connect-src 'blob:'` to `CSP_HEADER_VALUE_AR8` if Report-Only flags it.
5. **Gate 1 on a real iPhone Safari:** camera starts + sky is detected + the
   placeholder composites into the sky, no fatal console errors.
6. **Offline no-phone-home test:** serve fully self-hosted, block `*.8thwall.com`
   at the network, confirm Sky still tracks (closes the byte-level "no runtime
   license/telemetry call" question).

## Gate 0 — original questions & evidence (now RESOLVED — see RESULTS above)

These were the open questions before validation; the per-item evidence is retained
for the record. All are now resolved by "Gate 0 — RESULTS".

### G0.1 — Self-host distribution & auxiliary scripts

The official Sky Effects example
([`aframe-sky-effects-example/src/index.html`](https://github.com/8thwall/aframe-sky-effects-example))
loads **more than just "the engine":**

| Artifact                              | Role                                                | License (observed)                | Notes                                                                                     |
| ------------------------------------- | --------------------------------------------------- | --------------------------------- | ----------------------------------------------------------------------------------------- |
| `8frame-1.5.0.min.js`                 | 8th Wall's **A-Frame build** (NOT vanilla `aframe`) | MIT — `github.com/8thwall/8frame` | **separate repo** (fork of A-Frame 1.5.0); example self-hosts under `./external/scripts/` |
| `@8thwall/xrextras@1`                 | helper components (loading / runtime-error / etc.)  | MIT (npm `1.0.0`)                 | ships `dist/resources/` (~365 kB) — vendor it too                                         |
| `@8thwall/landing-page@1`             | "tap to start" landing UI                           | MIT                               | also ships `dist/resources/`; optional for sky-only                                       |
| `@8thwall/engine-binary@1/dist/xr.js` | the engine runtime                                  | proprietary ("See LICENSE")       | loaded with `data-preload-chunks="slam"`                                                  |
| `bundle.js`                           | app code                                            | —                                 | local                                                                                     |

- **VERIFIED:** the MIT framework repo
  ([`8thwall/8thwall`](https://github.com/8thwall/8thwall)) states the
  open-source build includes "Face Effects, Image Targets, **Sky Segmentation**,
  and more" and ships **Bazel** build/serve commands (`packages/engine/README.md`):
  - serve: `bazel run --config=wasm //reality/app/xr/js:serve-xr`
  - build: `bazel build --config=wasmreleasesimd //reality/app/xr/js:bundle`
    (non-SIMD: `--config=wasmrelease`).
  - **SLAM is binary-only** (not in the MIT build).
- **OPEN (spike):** Can we produce a **self-hostable bundle that runs Sky
  Effects** from the MIT Bazel build at acceptable cost, **OR** must we use the
  proprietary `@8thwall/engine-binary`? Decide which artifacts land in
  `public/vendor/8thwall/` (engine + `8frame` + `xrextras` [+ `landing-page`]).
- **Vendor the helper packages' resource folders, not just the JS:**
  `@8thwall/xrextras` ships `dist/resources/` (~365 kB images/fonts) and
  `@8thwall/landing-page` ships its own `dist/resources/`. Self-host those
  folders too and add the matching `img-src` / `font-src` entries to
  `CSP_HEADER_VALUE_AR8`, or the loading / runtime-error / landing UI will 404
  even though the JS loads.
- **Decision rule:** **self-host everything** (no jsDelivr direct links) so we
  control CSP/COEP and availability (the hosted platform was retired
  2026-02-28; see G0.5).

### G0.2 — App key / auth, and the `slam` preload

- **OPEN (spike):** Does Sky Effects require an **app key / cloud auth**? The
  hosted platform (which issued app keys) was retired, so a key requirement
  could be a hard blocker.
- **OPEN (spike):** The example keeps `data-preload-chunks="slam"`. Sky Effects
  itself does **not** require SLAM (it is in the MIT build), so **verify that
  removing the `slam` preload still lets `xrlayers` run.**

### G0.3 — CSP / COEP / COOP

- **VERIFIED (this repo):** the global CSP is a **single `CSP_HEADER_VALUE`**
  applied to **all routes** via `source: '/:path*'` in `next.config.ts`; every
  route also gets `X-Frame-Options: DENY` + CORP `same-origin`. Only `/ar`
  carries COOP `same-origin` + COEP `require-corp`, and the worker-script COEP
  inheritance (#99) is handled by **also** setting COEP on `/models/skyseg/*`
  and `/_next/static/*`.
- **Plan:** add a **separate `CSP_HEADER_VALUE_AR8`** and a **`/ar8/:path*`-only
  header block placed after the global block** (Next.js lets a later same-key
  header override). **Do not widen the global CSP.** **Do not** load `/ar8` in an
  iframe (it collides with the global `X-Frame-Options: DENY`) — mount directly.
- **OPEN (spike):** 8th Wall's required CSP origins (`script-src` / `worker-src`
  / `wasm-unsafe-eval` / `connect-src`, plus `img-src` / `font-src` for the
  helper `resources/`) are **not documented officially** — to be observed by
  running the example and reading console violations.
- **OPEN (spike) — COEP propagation:** if `/ar8` needs COEP `require-corp`
  (SharedArrayBuffer / WASM threads), then the vendored engine, its workers, and
  its WASM chunks served from `/vendor/8thwall/` **also need COEP/CORP response
  headers** (same shape as the existing `/models/skyseg/` block).

### G0.4 — License (release blocker)

- MIT components: the engine framework (`8thwall/8thwall`), **8Frame
  (`8thwall/8frame`, a separate repo)**, `@8thwall/xrextras`,
  `@8thwall/landing-page`.
- Proprietary: `@8thwall/engine-binary` ("XR Engine License Agreement") —
  redistributable **in original form only**, **no modification**, **Niantic
  copyright notices must be retained**, and it **restricts use in a paid
  product/service whose value "derives substantially from the functionality of
  the Software."**
- **Decision rule:** prefer the **MIT build** (clean). If we must use the
  binary, confirm our use is compliant (sky is **one** feature of NOROSI, not
  its primary paid value), **do not enable SLAM**, and ship attribution in
  `THIRD_PARTY_NOTICES` (separate entries for the engine vs 8Frame).

### G0.5 — Maturity / longevity

- **VERIFIED:** 8th Wall's **hosted platform was retired 2026-02-28**; the
  project continues as **open source at `8thwall.org`** (existing hosted
  experiences run until 2027-02-28). This is a real **long-term maintenance
  risk** to weigh against the maintenance cost of our own ONNX model.

**Gate 0 outcome (2026-06-26): GO** — none of G0.1–G0.5 is a hard NO. See
"Gate 0 — RESULTS" above for the resolved verdicts and the chosen
`@8thwall/engine-binary` path. (The original kill rule still stands for any future
re-evaluation: if any item flips to a hard NO, stop and keep ONNX / Option C.)

## Architecture constraints to preserve (for later phases)

- **One camera pipeline at a time** — `/ar8` is a separate route; `/ar`'s
  `useVideoStream`/`WebcamBackground` are not used there.
- **Camera ownership** — on `/ar8`, 8th Wall owns the camera + GL + run loop;
  LocAR's R3F camera mutation does not apply. GPS placement must be rebuilt on
  8th Wall's camera (the hardest unknown — validated **early** in Phase 3).
- **Redux survives the `/` ⇄ `/ar` switch** (Issue #386: a client-side
  navigation; `store.ts` is in-memory, no redux-persist). The Map and AR pages
  therefore reset what they own on mount (`viewMode`, a stale
  `arPermissionDenied`); the ONNX-era `sessionStorage` handoffs are gone.
- **Tap selection** — replace UV→NDC raycasting with the chosen binding's
  picking (A-Frame `raycaster`/`cursor`, or three.js `Raycaster` on the
  `XR8.Threejs` path) → `setSelectedToken` (same-document Redux) →
  `NFTDetailPanel` overlay.
- **iOS stability** — re-use the lessons behind #63 (VRAM) and #66 (WebGL
  context-loss → graceful Map fallback).

## Phase roadmap (gates)

| Phase | Goal                                                                                          | Gate                                                                                     |
| ----- | --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| 0     | This research (go/no-go)                                                                      | **G0** above                                                                             |
| 1     | `/ar8` minimal sky-replace PoC (no coords parse); **decide A-Frame vs `XR8.Threejs` binding** | camera + sky detect on iPhone Safari, no fatal console errors                            |
| 2     | One placeholder object in the sky                                                             | sky-mask quality ≥ ONNX, 5–10 min iOS stability                                          |
| 3     | **GPS feasibility (N/E/S/W 10 m) — early kill gate**                                          | correct bearing/distance + iOS orientation permission                                    |
| 4     | NFT/Norosi rendering                                                                          | composited correctly in the sky                                                          |
| 5     | Tap selection                                                                                 | tap opens `NFTDetailPanel`                                                               |
| 6     | LocAR parity + mobile/iOS/browser validation                                                  | accuracy gating, GPS seed, native fallback, permission-denied Map fallback, context-loss |
| 7     | Hardening: feature flag, nav/analytics integration, rollback, cleanup                         | `NEXT_PUBLIC_AR_ENGINE=onnx\|8thwall`                                                    |
| 8     | Issue hygiene + docs                                                                          | —                                                                                        |

> **Phase 3 note (coords parsing):** Phase 1 deliberately does **not** parse URL
> coords (avoids the `decodeURIComponent` throw in `coordinateUrl.ts`). When
> Phase 3 introduces coords parsing, also harden the **Map page's direct decode
> at `app/[[...coords]]/page.tsx:42`** alongside `coordinateUrl.ts` (the
> `arBoundary.ts` path already try/catches).

## Phase 3 — GPS placement feasibility (Gate 3) — the biggest unknown

Phase 1 (sky compositing) is **on-device verified** (Gate 1 passed). Phase 3 asks
the project's hardest question **before** any Norosi/NFT work: can a GPS-anchored
object be placed at the correct real-world **bearing + distance** under the 8th Wall
camera?

**Why it is hard.** Production `/ar` drives the camera itself from device
orientation via **LocAR** (`webkitCompassHeading` = absolute north), so objects
placed by `lonLatToWorldCoords` land on the right bearing for free. Under 8th Wall
the **engine owns the camera** — its world yaw is relative (`recenter`-based), NOT
north-aligned — so LocAR's controls cannot be reused. We must read the device
compass heading **and** the engine camera's world yaw ourselves and bridge them.
Whether that offset stays **stable** as the user turns (vs. gyro drift) is the
Gate-3 question.

**The spike** (`src/components/features/ar8/gpsDebug.ts`, wired into `ARView8`):
opt-in via `NEXT_PUBLIC_AR8_GPS_DEBUG=1` (default off → sky-only `/ar8` unchanged).
It adds four world markers (N/E/S/W ≈ 10 m, ENU frame in a yaw-aligned wrapper) and
a HUD showing live GPS, compass heading, engine camera yaw, and the computed
alignment. The alignment **target** = `camYaw − heading` (smoothed over the shortest
arc so a ±180° yaw wrap doesn't spin the markers); the value actually applied as the
A-Frame **wrapper rotation is `-aligned`** (A-Frame's +Y rotation turns the local −Z
toward −X). The `YAW_SIGN` constant flips the sense if the markers come out mirrored.

Two engine details the debug path needs (so the bearing test is actually valid):

- **World tracking.** The sky-only scene is `xrlayers`-only (orientation for the sky
  layer); for the markers to ANCHOR (instead of riding the camera) the debug path
  adds `xrweb="scale: absolute"` (1 unit = 1 m, so "10 m" is metres — the default
  `responsive` scale would not be) + `xrconfig` (the engine requires `xrconfig` when
  `xrlayers` and `xrweb` are combined). World tracking needs the SLAM chunk, which
  the debug build **preloads** on `xr.js` (`data-preload-chunks="slam"`; the engine
  does NOT lazy-load it). The production sky-only path keeps the preload dropped and
  stays SLAM-free.
- **Heading source.** iOS exposes an absolute `webkitCompassHeading`; the spike also
  requests `DeviceOrientationEvent.requestPermission()` on the first tap (iOS needs a
  gesture grant). On non-WebKit browsers only `deviceorientationabsolute`'s `alpha`
  is trustworthy as a compass (the plain event's `alpha` is ignored).

**Gate 3 (on-device):** build with `NEXT_PUBLIC_AR_ENGINE=8thwall` +
`NEXT_PUBLIC_AR8_GPS_DEBUG=1`, grant location + motion, and check: (a) the HUD gets
a GPS fix and a heading; (b) facing a compass direction puts the matching marker
ahead at a plausible ~10 m; (c) the alignment value is stable, not drifting. **PASS**
→ proceed to Phases 4–6 (Norosi/NFT port, tap, LocAR parity). **FAIL** (no stable
north-alignment under the engine camera) → fall back to Option C (keep ONNX).

**Out of scope for this spike (deliberately):** Norosi/NFT rendering, tap selection,
Redux integration, and the production `ViewToggle` switch — none are wired here.

## Phase 4 — Norosi render port (Gate 4)

Gate 3 passed (GPS placement is feasible under the engine camera). Phase 4 starts
porting the **Norosi visual** into the engine's A-Frame scene. First Gate-4
question: does the production **smoke shader** render and composite in the 8th Wall
**sky layer**?

**The spike** (`src/components/features/ar8/norosiSmoke.ts`): a `norosi-smoke`
A-Frame component that **reuses the R3F GLSL + `createNorosiUniforms`** from
`norosiShaders.ts` (no shader rewrite; since 2026-11 that GLSL is the NFT-style ribbon
shader, and the component gained a `seed` and a distance LOD tick). It builds the geometry / material / mesh with
**`AFRAME.THREE`** (8frame's three), NOT the app's `three`, to avoid the
dual-three-instance trap (8frame bundles its own three — the "Multiple instances of
Three.js" warning). Opt-in via `NEXT_PUBLIC_AR8_NOROSI_DEBUG=1` (default off →
sky-only `/ar8` unchanged); when on, `ARView8` drops the Norosi into the
`xrlayerscene` sky layer.

**Gate 4 — PASSED on-device (2026-06-27):** the production smoke shader renders,
animates, and composites in the sky region with no dual-three glitches. The
`AFRAME.THREE` approach works.

**Phase 4b (this PR) — TextMarquee** (`norosiText.ts`): a faithful trace of the
production R3F `TextMarquee` (placed by `Norosi.tsx`) — the marquee SHADER (UV scroll
with a `fract` seamless loop and an `edgeFade`), a TRANSPARENT-background canvas
(white glyphs only), the `width = smoke.height` by `height = smoke.width·heightScale`
plane with `translate(-width/2)` and `rotation.z = -π/2`, and the canvas-to-plane
`uRepeat`/`uOffset` maths. Built with `AFRAME.THREE`. Under the same `NEXT_PUBLIC_AR8_NOROSI_DEBUG` flag
it **overlays the smoke as a vertical band** (message scrolling up the column), like
production. (Not yet matched: the iOS texture-size cap + raster down-scaling for very
long messages — `texturePolicyCap` — a later phase.)

**Still out of scope (later phases):** faithful TextMarquee fidelity (dynamic
font/texture-size policy), frustum culling / LOD, NFT data, multiple Norosi, tap
hitbox.

## Phase 5a — GPS-placed Norosi

Connects the two passed gates: place a Norosi at a real GPS coordinate (Gate 3) and
render it in the sky (Gate 4) — the `/ar` flow `NFTObject → LocationObject → Norosi`.
**Faithful:** `/ar` projects lon/lat with LocAR's Web Mercator, but LocAR's whole
world is in Mercator metres (the smoke is sized AND placed in the same units), so what
the user sees is the object **size↔distance ratio** + the bearings. Under 8th Wall the
smoke is sized in TRUE metres (`xrweb scale: absolute`), so placement uses **true-metre
local ENU** — identical bearings to LocAR's Mercator, reproducing `/ar`'s size↔distance
ratio (Mercator metres would render every Norosi ~1/cos(lat) too far). North is −Z
(the Gate-3 wrapper convention). The initial origin lock uses `/ar`'s RELAXED init
threshold `GPS_CONFIG.INIT_MAX_ACCURACY_M` (300 m — what `LocationBased` relaxes to for
cellular-only startup), not the steady-state 150 m, so `/ar8` initializes wherever
`/ar` does.
Engine-forced adaptations only: GPS from `navigator.geolocation`, the geo-wrapper
north-aligned to the engine camera (Gate-3), world tracking via `xrweb`/`xrconfig`
(Gate-3), and the ported `norosi-smoke` / `norosi-text` components in the sky layer.

`norosiPlacement.ts` (post-GO: runs by default whenever the engine boots; during the
PoC it was opt-in via the now-removed `NEXT_PUBLIC_AR8_NFT_DEBUG`) renders the
**real nearby NFTs** as Norosi in the sky. Each Norosi carries
the **`norosi-billboard`** component — a yaw-only billboard (`yaw = atan2(camX−worldX,
camZ−worldZ)`, yaw-only so the tall column never flips), originally ported from the former
R3F `/ar` Norosi, whose billboard has since been removed. Because the Norosi sits inside the
per-frame rotated geo-wrapper, the component sets the entity's WORLD yaw (via world matrices)
and converts back to a local quaternion, so the smoke faces the camera in world space.

**Data path (faithful to `/ar`'s `LocationBased` + `NFTObjects`).** The placement's GPS
watch seeds Redux (`dispatch(updateGpsPosition)`) — the seam without which `useNearbyNFTs`
never fetches (and which auto-triggers the weather fetch feeding `observerVisibility`).
Weather-populate parity is by construction: `weatherTriggerMiddleware` reacts to the SAME
`sensor/updateGpsPosition` action type regardless of route, and it **only fetches while a
wallet is connected** — so an unconnected session keeps the default `observerVisibility`
on `/ar8` exactly as it does on `/ar` (that default-4000 sighting during Phase-5 device
tests was the wallet-disconnected path, not an `/ar8` gap).
`Ar8NftBridge` (React, under the inherited root Redux + Apollo providers) calls
`useNearbyNFTs` exactly as `NFTObjects` does (same `observerVisibility` / `fetchRadius` /
`maxCount`) and pushes the resulting `NearbyNFT[]` to `norosiPlacement.setNFTs`, which
renders one Norosi per NFT — colour from `colorIndexToGradient`, height from
`smokeReachToHeight`, width 10 m, message `||'#'+tokenId` — at its true-metre-ENU position.
The pure derivation functions are imported and reused unchanged, so the SAME NFTs that show
in `/ar` show here.

**On-device:** stand at a spot with nearby minted NFTs → each renders as a world-anchored,
camera-facing Norosi with its own colour/height/message. Where no real NFTs are nearby, set
`NEXT_PUBLIC_AR8_NFT_SYNTHETIC=1` to inject a handful of synthetic NFTs around the GPS
origin (varied colour/height/message/bearing) to verify the per-NFT render + billboard +
multi-Norosi path.

**Tap selection (5c).** A faithful port of `/ar`'s selection → detail flow. 8th Wall owns the
camera + render loop, so instead of `/ar`'s R3F SkyMask UV-raycast (and instead of A-Frame's
`cursor`, which assumes an app-driven camera and conflicts with the engine's render), the
placement runs a **manual `THREE.Raycaster` from the engine camera** (`scene.camera`) through
the tap point against the placed Norosi (`far = Infinity`, so the km-scale distances real
NFTs sit at are reachable) — the direct analog of `/ar`'s `useTapSelection`. **Only the
invisible tap HITBOX counts as a hit**: `norosi-smoke` creates a second plane (as wide
as the drawn ribbons — `ribbonHitboxWidth`, at least 0.85w — × 0.95h of the LOGICAL smoke body, opacity 0 / colorWrite off but `visible` for
the raycaster, flagged `NOROSI_TAP_HITBOX_FLAG`) and the tap handler skips every other
intersection — without this, the padded visual plane (`ribbonPadding`, which adds the blur
margin) and the text mesh would make the tappable area larger than what is drawn.
A tap that misses every hitbox **closes the panel** (`setSelectedToken(null)`), matching
ARView's `onMiss` → detail-panel close; with nothing placed the tap is a no-op, matching
`useTapSelection`'s early return before `onMiss`. A hit dispatches the SAME
`setSelectedToken(entityId)` Redux action. `Ar8DetailOverlay` (React, in ARView8's container above the canvas) reads the
SAME `selectProcessedSelectedToken` selector and renders the SAME `NFTDetailPanel`, closing
via `setSelectedToken(null)` — identical state flow to `/ar`. The overlay clears the selection
on unmount (leaving `/ar8`), mirroring ARView, so a tap here doesn't leave a stale selection
for the map. The `NEXT_PUBLIC_AR8_NFT_SYNTHETIC` fixture is **render-only** (it does NOT seed
`nftMap.tokens`, which would pollute the persisted cache), so tap → panel is verified with a
**real** nearby NFT (already in the store via the fetch path). **On-device:** tap a real
Norosi → its detail panel opens; close → it dismisses.

## Pre-Phase-7 fixes — production-faithful sky + vendor CSS neutralization

Two PoC leftovers were fixed after Gate 5c, as prerequisites for the Go/No-Go
comparison (which needs the REAL sky visible) and Phase-7 wiring:

- **PoC test visuals removed (ARView8).** The Gate-1 scene replaced the segmented
  sky with a star texture (`/ar8-poc/assets/space.png` via `<a-sky>`) and kept a
  purple placeholder `<a-box>` + its ambient light — always on under
  `NEXT_PUBLIC_AR_ENGINE=8thwall`. The `xrlayerscene` sky layer is now
  intentionally **empty**: with no opaque background the layer's render target
  clears transparent, so the real camera sky shows through and only Norosi/NFT
  meshes composite into the segmented sky pixels — the same result as `/ar`.
  All `/ar8` materials are unlit (Norosi smoke = GLSL ShaderMaterial, text =
  flat, gpsDebug boxes = `shader: flat`), so dropping the light changes nothing.
  The PoC page itself (`public/ar8-poc/`) was removed in 2026-10; its last state
  is tagged `ar8-poc-final`.
- **Vendor global CSS neutralized (`vendorCssNeutralizer.ts`).** `xrextras.js`
  (a webpack style-loader bundle) injects an **unlayered** `<style>` at script
  evaluation containing `* { font-family: inherit; box-sizing: inherit; }`. The
  app's entire stylesheet (Tailwind v4) lives inside `@layer`, and unlayered
  author styles beat ALL layered styles regardless of specificity — so the
  wildcard defeated every app font declaration, `font-family: inherit` chained
  to the root's initial value (UA default), and the whole chrome rendered
  **serif** (Times / Hiragino Mincho) on iOS Safari; `box-sizing: inherit`
  likewise dropped the page from preflight's border-box to content-box.
  Vendored files must stay byte-identical (engine-binary license §1.1
  original-form clause; pristine-vendor policy), so the fix is app-side at
  runtime: ARView8 attaches the neutralizer BEFORE injecting the engine
  scripts; a `document.head` MutationObserver scrubs the two hostile
  declarations via CSSOM in the same microtask they are injected (no serif
  flash), and each engine script's load handler re-scrubs right after that
  script evaluated — covering scripts that finish AFTER an unmount already
  disconnected the observer (the resident tags keep loading and would
  otherwise re-inject onto the next route, indefinitely if a later script in
  the chain hangs). The scrub
  is deliberately permanent (the vendor `<style>` outlives the route across
  soft navigations); cleanup only disconnects the observer. Engine overlays are
  unaffected — they declare explicit `'Nunito'` on their own classes. Known
  limits, accepted: direct `insertRule` into an EXISTING sheet is invisible to
  the observer (style-loader always appends new `<style>` nodes); `xr.js` also
  contains a `body { … Helvetica … }` rule, but only inside its PlayCanvas-flow
  template — it is never injected on the A-Frame path (consistent with the
  on-device serif symptom); `landing-page.js` / `xr.js` prompt styles are
  container-scoped and harmless.

## Phase 6 — failure-path parity with `/ar`

Post-GO hardening: porting `/ar`'s defensive behaviors so `/ar8` fails the same
way `/ar` does (tracked in the migration Epic).

**Permission-denied → Map fallback (done).** `/ar`'s pattern is: subsystems only
dispatch `setArPermissionDenied(true)` + `setViewMode('map')`; a route-level
effect in the page performs the actual exit (`tracker.track('view_mode_changed')`

- `router.replace(buildMapPath(coords))` — a client-side navigation since
  Issue #386; it was a `hardReplace` for the COOP boundary before). `/ar8`
  now mirrors all three denial sources plus the route-level effect:

* **Geolocation** (`norosiPlacement`): the previously-empty `watchPosition` error
  callback now dispatches `setGpsError(gpsErrorMessage(code))`; code 1
  (permission denied) additionally flags the denial and requests the Map view.
  Codes 2/3 (unavailable/timeout) surface the error but do NOT redirect — the
  watch stays alive and later fixes recover (the code-3 native-watch fallback is
  a separate parity item).
* **Camera** (`ARView8`): the engine owns the camera, so denial is detected from
  the engine's `camerastatuschange` scene event — on getUserMedia failure the
  vendored xr.js maps `NotAllowedError` → `{ status: 'failed', reason:
'DENY_CAMERA' }`. Only DENY_CAMERA redirects; other failures (NO_CAMERA /
  UNSPECIFIED) keep the engine's xrextras-runtime-error overlay, matching /ar
  where only the permission branch leaves the route.
* **iOS motion** (`ARView8`): a non-`granted` result (or rejection) of
  `DeviceOrientationEvent.requestPermission()` now redirects instead of being
  swallowed — without orientation the geo-wrapper can never north-align, so
  every Norosi would silently render at a wrong real-world bearing.

**GPS gating parity (done).** All acceptance/origin/dispatch gating now lives
in the pure `gpsFixGate.ts` (unit-tested — the parity math is CI-verified),
the faithful port of `/ar`'s two layers:

- _Acceptance_ (LocAR's `gpsMinAccuracy` analog): steady-state fixes coarser
  than 150 m are rejected; before the origin locks, the ceiling relaxes up to
  300 m for cellular-only startup (`ensureLocarOrigin` ladder) and the
  relaxation is session-permanent, exactly like `/ar`. Previously `/ar8`
  accepted every ≤300 m fix forever.
- _Dispatch_ (Gate A): Redux dispatch is gated on haversine movement from the
  last DISPATCHED fix by `max(MIN_DISTANCE_M, min(accuracy, MIN_ACCURACY_M))`
  — accuracy-scaled, floor 5 m, cap 150 m. Previously a fixed 5 m, so noisy
  fixes churned Redux on every 5 m of jitter.
- _Coarse seed_: `/ar`'s init `getCurrentPosition` (low accuracy, 30 s cache)
  is ported as a PRE-LIVE Redux bootstrap only — it seeds Redux immediately
  (map centring + NFT fetch start on a cached fix), but it NEVER anchors the
  world origin and is dropped once live watch data exists. This deliberately
  diverges from copying `/ar` verbatim to stay faithful in effect: LocAR
  re-drives the camera from every subsequent fix so a stale anchor
  self-corrects on `/ar`, while `/ar8`'s fixed origin + SLAM-relative
  tracking would turn a 30 s-old cached anchor into a permanent placement
  error. Seed errors have their own handler (denial redirects like `/ar`;
  transient errors of the optional lookup are ignored so its 7 s timeout
  can't downgrade a healthy primary watch). The seed is also capped at
  `INIT_MAX_ACCURACY_M` — a cached network/IP fix with km-scale accuracy
  would centre the map + first NFT fetch on a junk position. And an accepted
  fix that sits below the movement threshold still clears a stale transient
  `gpsError` (a stationary user would otherwise keep seeing "Location
  timeout" after the signal recovered).
- _Timeout fallback_ (the native-watch analog): `/ar8`'s primary watch already
  IS `navigator.geolocation`, so on the first TIMEOUT the watch is restarted
  once with `/ar`'s fallback tolerance (`maximumAge: MAX_WATCH_AGE_MS`) to
  keep positions flowing on flaky GPS.

**WebGL context-loss parity (done).** The SAME `useWebGLContextLossFallback`
hook `/ar` uses (rolling 30 s window, threshold 3 — Issue #66) is attached to
the engine's canvas (`sceneEl.canvas`, captured at `renderstart`). Threshold
behaviour is identical to `/ar`: toast + `setViewMode('map')` after a ~300 ms
display window, with the route-level fallback effect performing the exit.
Single-loss recovery is deliberately DELEGATED to the engine: `/ar`'s lever is
an R3F `<Canvas>` remount (`canvasKey`), which has no equivalent under an
engine-owned context — 8frame's bundled Three.js already `preventDefault()`s
the loss and re-initialises GL state on the browser's auto-restore, and
`XR8.pause()/resume()` semantics on a LOST context are unverified, so they
are not invoked.

**Phase-6 code parity is complete**, and **Gate 6 PASSED on device
(2026-07-07)** — grant-all regression, permission-denial recovery and a
5–10 min continuous-stability session on iPhone Safari (desktop Chrome covered
by browser E2E; Android deferred to post-flip monitoring).

## Phase 7 — production wiring (default stays `onnx` until the flip)

- **Routing**: `buildArPath()` (`arBoundary.ts`) is the single place the AR
  route prefix is built and is now engine-aware via the exported `AR_ENGINE`
  (`'8thwall'` → `/ar8`, default → `/ar`). ViewToggle needed no logic change —
  its `startsWith('/ar')` intentionally matches both AR routes for the AR→Map
  direction (documented in-code).
- **/ar8 arrival parity**: the page now mirrors `/ar`'s arrival effects —
  iOS motion-grant sessionStorage rehydration, `view_mode_changed` replay
  (both handoffs retired by Issue #386: the switch is a client-side navigation,
  Redux survives it and the event is fired inline), `useTimingTracker('ar_view')`
  — and the same in-page chrome (DateTimeStrip,
  Info dialog, gated ViewToggle). The coords segment is NOT parsed on the AR
  routes (it is preserved for the Map round-trip; AR GPS always comes from
  live geolocation) — the long-standing `useURLCoordinates` call on `/ar` was
  a discarded-return no-op and is removed. `coordinateUrl.ts` still gains the
  malformed-percent guard (its parser runs during render on the Map page).
  Deliberately NOT ported: the popup-wallet guard (`/ar8` has no COOP/COI, so
  wallet popups work — the warning would be wrong) and the
  `active={!mintAnimationActive}` render pause (engine owns the run loop).
- **Analytics**: `ViewModeChangedParams` gains optional
  `ar_engine?: 'onnx' | '8thwall'`, attached at the replay sites;
  `from_mode`/`to_mode` stay `'map' | 'ar'`. To surface it as a GA4 dimension
  the container specs need `ar_engine` added to the `view_mode_changed` param
  list + an event-scoped custom dimension (BigQuery captures it regardless).
- **CSP enforcing (done, then generalised)**: Phase 7 shipped
  `CSP_HEADER_VALUE_AR8` as an ENFORCING `Content-Security-Policy` on
  `/ar8/:path*` only (the policy ran Report-Only through the whole PoC/Gate-6
  device programme with zero real violations after the `connect-src data:`
  addition), with a reporting-stripped RO override of the inherited global RO.
  **Superseded by Issue #386**: the route-scoped block is gone; the two engine
  deltas are in the global policy and enforce vs Report-Only is a per-stage
  `CSP_ENFORCE` flag (staging enforces; production flips via a GitHub env
  variable). Route-scoped headers can't coexist with the Map ⇄ AR soft
  navigation. The **release** was then the
  `NEXT_PUBLIC_AR_ENGINE=8thwall` flip in the deploy environment (rollback =
  flip back), plus the GTM container re-publish for `ar_engine`
  (`setup-container.mjs` + `setup-ga4-custom-dimensions.mjs` on both specs).

## Engine-UI NOROSI theming (no vendored edits)

The engine's built-in UI (the xr.js iOS motion-permission dialog, the xrextras
loading screen / camera banner / error overlays) shipped in 8th Wall's own
brand (Nunito, purple `#7611B7`, navy `#101118`, "powered by" badges). It is
re-themed to the NOROSI dialog language (Figma node 220983-6800: white card,
radius 16, Inter, the double-border buttons) via three sanctioned mechanisms —
the vendored files stay byte-identical:

1. **xrextras' documented schema** for the loading screen:
   `xrextras-loading="loadBackgroundColor: #0a0a0a; cameraBackgroundColor:
#0a0a0a; loadImage: #norosiLoadSpinner"` — the spinner becomes the
   MapControls drag-loading artwork (`public/images/ar8/load-spinner.svg`,
   the white/night variant: 20%-opacity track + quarter arc), and the theme
   CSS re-times `#loadImage` to the app's `animate-spin` (32px, 1s linear —
   xrextras' own `.spin` is 1.1s cubic-bezier); backgrounds use the /ar8
   dark chrome token.
   The asset deliberately does NOT live at `public/ar8/…`: a top-level
   `public/` entry named like an app route shadows that WHOLE route on the
   CDN (SST/OpenNext routes top-level public entries to the S3 origin, so
   `/ar8` and `/ar8/<coords>` returned the S3 AccessDenied XML instead of
   the page — found live on the dev stage; `next start` does not reproduce
   it because Next matches public files exactly). Pinned by
   `src/app/__tests__/publicRouteShadowing.test.ts`.
2. **Runtime-injected theme CSS** (`ar8EngineTheme.ts`): unlayered rules for
   the stable engine classes (`.prompt-box-8w` dialog + buttons;
   `#requestingCameraPermissions`; `.permission-error` / `.main-button`;
   `#runtimeErrorContainer` / `.error-text-*`; the desktop landing page's
   vendor font classes via `.landing8-container *`). The dialog buttons
   reproduce `ui/Button` EXACTLY on the engine's single `<button>` elements:
   real 2px solid stone-600 border → 2px white gap (padding + a content-box
   fill layer) → variant fill → the signature 1px-dash/1px-gap line painted
   on an inset `::before` with the SAME four `repeating-linear-gradient`
   layers as `Button.css` (native `border: dashed` has a ~3px pattern and
   reads off-brand next to the real Button); body copy matches the mint
   modal (text-base / leading-relaxed / gray-500), Cancel/Continue split
   40%/60% with an 8px gap like the modal's button row. A head
   MutationObserver keeps the theme `<style>` the LAST head element so it wins
   every source-order tie against engine styles injected later (xr.js
   PREPENDS its stylesheet; xrextras APPENDS at script evaluation — same
   pattern as `vendorCssNeutralizer`).
3. **Powered-by badges hidden** (`.poweredby-img`, `.poweredby-img-8w`):
   license-verified — XR Engine License §3 requires RETAINING the Niantic
   copyright/Agreement notices (the intact xr.js header + the publicly served
   `xr/LICENSE`), not displaying the badge; the old "badge may not be removed"
   rule was hosted-platform ToS (retired 2026-02-28). §3.3 (no implied
   endorsement) unaffected.

Out of scope (renders nothing on supported mobile): the `landing-page`
unsupported-device screens — brandable later via its documented attributes
(`logoSrc`, `backgroundColor`, `textColor`, …). Also removed as dead code:
`sky-coaching-overlay` + the app `sky-recenter` component — the coaching
component is not registered by ANY vendored bundle (grep = 0), the attribute
was a no-op.

## Feature flag & rollback

- `NEXT_PUBLIC_AR_ENGINE=onnx|8thwall` (default `onnx`, build-time) is the
  **single** engine flag, and BOTH halves are now wired: `ARView8` boots the
  8th Wall engine only when `NEXT_PUBLIC_AR_ENGINE === '8thwall'` (otherwise it
  renders the placeholder), and `buildArPath()` (`AR_ENGINE` in
  `arBoundary.ts`) routes the ViewToggle / all AR navigation to `/ar8` on the
  same value (default → `/ar`; see the Phase 7 section above). There is **no**
  separate `NEXT_PUBLIC_AR8_ENGINE` flag — one flag avoids the "route to
  `/ar8` but engine off" inconsistency.
- **Post-GO flag inventory**: with `NEXT_PUBLIC_AR_ENGINE=8thwall` the FULL
  production path runs (engine + sky + NFT data + tap/panel; SLAM preloaded,
  `xrweb`/`xrconfig` on). Remaining opt-in dev aids (default off, DCE'd):
  `NEXT_PUBLIC_AR8_GPS_DEBUG` (N/E/S/W markers + HUD), `NEXT_PUBLIC_AR8_NOROSI_DEBUG`
  (one static smoke), `NEXT_PUBLIC_AR8_NFT_SYNTHETIC` (render-only fixture NFTs —
  tap opens no panel by design, it does not seed the Redux token cache).
  `NEXT_PUBLIC_AR8_NFT_DEBUG` was removed at GO.
- Per-user gradual rollout needs a **separate runtime flag** (`NEXT_PUBLIC_*` is
  baked into the bundle) — out of PoC scope.
- The ONNX implementation stays intact until the post-flip stabilization period
  ends; reverting means setting the flag back to `onnx` and leaving `/ar8`
  unlinked.

## Non-goals

- Do **not** continue ONNX model optimization (#72/#77/#78) except what we keep
  as fallback. **#64 is not a prerequisite** for this PoC.
- Do **not** implement the WebGPURenderer epic (#78) unless 8th Wall is rejected.
- Do **not** rewrite the whole AR app in one PR; do **not** modify the 8th Wall
  binary or rely on private APIs.
- Do **not** make a React-Three-Fiber bridge (Option B) the primary path. (The
  vanilla `XR8.Threejs` `layerScenes` path **is** in scope to evaluate in
  Phase 1 — that is distinct from an R3F bridge.)

## References (primary sources)

- 8th Wall open source: <https://8thwall.org/docs/open-source>
- Engine overview (Three.js camera pipeline): <https://8thwall.org/docs/engine/overview>
- Sky Effects `xrlayers` (A-Frame): <https://8thwall.org/docs/api/engine/aframe/xrlayers>
- Three.js sky layer scenes (`XR8.Threejs.configure({ layerScenes: ['sky'] })`): <https://8thwall.org/docs/api/engine/threejs/configure>
- `LayersController.pipelineModule()` (`LayerOutput.texture`): <https://8thwall.org/docs/api/engine/layerscontroller/pipelinemodule>
- MIT engine + Bazel build: <https://github.com/8thwall/8thwall/blob/main/packages/engine/README.md>
- 8Frame (8th Wall's A-Frame fork): <https://github.com/8thwall/8frame>
- Sky Effects example: <https://github.com/8thwall/aframe-sky-effects-example>
- Next.js `headers` (later same-key override): <https://nextjs.org/docs/app/api-reference/config/next-config-js/headers>

_This document addresses the Gate 0 research checkbox of the planned
`[Sky Seg] Evaluate 8th Wall Sky Effects migration (PoC /ar8)` epic. It does not
change runtime behavior._
