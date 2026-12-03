/**
 * NFT links (solid segments) and temporary-signal links (GPU-dashed paths) get separate
 * layers, and neither data array is rebuilt when only the zoom changes (no re-upload).
 */
import { renderHook } from '@testing-library/react';
import type { ProcessedToken } from '@/types/mapTypes';

jest.mock('@/components/features/NFTConnectionLines', () => ({
  createNFTConnectionLines: ({
    layerId,
    gradientSegments,
  }: {
    layerId: string;
    gradientSegments: unknown[];
  }) =>
    gradientSegments.length > 0
      ? {
          id: layerId,
          data: gradientSegments,
        }
      : null,
  createSignalConnectionPaths: ({ layerId, paths }: { layerId: string; paths: unknown[] }) =>
    paths.length > 0 ? { id: layerId, data: paths } : null,
}));
jest.mock('@/components/features/VisibilityRangeLayer', () => ({
  createVisibilityRangeLayer: () => null,
  createSmokeReachLayer: () => null,
}));

import { useMapLayers } from '../useMapLayers';

// NFTs of tree 5; a temporary signal carries the '0' placeholder treeId, as in
// signalToProcessedToken (and tree 0 is a real tree), plus the root of its chain
const token = (id: string, lng: number, parent?: string, root = '2') =>
  ({
    id,
    tokenId: id,
    treeId: id.startsWith('sig_') ? '0' : '5',
    ...(id.startsWith('sig_')
      ? { rootId: root, rootType: root.startsWith('sig_') ? 'signal' : 'nft' }
      : {}),
    numericLatitude: 35.68,
    numericLongitude: lng,
    numericColorIndex: 0,
    referringTo: parent
      ? [
          {
            id: `${id}->${parent}`,
            toToken: { id: parent, tokenId: parent },
            isInitialReference: true,
          },
        ]
      : [],
  }) as unknown as ProcessedToken;

const processedTokens = [
  token('1', 139.7),
  token('2', 139.71, '1'), // NFT → NFT: solid
  token('sig_a', 139.72, '2'), // signal → NFT: dashed
  token('sig_b', 139.73, 'sig_a'), // signal → signal, rooted at NFT 2: dashed
];

const layersAt = (currentZoom: number) => ({
  processedTokens,
  currentZoom,
  selectedTreeId: null,
  selectedTreeTokenIds: [],
  selectedToken: null,
  gpsPosition: null,
  weatherColorIndex: null,
});

type Layer = { id: string; data: unknown[] };
const byId = (layers: Layer[], id: string) => layers.find((l) => l.id === id)!;
const layersOf = (props: Parameters<typeof useMapLayers>[0]) =>
  renderHook(() => useMapLayers(props)).result.current.deckLayers as unknown as Layer[];

describe('useMapLayers — connection layers', () => {
  it('keeps both the NFT segments and the signal paths when only the zoom changes', () => {
    const { result, rerender } = renderHook((props) => useMapLayers(props), {
      initialProps: layersAt(14),
    });
    const before = result.current.deckLayers as unknown as Layer[];
    rerender(layersAt(15));
    const after = result.current.deckLayers as unknown as Layer[];

    expect(after.map((l) => l.id)).toEqual(['nft-connection-lines', 'signal-connection-lines']);
    expect(byId(after, 'nft-connection-lines').data).toBe(
      byId(before, 'nft-connection-lines').data,
    );
    expect(byId(after, 'signal-connection-lines').data).toBe(
      byId(before, 'signal-connection-lines').data,
    );
  });

  it("shows a signal's link with the tree its NFT end belongs to", () => {
    const { result } = renderHook(() =>
      useMapLayers({ ...layersAt(14), selectedTreeId: '5', selectedTreeTokenIds: ['1', '2'] }),
    );
    const ids = (result.current.deckLayers as unknown as Layer[]).map((l) => l.id);
    expect(ids).toEqual(['nft-connections-tree', 'signal-connection-lines-tree']);
  });

  it("shows a signal → signal link too, with the tree its chain's root NFT belongs to", () => {
    const all = layersOf(layersAt(14));
    const tree = layersOf({
      ...layersAt(14),
      selectedTreeId: '5',
      selectedTreeTokenIds: ['1', '2'],
    });
    expect(byId(tree, 'signal-connection-lines-tree').data).toHaveLength(
      byId(all, 'signal-connection-lines').data.length,
    );
  });

  it('never shows a chain rooted at a signal with any tree', () => {
    const selected = { selectedTreeId: '5', selectedTreeTokenIds: ['1', '2'] };
    const withoutChain = layersOf({ ...layersAt(14), ...selected });
    const withChain = layersOf({
      ...layersAt(14),
      ...selected,
      processedTokens: [
        ...processedTokens,
        token('sig_r', 139.74, undefined, 'sig_r'), // self-rooted
        token('sig_c', 139.75, 'sig_r', 'sig_r'),
      ],
    });
    expect(byId(withChain, 'signal-connection-lines-tree').data).toHaveLength(
      byId(withoutChain, 'signal-connection-lines-tree').data.length,
    );
  });

  it("does not show a signal's link with tree 0 just because of its placeholder treeId", () => {
    const { result } = renderHook(() =>
      useMapLayers({ ...layersAt(14), selectedTreeId: '0', selectedTreeTokenIds: ['9'] }),
    );
    expect(result.current.deckLayers).toHaveLength(0);
  });

  it('draws no links below zoom 10', () => {
    const { result } = renderHook(() => useMapLayers(layersAt(9)));
    expect(result.current.deckLayers).toHaveLength(0);
  });
});
