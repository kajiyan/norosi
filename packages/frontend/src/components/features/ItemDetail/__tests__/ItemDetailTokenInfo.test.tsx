import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ItemDetailTokenInfo } from '../ItemDetailTokenInfo';
import { useMetaMaskNftImport } from '@/hooks/useMetaMaskNftImport';
import type { ActiveNftReference } from '@/lib/chain/activeNftReference';

/* eslint-disable no-var */
var mockAddToast: jest.Mock;
/* eslint-enable no-var */
jest.mock('@/components/ui/Toast', () => ({
  useToast: () => ({ addToast: mockAddToast }),
}));
jest.mock('@/hooks/useMetaMaskNftImport');

const mockUseImport = useMetaMaskNftImport as jest.MockedFunction<typeof useMetaMaskNftImport>;

const REF: ActiveNftReference = {
  chainId: 80002,
  hexChainId: '0x13882',
  chainSlug: 'amoy',
  chainLabel: 'Polygon Amoy',
  contractAddress: '0xE6039D476D85098A61Fc7aB60aB78439852C5B83',
  tokenId: '356789000139770000',
};
const TRUNCATED = '0xE603...5B83';

const setImport = (overrides: Partial<ReturnType<typeof useMetaMaskNftImport>> = {}) => {
  mockUseImport.mockReturnValue({
    isAvailable: false,
    isAdding: false,
    addNft: jest.fn(),
    ...overrides,
  });
};

/** Install a clipboard stub (jsdom has none); returns its writeText mock. */
const stubClipboard = (writeText: jest.Mock | undefined) => {
  Object.defineProperty(window.navigator, 'clipboard', {
    value: writeText ? { writeText } : undefined,
    configurable: true,
  });
  return writeText;
};

beforeEach(() => {
  jest.clearAllMocks();
  mockAddToast = jest.fn();
  setImport();
});

afterEach(() => {
  // Remove the instance-level stub so the prototype getter (if any) returns.
  delete (window.navigator as unknown as Record<string, unknown>).clipboard;
});

describe('ItemDetailTokenInfo: display', () => {
  it('shows the truncated address, keeps the full value for assistive tech, and the full tokenId', () => {
    render(<ItemDetailTokenInfo reference={REF} />);
    expect(screen.getByText(TRUNCATED)).toBeInTheDocument();
    expect(screen.getByText(REF.contractAddress)).toBeInTheDocument(); // sr-only span
    expect(screen.getByText(REF.tokenId)).toBeInTheDocument();
  });

  it('has accessible names on both copy buttons', () => {
    render(<ItemDetailTokenInfo reference={REF} />);
    expect(screen.getByRole('button', { name: 'Copy contract address' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy token ID' })).toBeInTheDocument();
  });
});

describe('ItemDetailTokenInfo: copy', () => {
  it('copies the FULL contract address and toasts success', async () => {
    const writeText = stubClipboard(jest.fn().mockResolvedValue(undefined));
    render(<ItemDetailTokenInfo reference={REF} />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy contract address' }));
    await waitFor(() =>
      expect(mockAddToast).toHaveBeenCalledWith({
        type: 'success',
        message: 'Contract address copied.',
      }),
    );
    expect(writeText).toHaveBeenCalledWith(REF.contractAddress);
  });

  it('copies the canonical decimal token id and toasts success', async () => {
    const writeText = stubClipboard(jest.fn().mockResolvedValue(undefined));
    render(<ItemDetailTokenInfo reference={REF} />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy token ID' }));
    await waitFor(() =>
      expect(mockAddToast).toHaveBeenCalledWith({ type: 'success', message: 'Token ID copied.' }),
    );
    expect(writeText).toHaveBeenCalledWith(REF.tokenId);
  });

  it('missing Clipboard API → error toast + the FULL address is revealed for manual selection', async () => {
    stubClipboard(undefined);
    render(<ItemDetailTokenInfo reference={REF} />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy contract address' }));
    await waitFor(() =>
      expect(mockAddToast).toHaveBeenCalledWith({
        type: 'error',
        message: expect.stringContaining('copy it manually'),
      }),
    );
    // Truncated display is replaced by the selectable full value.
    expect(screen.queryByText(TRUNCATED)).not.toBeInTheDocument();
    expect(screen.getByText(REF.contractAddress)).toBeVisible();
  });

  it('writeText rejection → error toast + full address revealed', async () => {
    stubClipboard(jest.fn().mockRejectedValue(new Error('denied')));
    render(<ItemDetailTokenInfo reference={REF} />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy contract address' }));
    await waitFor(() =>
      expect(mockAddToast).toHaveBeenCalledWith({
        type: 'error',
        message: expect.stringContaining('copy it manually'),
      }),
    );
    expect(screen.queryByText(TRUNCATED)).not.toBeInTheDocument();
    expect(screen.getByText(REF.contractAddress)).toBeVisible();
  });
});

describe('ItemDetailTokenInfo: Add to MetaMask button', () => {
  it('is absent when the hook reports unavailable', () => {
    setImport({ isAvailable: false });
    render(<ItemDetailTokenInfo reference={REF} />);
    expect(screen.queryByRole('button', { name: /Add to MetaMask/ })).not.toBeInTheDocument();
  });

  it('renders and delegates the click to addNft when available', () => {
    const addNft = jest.fn();
    setImport({ isAvailable: true, addNft });
    render(<ItemDetailTokenInfo reference={REF} />);
    fireEvent.click(screen.getByRole('button', { name: /Add to MetaMask/ }));
    expect(addNft).toHaveBeenCalledTimes(1);
  });

  it('is disabled while adding', () => {
    setImport({ isAvailable: true, isAdding: true });
    render(<ItemDetailTokenInfo reference={REF} />);
    expect(screen.getByRole('button', { name: /Add to MetaMask/ })).toBeDisabled();
  });
});
