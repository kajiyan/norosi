/**
 * z-index for DOM-based map markers rendered inside the MapLibre map container.
 *
 * Scope is intentionally limited to `.maplibregl-marker` siblings. Bundled
 * maplibre-gl CSS only declares `.maplibregl-map { position: relative;
 * overflow: hidden }`, so the map element does NOT form a stacking context on
 * its own. To prevent these values from competing with sibling overlays
 * (`MapControls` z-50, `NFTDetailPanel` z-20, etc.) or the page-level UI
 * tokens in `globals.css` (`--z-modal-backdrop` / `--z-modal` / `--z-toast`),
 * the `<Map>` element in `MapComponent.tsx` sets `isolation: isolate`. Keep
 * that style in place — without it, `USER_LOCATION` can paint over UI
 * overlays.
 *
 * Keep tiers strictly ordered; `USER_LOCATION` must stay above every NFT tier
 * so the GPS marker is never hidden behind NFT markers or their rotated
 * `MapMarquee` badges.
 */
export const MAP_MARKER_Z_INDEX = {
  /** Ambient signal markers (`sig_*`) — sit behind regular NFTs. */
  SIGNAL_AMBIENT: 1,
  /** Default NFT marker tier. */
  NFT_DEFAULT: 10,
  /** Signal markers minted within the last 5s — surfaced above defaults. */
  NFT_JUST_POSTED: 15,
  /** GPS current-location marker. Must remain on top of every NFT tier. */
  USER_LOCATION: 1000,
} as const;

export type MapMarkerZIndex = (typeof MAP_MARKER_Z_INDEX)[keyof typeof MAP_MARKER_Z_INDEX];
