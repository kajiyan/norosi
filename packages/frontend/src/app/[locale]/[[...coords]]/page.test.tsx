import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import Home from './page';

// Mock Next.js navigation
jest.mock('next/navigation', () => ({
  useRouter: jest.fn(() => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() })),
  usePathname: jest.fn(() => '/'),
  useSearchParams: jest.fn(() => new URLSearchParams()),
}));

// Mock Next.js dynamic imports
jest.mock('next/dynamic', () => {
  return jest.fn(() => {
    const DynamicComponent = () => <div data-testid="dynamic-component" />;
    DynamicComponent.displayName = 'DynamicComponent';
    return DynamicComponent;
  });
});

// Mock react-redux
jest.mock('react-redux', () => ({
  useSelector: jest.fn((selector: (state: unknown) => unknown) => {
    // Return 'map' for selectViewMode, defaults for others
    if (selector.name === 'selectViewMode' || String(selector).includes('viewMode')) {
      return 'map';
    }
    return undefined;
  }),
  useDispatch: jest.fn(() => jest.fn()),
  Provider: ({ children }: { children: React.ReactNode }) => children,
}));

// Mock hooks
const mockUseDeviceOrientationSupport = jest.fn(() => false);
jest.mock('@/hooks/useDeviceOrientationSupport', () => ({
  useDeviceOrientationSupport: () => mockUseDeviceOrientationSupport(),
}));

jest.mock('@/hooks/useURLCoordinates', () => ({
  useURLCoordinates: jest.fn(() => null),
}));

// Mock UI components
jest.mock('@/components/features/DateTimeStrip', () => ({
  DateTimeStrip: () => <div data-testid="datetime-strip" />,
}));

jest.mock('@/components/features/ViewToggle', () => ({
  __esModule: true,
  default: () => <div data-testid="view-toggle" />,
}));

describe('Norosi NFT ホームページ', () => {
  it('メインコンテナがレンダリングされる', () => {
    const { container } = render(<Home />);
    const main = container.querySelector('main');
    expect(main).toBeInTheDocument();
  });

  it('情報ボタンが表示される', () => {
    render(<Home />);
    const infoButton = screen.getByLabelText('Show information');
    expect(infoButton).toBeInTheDocument();
  });

  it('DateTimeStripが表示される', () => {
    render(<Home />);
    expect(screen.getByTestId('datetime-strip')).toBeInTheDocument();
  });

  it('情報ボタンは norosi:open-info を送るだけで、ダイアログは ClientLayout（InfoDialogHost）が持つ', async () => {
    const onOpenInfo = jest.fn();
    window.addEventListener('norosi:open-info', onOpenInfo);
    render(<Home />);
    await userEvent.click(screen.getByRole('button', { name: 'Show information' }));
    window.removeEventListener('norosi:open-info', onOpenInfo);
    expect(onOpenInfo).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('orientation support が true のとき ViewToggle が表示される (iOS 修正 / issue #54)', () => {
    mockUseDeviceOrientationSupport.mockReturnValueOnce(true);
    render(<Home />);
    expect(screen.getByTestId('view-toggle')).toBeInTheDocument();
  });

  it('orientation support が false のとき ViewToggle は表示されない (desktop without IMU)', () => {
    mockUseDeviceOrientationSupport.mockReturnValueOnce(false);
    render(<Home />);
    expect(screen.queryByTestId('view-toggle')).not.toBeInTheDocument();
  });

  // Issue #100: Cross-boundary new-mint intent consume. Gated on
  // useAccount().status so we don't open NewMintModal mid-reconnect (which
  // would silently route the user's mint into the off-chain Light path).
});
