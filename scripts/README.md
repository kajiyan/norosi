# Scripts Directory

Repo-level guard scripts. CI (`.github/workflows/ci.yml`) and the deploy workflows run them; each file
starts with a comment that explains what it checks.

| Script                              | When it runs                        | What it checks                                                                                                                                                                                   |
| ----------------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `check-next-start.mjs`              | CI, after `pnpm frontend:build`     | Boots the production build and renders a few pages, so request-time failures (proxy, next-intl config, missing messages) are caught before merge; also fails if a `[locale]` page became static. |
| `check-proxy-artifact.mjs`          | CI, after the OpenNext build        | The Next proxy (`src/proxy.ts`) is in the build and in the OpenNext server function SST deploys.                                                                                                 |
| `og-fonts/check-embedded-fonts.mjs` | CI, before the build                | The committed OG font payload (`packages/frontend/src/lib/og/fonts.embedded.json`) is well-formed and matches the pinned hashes.                                                                 |
| `og-fonts/check-build-artifact.mjs` | CI and deploy, after the build      | The lazily imported font payload landed in the built server bundle (`.next/server` and `.open-next`).                                                                                            |
| `og-fonts/build-embedded-fonts.mjs` | Manually, when the font set changes | Regenerates the OG font payload (Issue #184). Not part of CI or the build.                                                                                                                       |

Run any of them from the repository root, e.g. `node scripts/check-next-start.mjs`.
