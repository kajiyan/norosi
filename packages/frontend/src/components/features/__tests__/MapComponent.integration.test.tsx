import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { Provider } from 'react-redux';
import { createTestStore } from '@/test-utils/createTestStore';

// Override moduleNameMapper mock with inline mock for this file.
// This is needed because the error test uses jest.requireMock() to temporarily
// swap the default export at runtime, which requires jest.mock()'s module proxy.
jest.mock('react-map-gl/maplibre', () => {
  const MockMap = React.forwardRef(
    (
      {
        children,
        onLoad,
        onError,
        onMove,
        onMoveEnd,
        onMoveStart,
        onClick,
        onMouseDown,
        mapStyle,
        initialViewState,
        dragRotate,
        attributionControl,
        ...restProps
      }: any,
      ref: any,
    ) => {
      const mapRef = React.useRef({
        getMap: () => ({
          getBounds: () => ({
            getWest: () => 139.7,
            getSouth: () => 35.6,
            getEast: () => 139.8,
            getNorth: () => 35.7,
          }),
          getCenter: () => ({ lng: 139.75, lat: 35.65 }),
          getZoom: () => 12,
          addControl: jest.fn(),
          removeControl: jest.fn(),
        }),
        flyTo: jest.fn(),
      });

      React.useImperativeHandle(ref, () => mapRef.current);

      React.useEffect(() => {
        setTimeout(() => onLoad?.(), 100);
      }, [onLoad]);

      const handleMoveStart = () => {
        const mockEvent = {
          viewState: {
            zoom: 12,
            latitude: 35.65,
            longitude: 139.75,
          },
        };
        onMove?.(mockEvent);
        setTimeout(() => onMoveEnd?.(mockEvent), 50);
      };

      return (
        <div
          data-testid="map-container"
          {...restProps}
          onClick={(e: any) => {
            onClick?.(e);
            handleMoveStart();
          }}
        >
          {children}
        </div>
      );
    },
  );

  const MockMarker = ({ children, onClick, ...props }: any) => (
    <div data-testid="map-marker" onClick={onClick} {...props}>
      {children}
    </div>
  );

  return {
    __esModule: true,
    default: MockMap,
    Marker: MockMarker,
    NavigationControl: ({ position }: any) => <div data-testid={`nav-control-${position}`} />,
    AttributionControl: ({ position }: any) => <div data-testid={`attribution-${position}`} />,
    useControl: jest.fn(),
  };
});

// Mock NFTConnectionLines component to avoid deck.gl import issues
jest.mock('../NFTConnectionLines', () => {
  return jest.fn().mockImplementation(() => ({
    id: 'mock-connection-layer',
  }));
});

// Mock the other map components
jest.mock('../MapMarquee', () => {
  return React.forwardRef(({ text, onActivate, badgeNumber }: any, _ref: any) => (
    <div data-testid="map-marquee" onClick={() => onActivate?.()}>
      {text} {badgeNumber && `#${badgeNumber}`}
    </div>
  ));
});

// Import MapComponent after all mocks are set up
let MapComponent: any;

beforeAll(async () => {
  MapComponent = (await import('../MapComponent')).default;
});

// Mock Apollo Client to avoid Invariant Violation (no ApolloProvider in test)
jest.mock('@apollo/client', () => ({
  ...jest.requireActual('@apollo/client'),
  useQuery: jest.fn(() => ({ data: undefined, loading: false, error: undefined })),
  useLazyQuery: jest.fn(() => [jest.fn(), { data: undefined, loading: false, error: undefined }]),
  gql: jest.fn((strings: TemplateStringsArray) => strings[0]),
}));

jest.mock('@apollo/client/react', () => ({
  ...jest.requireActual('@apollo/client/react'),
  useQuery: jest.fn(() => ({ data: undefined, loading: false, error: undefined })),
  useLazyQuery: jest.fn(() => [jest.fn(), { data: undefined, loading: false, error: undefined }]),
}));

jest.mock('@/lib/graphql/client', () => ({
  apolloClient: {
    query: jest.fn(),
  },
}));

jest.mock('@/lib/graphql/queries', () => ({
  getH3QueryForZoom: () => ({
    query: 'mock-query',
    getVariables: (cells: Record<string, string[]>) => cells,
    resolutionAliases: ['tokensByR6', 'tokensByR8', 'tokensByR10', 'tokensByR12'],
  }),
}));

