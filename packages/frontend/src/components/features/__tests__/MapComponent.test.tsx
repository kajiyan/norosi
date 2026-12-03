import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { Provider } from 'react-redux';
import { createTestStore } from '@/test-utils/createTestStore';
import MapComponent from '../MapComponent';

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

// Mock component dependencies
jest.mock('../NFTConnectionLines', () => () => null);
jest.mock('../MapMarquee', () => ({ text }: any) => <div data-testid="map-marquee">{text}</div>);

jest.mock('@/hooks/useNFTMapViewport', () => ({
  useNFTMapViewport: () => ({
    onViewportChange: jest.fn(),
  }),
}));

jest.mock('@/utils/mapDataTransform', () => ({
  processTokenData: jest.fn().mockReturnValue([]),
  signalToProcessedToken: jest.fn(),
  filterTokensInViewport: jest.fn().mockReturnValue([]),
  limitTokensByPriority: jest.fn().mockReturnValue([]),
  getTokenColor: jest.fn().mockReturnValue('#F3A0B6'),
  calculateMarkerScale: jest.fn().mockReturnValue(1.0),
  createConnectionLines: jest.fn().mockReturnValue([]),
  createGradientSegments: jest.fn().mockReturnValue([]),
  validateTokenCoordinates: jest.fn().mockReturnValue(true),
}));

describe('MapComponent', () => {
  let store: ReturnType<typeof createTestStore>;

  beforeEach(() => {
    jest.clearAllMocks();
    store = createTestStore();
  });

  const renderWithProvider = (component: React.ReactElement) => {
    return render(<Provider store={store}>{component}</Provider>);
  };

  it('should render map container', () => {
    renderWithProvider(<MapComponent />);
    expect(screen.getByTestId('map-container')).toBeInTheDocument();
  });

  it('should render map within an outer container', () => {
    renderWithProvider(<MapComponent />);
    const mapContainer = screen.getByTestId('map-container');
    // The outer wrapper div should have layout classes
    const outerDiv = mapContainer.closest('.w-full');
    expect(outerDiv).toBeInTheDocument();
  });

  it('should handle map load successfully', async () => {
    renderWithProvider(<MapComponent />);

    await waitFor(() => {
      expect(screen.getByTestId('map-container')).toBeInTheDocument();
    });

    // After successful load, no error UI should be present
    expect(screen.queryByText(/Failed to load the map/)).not.toBeInTheDocument();
  });
});
