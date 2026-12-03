import { act, fireEvent, render, screen } from '@testing-library/react';
import { useReadContract } from 'wagmi';
import { MintSuccessDialog } from '../MintSuccessDialog';
import { createMockToken } from '@/test-utils/createMockToken';

// The real scene is R3F/WebGL; the dialog only needs its onComplete contract.
let completeAnimation: (() => void) | undefined;
jest.mock('next/dynamic', () => () => {
  const MockScene = ({ onComplete }: { onComplete?: () => void }) => {
    completeAnimation = onComplete;
    return <div data-testid="mint-animation" />;
  };
  return MockScene;
});
// The smoke background (Paper.js) is irrelevant here; next/dynamic is mocked above.
jest.mock('@/hooks/useNorosiDialogAnimation', () => ({
  useNorosiDialogAnimation: () => ({ shouldMountNorosi: false }),
}));

const addToast = jest.fn();
jest.mock('@/components/ui/Toast', () => ({ useToast: () => ({ addToast }) }));

const MINT_DATA = { latitude: 35.6789, longitude: 139.7671, colorIndex: 0, message: 'hi' };
const TOKEN = createMockToken({ treeIndex: '7', message: 'Hello' });
// A relay: `treeIndex` is only the pre-receipt guess.
const RELAY = createMockToken({
  treeIndex: '0',
  referringTo: [
    { id: 'ref', fromToken: { id: '1', tokenId: '1' }, toToken: { id: '2', tokenId: '2' } },
  ],
} as never);

function renderDialog(props: Partial<React.ComponentProps<typeof MintSuccessDialog>> = {}) {
  const onClose = jest.fn();
  const { unmount } = render(
    <MintSuccessDialog isOpen onClose={onClose} mintData={MINT_DATA} {...props} />,
  );
  return { onClose, unmount };
}

describe('MintSuccessDialog', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    completeAnimation = undefined;
    addToast.mockClear();
    // The relay test changes this mock's answer; start every test from the default.
    jest.mocked(useReadContract).mockReturnValue({ data: undefined, isLoading: false } as never);
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('auto-closes after the animation when there is no minted token (off-chain post)', () => {
    const { onClose } = renderDialog();
    act(() => completeAnimation?.());
    act(() => jest.advanceTimersByTime(1500));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('switches to the result card after the animation of an on-chain mint', () => {
    const { onClose } = renderDialog({ isOnChain: true, mintedToken: TOKEN });
    act(() => completeAnimation?.());
    act(() => jest.advanceTimersByTime(1500));

    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByTestId('mint-animation')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Your beacon is lit.' })).toBeInTheDocument();
    expect(screen.getByText('#007')).toBeInTheDocument();
    expect(screen.queryByText(/Minted on Polygon/)).not.toBeInTheDocument();

    const viewNft = screen.getByRole('link', { name: 'View your NFT' });
    expect(viewNft).toHaveAttribute('href', expect.stringContaining(`/item/`));
    expect(viewNft).toHaveAttribute('href', expect.stringContaining(TOKEN.tokenId));
    expect(viewNft).toHaveFocus();

    const scan = screen.getByRole('link', { name: 'Polygonscan' });
    expect(scan).toHaveAttribute('href', expect.stringMatching(/polygonscan\.com\/nft\/0x/));
    expect(scan).toHaveAttribute('target', '_blank');

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalled();
  });

  it("shows a relay's tree index from the chain; 0 (node behind) is re-read, not shown", () => {
    jest.mocked(useReadContract).mockReturnValue({ data: BigInt(0) } as never);
    const first = renderDialog({ isOnChain: true, mintedToken: RELAY });
    act(() => jest.advanceTimersByTime(15000));
    expect(screen.queryByText(/^#\d/)).not.toBeInTheDocument();
    expect(first.onClose).not.toHaveBeenCalled();
    const call = jest.mocked(useReadContract).mock.calls.at(-1)?.[0] as {
      functionName: string;
      query: { enabled: boolean; refetchInterval: (q: { state: { data: unknown } }) => unknown };
    };
    expect(call.functionName).toBe('tokenTreeIndex');
    expect(call.query.enabled).toBe(true);
    expect(call.query.refetchInterval({ state: { data: BigInt(0) } })).toBe(5_000);
    expect(call.query.refetchInterval({ state: { data: BigInt(3) } })).toBe(false);
    act(() => jest.advanceTimersByTime(31_000));
    expect(call.query.refetchInterval({ state: { data: BigInt(0) } })).toBe(false);
    first.unmount();

    jest.mocked(useReadContract).mockReturnValue({ data: BigInt(3) } as never);
    renderDialog({ isOnChain: true, mintedToken: RELAY });
    act(() => jest.advanceTimersByTime(15000));
    expect(screen.getByText('#003')).toBeInTheDocument();
  });

  it('shows the result card when the safety timer fires before the animation ends', () => {
    const { onClose } = renderDialog({ isOnChain: true, mintedToken: TOKEN });
    act(() => jest.advanceTimersByTime(15000));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: 'Your beacon is lit.' })).toBeInTheDocument();
  });

  describe('Share', () => {
    async function openResultAndShare() {
      renderDialog({ isOnChain: true, mintedToken: TOKEN });
      act(() => jest.advanceTimersByTime(15000));
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Share' }));
      });
    }

    afterEach(() => {
      // jsdom has neither API; tests add them per case.
      delete (navigator as { share?: unknown }).share;
      delete (navigator as { clipboard?: unknown }).clipboard;
    });

    it('opens the OS share sheet with the item page URL', async () => {
      const share = jest.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'share', { value: share, configurable: true });
      await openResultAndShare();
      expect(share).toHaveBeenCalledWith({
        url: expect.stringMatching(new RegExp(`^http.*/item/.*/${TOKEN.tokenId}$`)),
      });
      expect(addToast).not.toHaveBeenCalled();
    });

    it('stays quiet when the user cancels the share sheet', async () => {
      const share = jest.fn().mockRejectedValue(new DOMException('cancel', 'AbortError'));
      const writeText = jest.fn();
      Object.defineProperty(navigator, 'share', { value: share, configurable: true });
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
      await openResultAndShare();
      expect(writeText).not.toHaveBeenCalled();
      expect(addToast).not.toHaveBeenCalled();
    });

    it('stays quiet when the sheet is still open from a previous tap', async () => {
      const share = jest.fn().mockRejectedValue(new DOMException('busy', 'InvalidStateError'));
      const writeText = jest.fn();
      Object.defineProperty(navigator, 'share', { value: share, configurable: true });
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
      await openResultAndShare();
      expect(writeText).not.toHaveBeenCalled();
      expect(addToast).not.toHaveBeenCalled();
    });

    it('copies the URL and confirms with a toast when there is no share sheet', async () => {
      const writeText = jest.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
      await openResultAndShare();
      expect(writeText).toHaveBeenCalledWith(expect.stringContaining(TOKEN.tokenId));
      expect(addToast).toHaveBeenCalledWith({ type: 'success', message: 'Link copied' });
    });
  });
});
