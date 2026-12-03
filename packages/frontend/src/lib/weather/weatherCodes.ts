/**
 * WMO weather-code ↔ internal weather-condition mapping (pure, no `server-only`).
 *
 * Split out of `../weather` (which is `server-only`) so tests can exercise the
 * REAL mapper via `jest.requireActual` without pulling in the server-only guard.
 *
 * Two distinct value spaces, kept apart by the type system:
 * - `WmoCode`   — a raw value received at the Open-Meteo response boundary, produced
 *   only via {@link toWmoCode}, which enforces "safe integer" (nothing more). The
 *   documented Open-Meteo set is 0..99 sparse, but any unmapped safe integer is
 *   accepted and falls back to Partly Cloudy (2) in {@link mapWmoToConditionId}.
 * - `WeatherColorIndex` (0..12) — the internal weather-condition id used on-chain
 *   and in the UI (reused from `@/config/gpsConfig`; the mapper never emits 13).
 * - `MintColorIndex` (0..13) — the value space actually signed / returned: a
 *   `WeatherColorIndex` plus `13`, "no weather recorded" (`FALLBACK_COLOR_INDEX` in `@/lib/weatherTokens`).
 *
 * The brand on `WmoCode` prevents feeding an internal id back into the mapper
 * (which would silently re-map, e.g. internal `5` → WMO `5` → unknown → 2). Raw
 * numbers and internal ids are therefore NOT interchangeable at compile time.
 */
import type { WeatherColorIndex } from '@/config/gpsConfig';

declare const wmoCodeBrand: unique symbol;

/** A safe integer from the Open-Meteo boundary. Construct only via {@link toWmoCode}. */
export type WmoCode = number & { readonly [wmoCodeBrand]: true };

/** Value space of a signed / returned colorIndex: weather condition 0..12, or 13 = no weather recorded. */
export type MintColorIndex = WeatherColorIndex | 13;

/**
 * Safe residual for unknown WMO codes and out-of-range values (Partly Cloudy). The client's observer
 * range uses it too when weather is unknown (`calculateObserverVisibility`), so both sides
 * assume the same sky.
 */
export const DEFAULT_CONDITION: WeatherColorIndex = 2;

/**
 * Complete Open-Meteo `weather_code` set → weather condition id (0..12).
 *
 * `Readonly<Partial<Record<number, WeatherColorIndex>>>` on the LHS is deliberate:
 * `as const satisfies` constrains every VALUE to 0..12 (it does NOT assert the key
 * set is exactly the official 29 codes, nor forbid extra keys — unlisted/unknown
 * codes simply fall through to the default), while the `Partial<Record<number, …>>`
 * annotation restores a `number` index signature so `TABLE[rawWmo]` is
 * `WeatherColorIndex | undefined` (avoids TS7053 and models the missing-key case).
 * `Object.freeze` blocks runtime mutation.
 */
const WMO_TO_CONDITION: Readonly<Partial<Record<number, WeatherColorIndex>>> = Object.freeze({
  // Clear / cloud cover
  0: 0,
  1: 1,
  2: 2,
  3: 3,
  // Fog
  45: 12,
  48: 12,
  // Drizzle (incl. freezing drizzle)
  51: 4,
  53: 4,
  55: 4,
  56: 4,
  57: 4,
  // Rain / rain showers (light)
  61: 5,
  80: 5,
  // Rain / rain showers (moderate)
  63: 6,
  81: 6,
  // Freezing rain
  66: 7,
  67: 7,
  // Rain / rain showers (heavy)
  65: 8,
  82: 8,
  // Thunderstorm
  95: 9,
  // Heavy thunderstorm (#423). WMO defines 96/99 as "with hail", but Open-Meteo reports them
  // with hail only from models that forecast hail (DWD ICON, UKMO). Models that derive the code
  // themselves return 96 for a strong thunderstorm (WeatherCode.swift `thunderstormStrong`), and
  // the docs now list 97 "Heavy thunderstorm" for them (not in the source yet as of 2026-11):
  // https://open-meteo.com/en/docs#weather_variable_documentation
  // Without 97 here it would be signed as Partly Cloudy.
  96: 10,
  97: 10,
  99: 10,
  // Snow / snow showers
  71: 11,
  73: 11,
  75: 11,
  77: 11,
  85: 11,
  86: 11,
} as const satisfies Record<number, WeatherColorIndex>);

/**
 * Brand a raw Open-Meteo response value as a {@link WmoCode}.
 * Argument is `unknown` because it comes from an external JSON boundary.
 * Rejects anything that is not a safe integer (NaN, ±Infinity, floats, non-numbers).
 */
export function toWmoCode(v: unknown): WmoCode {
  if (typeof v !== 'number' || !Number.isSafeInteger(v)) {
    // Do NOT embed the raw external value: this message is logged by callers
    // (WeatherService), and an anomalous Open-Meteo body could bloat or
    // newline-inject the log. `typeof` is a bounded, safe descriptor.
    throw new Error(`invalid WMO code: expected a safe integer, got ${typeof v}`);
  }
  return v as WmoCode;
}

/** Map a raw {@link WmoCode} to a weather condition id (0..12). Unknown codes → Partly Cloudy (2). */
export function mapWmoToConditionId(raw: WmoCode): WeatherColorIndex {
  return WMO_TO_CONDITION[raw] ?? DEFAULT_CONDITION;
}

/** Runtime guard for the signed/returned value space (integer 0..13). */
export function isMintColorIndex(v: unknown): v is MintColorIndex {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 13;
}

/**
 * Coerce an untyped value into a {@link MintColorIndex}, dropping anything out of
 * range to the safe residual (Partly Cloudy). Named `coerce…` to signal it silently
 * replaces invalid input — callers log the coercion.
 */
export function coerceMintColorIndex(v: unknown): MintColorIndex {
  return isMintColorIndex(v) ? v : DEFAULT_CONDITION;
}
