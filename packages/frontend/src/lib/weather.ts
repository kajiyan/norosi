import 'server-only';
import { toWmoCode, type WmoCode } from './weather/weatherCodes';
import { fetchOpenMeteo } from './openMeteoFetch';

type CacheEntry = { wmoCode: WmoCode; at: number };

// An answer for the same ~2 km cell (keyFor) is reused for 5 minutes on this server instance,
// so the display lookup (/api/weather) and a mint soon after it (/api/signature) ask Open-Meteo
// once, and the form shows the weather the mint records. A mint may therefore record the answer
// given for another point in the cell up to 5 minutes earlier: at the edge of a model grid cell
// (several km wide) or across a 15-minute / hourly step, that can be the neighbouring value,
// which is within the model's own resolution. Keying by the cell also means the server holds
// only a rounded position, not the point, and an entry is dropped once it is 5 minutes old (at
// the next lookup on this instance). Elevation, which the DEM resolves to metres, is not cached
// (src/lib/elevation).
export const cache = new Map<string, CacheEntry>();
const TTL_MS = 5 * 60 * 1000; // 5 minutes

function keyFor(lat: number, lon: number) {
  // Round to 0.02° (about 2 km) so nearby points share an entry
  const rLat = Math.round(lat * 50) / 50;
  const rLon = Math.round(lon * 50) / 50;
  return `${rLat},${rLon}`;
}

/** The answer for this point's cell from the last 5 minutes, if any. */
export function freshOpenMeteoCode(lat: number, lon: number): WmoCode | undefined {
  const now = Date.now();
  // Nothing reads an older entry, so none is kept (the Map stays a handful of entries).
  for (const [key, entry] of cache) if (now - entry.at >= TTL_MS) cache.delete(key);
  return cache.get(keyFor(lat, lon))?.wmoCode;
}

/** Asks Open-Meteo (callers read freshOpenMeteoCode first) and keeps the answer for 5 minutes. */
export async function fetchOpenMeteoCode(
  lat: number,
  lon: number,
  signal?: AbortSignal,
): Promise<WmoCode> {
  const now = Date.now();

  const url = new URL('https://api.open-meteo.com/v1/forecast');
  url.searchParams.set('latitude', String(lat));
  url.searchParams.set('longitude', String(lon));
  url.searchParams.set('current', 'weather_code');
  url.searchParams.set('forecast_days', '1');

  const res = await fetchOpenMeteo(url, signal);
  if (!res.ok) throw new Error(`Open-Meteo error: ${res.status}`);
  const data = await res.json();
  // toWmoCode validates the external boundary value (rejects missing / non-integer codes).
  const wmoCode = toWmoCode(data?.current?.weather_code);
  cache.set(keyFor(lat, lon), { wmoCode, at: now });
  return wmoCode;
}
