'use client';

/**
 * Phase 5b (data) — SYNTHETIC test variant of the data bridge (NEXT_PUBLIC_AR8_NFT_SYNTHETIC=1),
 * rendered by ARView8 instead of `Ar8NftBridge` so the per-NFT render + billboard +
 * multi-Norosi path is verifiable on-device where no real NFTs are nearby.
 *
 * It does NOT call `useNearbyNFTs` (no subgraph/Apollo fetch) and does NOT seed
 * `nftMap.tokens` — inserting fake records would pollute the persisted token cache
 * (IndexedDB + visibleTokenIds) and leak into `/ar` and the map (Codex). So this is a
 * RENDER-only fixture; tap → `NFTDetailPanel` is verified with a REAL nearby NFT (which is
 * in the store via the fetch path), not the fixture. It reads the GPS origin from Redux
 * (seeded by the placement's watch) and fans a handful of synthetic NearbyNFTs around it
 * with varied colour (colorIndex → gradient), height (smokeReach → 50–500 m), message, and
 * bearing.
 */

import { useEffect, useRef } from 'react';
import { useSelector } from 'react-redux';

import { GPS_CONFIG } from '@/config/gpsConfig';
import { type NearbyNFT } from '@/hooks/useNearbyNFTs';
import { selectGpsPosition } from '@/lib/slices/sensorSlice';

import type { Ar8NftBridgeProps } from './Ar8NftBridge';

const METERS_PER_DEG_LAT = 111320;

/** Synthetic nearby NFTs around (lat, lon) — varied bearings, colours, heights, messages. */
function makeSyntheticNfts(lat: number, lon: number): NearbyNFT[] {
  const degPerM = 1 / METERS_PER_DEG_LAT;
  const cosLat = Math.cos((lat * Math.PI) / 180) || 1;
  const specs = [
    { dN: 40, dE: 0, colorIndex: 0, smokeReach: 9000, message: 'のろし' },
    { dN: 0, dE: 30, colorIndex: 3, smokeReach: 2000, message: 'NOROSI' },
    { dN: -50, dE: 0, colorIndex: 8, smokeReach: 12000, message: '狼煙' },
    { dN: 0, dE: -35, colorIndex: 11, smokeReach: 600, message: 'test' },
    { dN: 25, dE: 25, colorIndex: 5, smokeReach: 5000, message: 'のろし ・ NOROSI' },
  ];
  return specs.map((s, i) => ({
    tokenId: `synthetic-${i}`,
    entityId: `synthetic-${i}`,
    latitude: lat + s.dN * degPerM,
    longitude: lon + (s.dE * degPerM) / cosLat,
    elevation: 0,
    colorIndex: s.colorIndex,
    message: s.message,
    distance: Math.hypot(s.dN, s.dE),
    createdAt: 0,
    firstReferenceAt: null,
    smokeReach: s.smokeReach,
  }));
}

export default function Ar8NftBridgeSynthetic({ onNfts }: Ar8NftBridgeProps) {
  const gpsPosition = useSelector(selectGpsPosition);
  const emittedRef = useRef(false);

  useEffect(() => {
    if (!gpsPosition || emittedRef.current) return;
    // Freeze only on a LIVE fix — the one the placement's watch just accepted and locked as
    // its origin — NOT a stale value a prior view may have left in Redux. Freezing on an old
    // value would generate the fixture around old coordinates while the placement projects
    // from its fresh origin, placing the synthetic NFTs far away / off-screen (Codex). A fix
    // older than MAX_WATCH_AGE_MS is treated as stale; wait for the fresh one.
    if (Date.now() - gpsPosition.timestamp > GPS_CONFIG.MAX_WATCH_AGE_MS) return;
    emittedRef.current = true;
    // Emit ONCE, so the fixture's coordinates are stable. Re-deriving them on every GPS
    // jitter would move each synthetic Norosi, changing its placement nftKey (which includes
    // lon/lat) and rebuilding the entity — churning material disposal (a WebGL "deleted
    // program" error under the shared engine GL context) and wasting work. Real NFTs have
    // fixed coordinates and don't churn; the fixture must match.
    onNfts(makeSyntheticNfts(gpsPosition.latitude, gpsPosition.longitude));
  }, [gpsPosition, onNfts]);

  return null;
}