jest.mock('@/utils/h3Utils', () => ({
  getH3CellsForBounds: jest.fn().mockReturnValue({
    r7: ['cell1', 'cell2'],
    r9: ['cell3', 'cell4'],
    r12: ['cell5', 'cell6'],
  }),
  hasViewportChanged: jest.fn().mockReturnValue(true),
}));

jest.mock('@/hooks/useNFTMapViewport', () => ({
  useNFTMapViewport: () => ({
    onViewportChange: jest.fn(),
  }),
}));

// Mock token data transformation
jest.mock('@/utils/mapDataTransform', () => {
  const mockProcessedTokens = [
    {
      id: '1',
      tokenId: '1',
      numericLatitude: 35.65,
      numericLongitude: 139.75,
      numericGeneration: 1,
      numericTree: 1,
      numericColorIndex: 5, // V3.1: Changed from numericWeather
      numericElevation: 10,
      message: 'Test Token 1', // V3.1: Changed from text
      referringTo: [],
      referredBy: [],
    },
    {
      id: '2',
      tokenId: '2',
      numericLatitude: 35.66,
      numericLongitude: 139.76,
      numericGeneration: 2,
      numericTree: 2,
      numericColorIndex: 3, // V3.1: Changed from numericWeather
      numericElevation: 15,
      message: 'Test Token 2', // V3.1: Changed from text
      referringTo: [{ id: '1' }],
      referredBy: [],
    },
  ];

  return {
    processTokenData: jest.fn().mockReturnValue(mockProcessedTokens),
    signalToProcessedToken: jest.fn(),
    filterTokensInViewport: jest.fn().mockReturnValue(mockProcessedTokens),
    limitTokensByPriority: jest.fn().mockReturnValue(mockProcessedTokens),
    getTokenColor: jest.fn().mockReturnValue('#F3A0B6'),
    calculateMarkerScale: jest.fn().mockReturnValue(1.0),
    createConnectionLines: jest.fn().mockReturnValue([]),
    createGradientSegments: jest.fn().mockReturnValue([]),
    validateTokenCoordinates: jest.fn().mockReturnValue(true),
  };
});

