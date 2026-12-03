# `public/vendor/8thwall/` — self-hosted 8th Wall engine (vendoring runbook)

Gate 0 RESOLVED → GO (2026-06-26). Chosen path: **self-host
`@8thwall/engine-binary` v1.0.0** + `8frame` + `@8thwall/xrextras`
(+ `@8thwall/landing-page` for the tap-to-start UI). See
[`../../ar8/README.md`](../../../ar8/README.md) for the full Gate 0 results and
license conditions.

This file is the **runbook + layout**. The engine artifacts (git-lfs) were
committed in the **stacked artifact PR** (feat/ar8-engine-vendor-poc / #256),
where the on-device Gate 1 + no-phone-home evidence is recorded. The self-hosted
PoC page from that PR (`public/ar8-poc/`) was removed in 2026-10 (tag
`ar8-poc-final`).

## Layout (one subdir per lib — the official self-host pattern)

Each library keeps its own `resources/` next to its script, so relative asset
loading (`xrextras.js` → `resources/…`, `xr.js` → `xr-slam.js`/`resources/…`
resolved from `document.currentScript.src`) works. **Do NOT flatten or rename the
`resources/` folders** (e.g. to `xrextras-resources/`) — `xrextras-loading` /
`xrextras-runtime-error` would 404 their images/fonts.

```text
public/vendor/8thwall/
├── 8frame-1.5.0.min.js   8frame-LICENSE      # 8th Wall's A-Frame fork (MIT)
├── xr/                          # @8thwall/engine-binary dist (PROPRIETARY) — COMPLETE, unmodified
│   ├── xr.js  xr-slam.js  xr-face.js
│   ├── resources/ (semantics/media workers, *.tflite models, dom-tablet *.glb, powered-by.svg)
│   └── LICENSE                  # XR Engine License Agreement
├── xrextras/  (xrextras.js + resources/ + LICENSE)         # MIT
└── landing-page/ (landing-page.js + resources/ + LICENSE)  # MIT
```

## License — what compliance actually requires

`@8thwall/engine-binary` is **proprietary** (XR Engine License Agreement, NOT
MIT). For self-hosting:

1. **Original form, COMPLETE & byte-for-byte.** Serve the **entire published
   `dist/`** exactly as published from `public/` (Next.js serves `public/`
   verbatim — no bundler transform). **Do NOT modify, re-minify, or DELETE files**
   (§1.1 grants distribution "solely in the original form distributed by Niantic
   Spatial"). Earlier drafts trimmed `xr-face.js` / face models / dom-tablet to
   save size — **don't**: ship the full `dist/` unless Niantic/legal confirms a
   subset is permitted.
2. **Attribution (web = source-visible).** Per 8thwall.org/docs/open-source, a
   **web** project is compliant when the unmodified files + LICENSE are publicly
   source-visible: the vendored `xr/xr.js` already begins with `"This product
includes the XR Engine software developed by Niantic Spatial, Inc. … All rights
reserved."` (visible via devtools) and `xr/LICENSE` is served publicly. A
   separate **visible in-experience** notice (about/credits/legal screen) is only
   **required for compiled/packaged apps** (native/bundled) — NOT for web. So
   `/ar8` needs **no attribution UI** (one is optional). Keep `xr/LICENSE`
   reachable at its vendored path.
3. Keep each lib's `LICENSE` next to its script (`xr/LICENSE`, `xrextras/LICENSE`,
   `landing-page/LICENSE`, and `8frame-LICENSE`).

`8frame` / `@8thwall/xrextras` / `@8thwall/landing-page` are MIT — keep their MIT
notices (the LICENSE files above). Full details:
`packages/frontend/THIRD_PARTY_NOTICES`.

## git-lfs (REQUIRED before adding artifacts; also in CI/deploy checkouts)

The artifacts are large (~30 MB, full dist). Install git-lfs and initialise it
**before** `git add`, or they commit as plain blobs. `.gitattributes` here
declares the lfs patterns (per-subdir). **CI/deploy checkouts must pull LFS**
(`actions/checkout` with `lfs: true`) or the published `public/` files are just
3-line pointers. This `lfs: true` is applied to the `actions/checkout` steps in
`.github/workflows/{ci,deploy-dev,deploy-prod}.yml` in the **artifact PR** (where
the LFS files actually land) — not in this docs/prep branch.

```bash
brew install git-lfs   # or: apt-get install git-lfs
git lfs install
```

## Vendoring steps (re-fetch / upgrade)

Run from the **repo root**. The fetch happens in a throwaway temp dir; files are
then copied into the repo checkout via an absolute path (`$ROOT`), and
`git add` runs from the repo root.

```bash
ROOT="$(git rev-parse --show-toplevel)"
V="$ROOT/packages/frontend/public/vendor/8thwall"
TMP="$(mktemp -d)"; ( cd "$TMP" \
  && npm pack @8thwall/engine-binary@1.0.0 @8thwall/xrextras@1.0.0 @8thwall/landing-page@1.0.0 \
  && for t in *.tgz; do d="${t%.tgz}"; mkdir -p "$d"; tar -xzf "$t" -C "$d" --strip-components=1; done )

# pin EXACT versions above (the Gate-0-validated set was engine-binary 1.0.0 /
# xrextras 1.0.0 / landing-page 1.0.0; `@1` could pull a newer 1.x with different
# chunk names). Clear any previous copy first so files removed upstream don't
# linger on upgrade:
rm -rf "$V/xr" "$V/xrextras" "$V/landing-page"
mkdir -p "$V/xr" "$V/xrextras" "$V/landing-page"
cp -R "$TMP"/*engine-binary*/dist/* "$V/xr/"          # COMPLETE dist (do not trim) — incl. LICENSE
cp -R "$TMP"/*xrextras*/dist/*      "$V/xrextras/"     # xrextras.js + resources/ + LICENSE
cp -R "$TMP"/*landing-page*/dist/*  "$V/landing-page/" # landing-page.js + resources/ + LICENSE
# 8frame (MIT): the verified file we ship (8frame-1.5.0.min.js, ~1.39 MB) is the
# one BUNDLED in the official aframe-sky-effects-example — copy it from there:
cp /path/to/aframe-sky-effects-example/external/scripts/8frame-1.5.0.min.js "$V/"
# (Upstream is github.com/8thwall/8frame [branch master]; its dist publishes
#  `aframe-v1.5.0.min.js`, NOT `8frame.min.js` — verify byte-equality if swapping.)
curl -fsSL https://raw.githubusercontent.com/8thwall/8frame/master/LICENSE -o "$V/8frame-LICENSE"
rm -rf "$TMP"

git -C "$ROOT" lfs install
git -C "$ROOT" add "$V" && git -C "$ROOT" lfs ls-files   # verify big files are lfs-tracked
```

## Wire-up (React `/ar8` — next)

In `src/components/features/ar8/ARView8.tsx`, inject the scripts in order
`8frame → xrextras → landing-page → xr.js`, then **wait for the engine's
`xrloaded` event (window.XR8 ready) BEFORE creating the `<a-scene>`** (with a
`window.XR8` polling safety-net). This is delivery-speed independent and is the
fix validated on the self-hosted PoC page (tag `ar8-poc-final`); the official example puts the scene
in the initial DOM and relies on a fast CDN, otherwise throwing
`Can't find variable: XR8` when self-hosted. Put the validated PoC's **full
component set** on the scene (otherwise the `landing-page` tap-to-start, loading,
runtime-error, and sky-coaching UIs never activate):
`<a-scene xrlayers xrextras-loading xrextras-runtime-error landing-page sky-coaching-overlay sky-recenter renderer="colorManagement: true">`
with `<a-entity xrlayerscene="name: sky">`.

**Flag.** Boot the engine only when **`NEXT_PUBLIC_AR_ENGINE === '8thwall'`** —
the SAME flag the Phase-7 ViewToggle uses to route to `/ar8` (see the
"Feature flag & rollback" section in `../../ar8/README.md`). Do **not** introduce
a second engine flag: one flag both routes to `/ar8` and boots the engine;
default/`onnx` → `/ar8` renders the placeholder (CI smoke stays green). COEP is
**not** required; add `connect-src 'blob:'` to the global policy in
`src/lib/security/cspPolicy.ts` only if the Report-Only console flags it (since
Issue #386 there is no route-scoped AR policy). Then run the on-device **Gate 1** (camera + sky
detect on iPhone Safari).
