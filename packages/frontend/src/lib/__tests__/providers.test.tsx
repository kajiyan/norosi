import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { WagmiProvider } from 'wagmi';
import { Providers } from '../providers';

// wagmi is globally mocked via moduleNameMapper → src/__mocks__/wagmi.ts
// (WagmiProvider is a jest.fn there, so we can assert the props it receives.)

// Mock @tanstack/react-query
jest.mock('@tanstack/react-query', () => ({
  QueryClient: jest.fn(),
  QueryClientProvider: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

// Mock @rainbow-me/rainbowkit
jest.mock('@rainbow-me/rainbowkit', () => ({
  RainbowKitProvider: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

// Mock react-redux
jest.mock('react-redux', () => ({
  Provider: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  useDispatch: jest.fn(() => jest.fn()),
  useSelector: jest.fn(() => ({})),
}));

// Mock store
jest.mock('../store', () => ({
  store: {},
}));

// Mock wagmi config
jest.mock('../wagmi', () => ({
  config: {},
}));

describe('プロバイダー', () => {
  it('子要素が正しくレンダリングされる', () => {
    render(
      <Providers>
        <div data-testid="test-child">Test Content</div>
      </Providers>,
    );

    const testChild = screen.getByTestId('test-child');
    expect(testChild).toBeInTheDocument();
    expect(testChild).toHaveTextContent('Test Content');
  });

  it('子要素が必要な全てのプロバイダーでラップされる', () => {
    const { container } = render(
      <Providers>
        <div>Child Component</div>
      </Providers>,
    );

    // Check that the component renders without errors
    expect(container.firstChild).toBeInTheDocument();
  });
});

// Issue #171: the regression was a wrong `reconnectOnMount` prop on WagmiProvider.
// Guard the exact wiring: A (staging) → false; normal / C → true (jsdom host = localhost).
describe('reconnectOnMount wiring (#171)', () => {
  const mockWagmiProvider = WagmiProvider as unknown as jest.Mock;
  const original = window.location.href;

  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    window.history.replaceState({}, '', '/');
  });
  afterEach(() => {
    window.history.replaceState({}, '', original);
  });

  const renderProviders = () =>
    render(
      <Providers>
        <div />
      </Providers>,
    );

  it('passes reconnectOnMount=true by default (normal app keeps native reconnect)', () => {
    renderProviders();
    expect(mockWagmiProvider.mock.calls[0][0].reconnectOnMount).toBe(true);
  });

  it('passes reconnectOnMount=false for ?cond=A (condition A stays unconnected)', () => {
    window.history.replaceState({}, '', '/?cond=A');
    renderProviders();
    expect(mockWagmiProvider.mock.calls[0][0].reconnectOnMount).toBe(false);
  });

  it('passes reconnectOnMount=true for ?cond=C', () => {
    window.history.replaceState({}, '', '/?cond=C');
    renderProviders();
    expect(mockWagmiProvider.mock.calls[0][0].reconnectOnMount).toBe(true);
  });
});