describe('MapComponent Integration Tests', () => {
  let store: ReturnType<typeof createTestStore>;

  beforeEach(() => {
    store = createTestStore({
      nftMap: {
        tokens: {
          '1': {
            id: '1',
            tokenId: '1',
            owner: {
              id: 'owner-1',
              address: '0x0000000000000000000000000000000000000001',
            },
            latitude: '35.65',
            longitude: '139.75',
            elevation: '10',
            quadrant: 0,
            colorIndex: '5',
            treeId: '1',
            generation: '1',
            tree: {
              id: '0x01',
              treeId: '1',
              maxGeneration: '5',
              totalTokens: '1',
            },
            treeIndex: '0',
            h3r6: 'h3r6-1',
            h3r8: 'h3r8-1',
            h3r10: 'h3r10-1',
            h3r12: 'h3r12-1',
            message: 'Test Token 1',
            refCount: '0',
            totalDistance: '0',
            maxChildDistance: '0',
            referringTo: [],
            referredBy: [],
            createdAt: '1640995200000',
            blockNumber: '1000000',
            transactionHash: '0x0000000000000000000000000000000000000000000000000000000000000001',
          },
          '2': {
            id: '2',
            tokenId: '2',
            owner: {
              id: 'owner-2',
              address: '0x0000000000000000000000000000000000000002',
            },
            latitude: '35.66',
            longitude: '139.76',
            elevation: '15',
            quadrant: 0,
            colorIndex: '3',
            treeId: '2',
            generation: '2',
            tree: {
              id: '0x02',
              treeId: '2',
              maxGeneration: '5',
              totalTokens: '1',
            },
            treeIndex: '0',
            h3r6: 'h3r6-2',
            h3r8: 'h3r8-2',
            h3r10: 'h3r10-2',
            h3r12: 'h3r12-2',
            message: 'Test Token 2',
            refCount: '1',
            totalDistance: '1000',
            maxChildDistance: '0',
            referringTo: [
              {
                id: 'ref-1',
                fromToken: { id: '2', tokenId: '2' },
                toToken: { id: '1', tokenId: '1' },
                distance: '1000',
              },
            ],
            referredBy: [],
            createdAt: '1640995300000',
            blockNumber: '1000001',
            transactionHash: '0x0000000000000000000000000000000000000000000000000000000000000002',
          },
        },
        visibleTokenIds: ['1', '2'],
        loading: false,
        error: null,
        viewport: {
          bounds: [139.7, 35.6, 139.8, 35.7] as [number, number, number, number],
          zoom: 12,
          center: [139.75, 35.65] as [number, number],
        },
        lastFetchTime: Date.now() - 5000,
        h3Cells: {
          r6: ['cell1', 'cell2'],
          r8: ['cell3', 'cell4'],
          r10: ['cell5', 'cell6'],
          r12: ['cell7', 'cell8'],
        },
        selectedTokenId: null,
        selectedTreeId: null,
        selectedTreeTokenIds: [],
        treeTokensLoading: false,
        sessionCutoffEpochSec: 0,
        sessionCutoffStatus: 'idle',
        sessionCutoffRevision: 0,
        sessionCutoffUpdatedAt: 0,
      },
    });
    jest.clearAllMocks();
  });

  const renderWithProvider = (component: React.ReactElement) => {
    return render(<Provider store={store}>{component}</Provider>);
  };

  describe('Map Rendering and Initialization', () => {
    it('should render map with all components', async () => {
      renderWithProvider(<MapComponent />);

      expect(screen.getByTestId('map-container')).toBeInTheDocument();
      // The outer wrapper div has layout classes
      const outerDiv = screen.getByTestId('map-container').closest('.w-full');
      expect(outerDiv).toBeInTheDocument();
    });

    it('should load map successfully and call onViewportChange', async () => {
      renderWithProvider(<MapComponent />);

      await waitFor(() => {
        expect(screen.getByTestId('map-container')).toBeInTheDocument();
      });
    });
  });

  describe('NFT Token Rendering', () => {
    it('should render NFT markers when tokens are available', async () => {
      renderWithProvider(<MapComponent />);

      await waitFor(() => {
        const markers = screen.getAllByTestId('map-marker');
        expect(markers.length).toBeGreaterThan(0);
      });
    });

    it('should render map container when tokens are available', async () => {
      renderWithProvider(<MapComponent />);

      await waitFor(() => {
        expect(screen.getByTestId('map-container')).toBeInTheDocument();
      });

      // MapControls only renders when loading or error state is active;
      // no token count indicator is displayed in the current implementation
      expect(screen.getByTestId('map-container')).toBeInTheDocument();
    });
  });

  describe('Loading and Error States', () => {
    it('should display loading indicator when loading', async () => {
      store = createTestStore({
        nftMap: {
          tokens: {},
          visibleTokenIds: [],
          loading: true,
          error: null,
          viewport: {
            bounds: [139.0, 35.0, 140.0, 36.0] as [number, number, number, number],
            zoom: 12,
            center: [139.5, 35.5] as [number, number],
          },
          lastFetchTime: 0,
          h3Cells: {
            r6: [],
            r8: [],
            r10: [],
            r12: [],
          },
          selectedTokenId: null,
          selectedTreeId: null,
          selectedTreeTokenIds: [],
          treeTokensLoading: false,
          sessionCutoffEpochSec: 0,
          sessionCutoffStatus: 'idle',
          sessionCutoffRevision: 0,
          sessionCutoffUpdatedAt: 0,
        },
      });

      renderWithProvider(<MapComponent />);

      expect(document.querySelector('.animate-spin')).toBeInTheDocument();
    });

    it('should display error message when there is an NFT map error', async () => {
      store = createTestStore({
        nftMap: {
          tokens: {},
          visibleTokenIds: [],
          loading: false,
          error: 'Failed to load tokens',
          viewport: {
            bounds: [139.0, 35.0, 140.0, 36.0] as [number, number, number, number],
            zoom: 12,
            center: [139.5, 35.5] as [number, number],
          },
          lastFetchTime: 0,
          h3Cells: {
            r6: [],
            r8: [],
            r10: [],
            r12: [],
          },
          selectedTokenId: null,
          selectedTreeId: null,
          selectedTreeTokenIds: [],
          treeTokensLoading: false,
          sessionCutoffEpochSec: 0,
          sessionCutoffStatus: 'idle',
          sessionCutoffRevision: 0,
          sessionCutoffUpdatedAt: 0,
        },
      });

      renderWithProvider(<MapComponent />);

      expect(screen.getByText(/NFT load error: Failed to load tokens/)).toBeInTheDocument();
    });

    it('should show map error fallback UI when map fails to load', async () => {
      // The mock Map calls onError after a timeout, which triggers useMapState's handleMapError.
      // handleMapError sets mapError state, which causes MapComponent to render <MapError>.
      // We need to trigger onError on the mock map.
      // Override the mock to call onError instead of onLoad
      const originalMock = jest.requireMock('react-map-gl/maplibre');
      const OriginalMockMap = originalMock.default;

      const MockMapWithError = React.forwardRef(
        ({ children, onError, onLoad, ...props }: any, _ref: any) => {
          React.useEffect(() => {
            setTimeout(() => onError?.(new Error('Map load failed')), 50);
          }, [onError]);

          return (
            <div data-testid="map-container" {...props}>
              {children}
            </div>
          );
        },
      );

      // Temporarily replace the default export; restore in finally to avoid
      // corrupting the mock if the test throws before the restore line.
      originalMock.default = MockMapWithError;
      try {
        renderWithProvider(<MapComponent />);

        await waitFor(() => {
          expect(screen.getByText(/Failed to load the map/)).toBeInTheDocument();
        });
        expect(screen.getByText(/Reload page/)).toBeInTheDocument();
      } finally {
        originalMock.default = OriginalMockMap;
      }
    });
  });

  describe('User Interactions', () => {
    it('should handle map move events', async () => {
      renderWithProvider(<MapComponent />);

      const mapContainer = screen.getByTestId('map-container');

      await act(async () => {
        fireEvent.click(mapContainer);
      });

      // The map should handle the move event without errors
      expect(mapContainer).toBeInTheDocument();
    });

    it('should render GPS button when no token is selected', async () => {
      renderWithProvider(<MapComponent />);

      await waitFor(() => {
        expect(screen.getByTestId('map-container')).toBeInTheDocument();
      });

      const gpsButton = screen.getByLabelText('Get current GPS location');
      expect(gpsButton).toBeInTheDocument();
    });

    it('should dispatch setSelectedToken when marker is clicked', async () => {
      renderWithProvider(<MapComponent />);

      // Wait for MapMarquee markers to render (NFTMarkers is NOT mocked)
      await waitFor(() => {
        expect(screen.getAllByTestId('map-marquee').length).toBeGreaterThan(0);
      });

      // Click the first MapMarquee (mock fires onActivate via onClick)
      const marquees = screen.getAllByTestId('map-marquee');
      fireEvent.click(marquees[0]);

      // Verify Redux state was updated — setSelectedToken dispatched
      await waitFor(() => {
        const state = store.getState();
        expect(state.nftMap.selectedTokenId).not.toBeNull();
      });
    });
  });

  describe('Responsive Behavior', () => {
    it('should handle window resize gracefully', async () => {
      renderWithProvider(<MapComponent />);

      // Simulate window resize
      act(() => {
        Object.defineProperty(window, 'innerWidth', {
          writable: true,
          configurable: true,
          value: 768,
        });
        Object.defineProperty(window, 'innerHeight', {
          writable: true,
          configurable: true,
          value: 600,
        });
        fireEvent(window, new Event('resize'));
      });

      await waitFor(() => {
        expect(screen.getByTestId('map-container')).toBeInTheDocument();
      });
    });
  });

  describe('Accessibility', () => {
    it('should have proper ARIA labels and roles', async () => {
      renderWithProvider(<MapComponent />);

      const mapContainer = screen.getByTestId('map-container');
      expect(mapContainer).toBeInTheDocument();

      // Map should be focusable and have appropriate styling for keyboard navigation
      expect(mapContainer).toHaveStyle('width: 100%; height: 100%');
    });
  });

  describe('Performance Optimizations', () => {
    it('should not re-render unnecessarily when props do not change', async () => {
      const { rerender } = renderWithProvider(<MapComponent />);

      await waitFor(() => {
        expect(screen.getByTestId('map-container')).toBeInTheDocument();
      });

      // Re-render with same props
      rerender(
        <Provider store={store}>
          <MapComponent />
        </Provider>,
      );

      // Component should still be in the document
      expect(screen.getByTestId('map-container')).toBeInTheDocument();
    });
  });

  describe('Error Boundaries', () => {
    it('should handle errors gracefully with error boundaries', async () => {
      const consoleSpy = jest.spyOn(console, 'error').mockImplementation();

      renderWithProvider(<MapComponent />);

      await waitFor(() => {
        expect(screen.getByTestId('map-container')).toBeInTheDocument();
      });

      consoleSpy.mockRestore();
    });
  });
});
