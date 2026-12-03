import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import meta from './fonts.meta.json';

// Verified Noto name-table family (fontTools nameID 1, both weights). The OG SVG
// declares its body/label text as `system-ui,-apple-system,…,Arial`, none of which
// exist on the AL2023 Lambda; resvg resolves those unknown families to this
// `defaultFontFamily`, so it MUST match a loaded face. See fonts/SOURCES.md.
export const NOTO_FAMILY: string = meta.NOTO_FAMILY;

// resvg-js 2.6.2 (native) has no fontBuffers API — it needs real files on disk.
// Lambda's only writable FS is /tmp; warm invocations reuse what a cold start wrote.
const FONT_DIR = join(tmpdir(), 'norosi-og-fonts');

type EmbeddedFont = { name: string; base64: string };

let cached: Promise<string[]> | null = null;

const sha256 = (buf: Buffer): string => createHash('sha256').update(buf).digest('hex');

async function materialize(): Promise<string[]> {
  // Lazy-load the ~12 MB base64 payload ONLY here (cache-miss render path), so an
  // S3 cache-hit cold start never pays the JSON parse (Issue #184). Dynamic import
  // keeps the payload in the module graph → bundler-agnostic, always bundled.
  const embedded = ((await import('./fonts.embedded.json')).default ?? []) as EmbeddedFont[];
  mkdirSync(FONT_DIR, { recursive: true });

  const paths: string[] = [];
  for (const entry of meta.fonts) {
    const dest = join(FONT_DIR, entry.name);

    // Reuse an existing /tmp file only if it matches the pinned bytes EXACTLY
    // (sha256 + length) — guards against a torn/stale write from a prior cold start.
    if (existsSync(dest)) {
      const existing = readFileSync(dest);
      if (existing.length === entry.byteLength && sha256(existing) === entry.sha256) {
        paths.push(dest);
        continue;
      }
    }

    const src = embedded.find((f) => f.name === entry.name);
    if (!src) throw new Error(`[og-fonts] missing from fonts.embedded.json: ${entry.name}`);
    const buf = Buffer.from(src.base64, 'base64');
    if (buf.length !== entry.byteLength || sha256(buf) !== entry.sha256) {
      throw new Error(
        `[og-fonts] embedded bytes corrupt for ${entry.name} (sha256/length mismatch)`,
      );
    }

    // Atomic: write to a pid-scoped temp then rename, so a killed cold start can
    // never leave a truncated font that a later invocation would silently reuse.
    const tmp = `${dest}.${process.pid}.tmp`;
    writeFileSync(tmp, buf);
    renameSync(tmp, dest);
    paths.push(dest);
  }

  if (process.env.NODE_ENV !== 'test') {
    console.log(`[og-fonts] materialized ${paths.length} fonts to ${FONT_DIR}`);
  }
  return paths;
}

/**
 * Resolve the bundled OG fonts to absolute /tmp paths, materializing them once
 * per cold start. Throws (→ route 500 + CloudWatch) rather than silently rendering
 * tofu if the embedded payload is missing/corrupt.
 */
export function ensureOgFonts(): Promise<string[]> {
  if (!cached) {
    cached = materialize().catch((err) => {
      cached = null; // let a later request retry a transient failure
      throw err;
    });
  }
  return cached;
}

/**
 * Font options for the OG `Resvg` render — shared by production and the smoke test
 * so the two cannot drift. `loadSystemFonts:false` removes the cold-start font scan
 * (Issue #184); the bundled Noto JP + Norosi faces cover CJK messages, Latin labels,
 * and the `.i` logo glyphs deterministically.
 */
export async function getOgFontOptions(): Promise<{
  loadSystemFonts: false;
  fontFiles: string[];
  defaultFontFamily: string;
}> {
  return {
    loadSystemFonts: false,
    fontFiles: await ensureOgFonts(),
    defaultFontFamily: NOTO_FAMILY,
  };
}
