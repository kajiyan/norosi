import { useState } from 'react';
import { SELECT_TOKEN_PARAM } from '@/lib/coordinateUrl';
import { decodeTokenIdCoordinates, isValidEncodedTokenId } from '@/lib/validation/encodedTokenId';
import type { URLCoordinates } from '@/hooks/useURLCoordinates';

/** The zoom the item / collection pages' map links open at. */
const LINK_ZOOM = 16;

interface LinkedToken {
  /** The token the URL selects (`?select=<tokenId>`), or null */
  tokenId: string | null;
  /** For `/?select=<tokenId>` (no coordinates in the URL): the token's own position, where
   *  the map opens unless an earlier mount's viewport is restored (MapComponent) */
  linkPosition: URLCoordinates | null;
  /** A link from the item / collection pages (`/@…?select=`): fly in from the Japan overview */
  flyIn: boolean;
}

/**
 * The NFT a URL's `?select=` names, as the canonical decimal tokenId the subgraph uses
 * (the validator accepts leading zeros), or null when it is not an NFT's tokenId (a
 * temporary signal's `sig_…` id, junk): a signal is selected by tapping it, never by URL
 * (#401: its treeId is a placeholder).
 */
function selectedTokenIdIn(search: string): string | null {
  const raw = new URLSearchParams(search).get(SELECT_TOKEN_PARAM);
  return raw && isValidEncodedTokenId(raw) ? BigInt(raw).toString() : null;
}

/**
 * The token a map URL selects, read once at mount:
 * - `/@lat,lng,zoomz?select=<tokenId>` — the item and collection pages' links: fly in
 *   from the Japan overview.
 * - `/?select=<tokenId>` — the map's own URL while a token is selected
 *   (useMapNavigation): the id encodes the position (quadrant·10^20 + |lat|·10^10 + |lon|),
 *   so the token's own position at zoom 16 is where the map opens when nothing is restored.
 * The parameter stays in the URL: it is the selection, and the map rewrites it as the
 * selection changes.
 *
 * Client-only (called from MapComponent, which is ssr:false).
 */
export function useLinkedToken(urlCoordinates: URLCoordinates | null): LinkedToken {
  const [linked] = useState<LinkedToken>(() => {
    const tokenId = selectedTokenIdIn(window.location.search);
    if (!tokenId) return { tokenId: null, linkPosition: null, flyIn: false };
    if (urlCoordinates) return { tokenId, linkPosition: null, flyIn: true };
    const position = decodeTokenIdCoordinates(tokenId);
    return {
      tokenId,
      linkPosition: position ? { ...position, zoom: LINK_ZOOM } : null,
      flyIn: false,
    };
  });
  return linked;
}
