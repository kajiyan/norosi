import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import '@testing-library/jest-dom';
import { useAccount } from 'wagmi';
import { MetaMaskHandoffCard } from '../MetaMaskHandoffCard';
import {
  METAMASK_HANDOFF_TIMING,
  __resetMetaMaskHandoffForTests,
  getMetaMaskHandoffSnapshot,
  openMetaMaskDeeplink,
} from '@/lib/wallet/metaMaskHandoff';

const LINK = 'metamask://connect?channelId=abc&comm=socket&t=d&v=2';
const { HINT_DELAY_MS } = METAMASK_HANDOFF_TIMING;

let consoleError: jest.SpyInstance;

const dropLaunch = () => {
  act(() => {
    openMetaMaskDeeplink(LINK);
    jest.advanceTimersByTime(HINT_DELAY_MS);
  });
};

beforeEach(() => {
  jest.useFakeTimers();
  __resetMetaMaskHandoffForTests();
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  (useAccount as jest.Mock).mockReturnValue({ isConnected: false });
  // jsdom reports the metamask:// navigation as "Not implemented: navigation" (see the store test).
  consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  consoleError.mockRestore();
  jest.useRealTimers();
});

describe('MetaMaskHandoffCard', () => {
  it('待ち時間までは何も描画せず、過ぎたら案内と 2 つのボタン。再送でも出たまま、閉じるで消える', () => {
    render(<MetaMaskHandoffCard />);
    expect(screen.queryByTestId('metamask-handoff-card')).not.toBeInTheDocument();

    act(() => {
      openMetaMaskDeeplink(LINK);
    });
    expect(screen.queryByTestId('metamask-handoff-card')).not.toBeInTheDocument(); // checking

    act(() => {
      jest.advanceTimersByTime(HINT_DELAY_MS);
    });
    const card = screen.getByTestId('metamask-handoff-card');
    expect(card).toHaveTextContent('Approve in MetaMask.');
    // Radix' modal dialog turns pointer events off on <body>; the card turns its own back on.
    expect(card).toHaveClass('pointer-events-auto');
    // Only the sentence is live; the buttons are not inside the live region.
    expect(screen.getByRole('status')).not.toContainElement(
      screen.getByTestId('metamask-handoff-open'),
    );

    fireEvent.click(screen.getByTestId('metamask-handoff-open'));
    expect(getMetaMaskHandoffSnapshot()).toEqual({
      link: LINK,
      shown: true,
      request: 0,
      hidden: false,
    });
    expect(screen.getByTestId('metamask-handoff-card')).toBeInTheDocument();

    // Close hides the card but keeps the request's entry (a retry can bring it back).
    fireEvent.click(screen.getByTestId('metamask-handoff-close'));
    expect(screen.queryByTestId('metamask-handoff-card')).not.toBeInTheDocument();
    expect(getMetaMaskHandoffSnapshot()).toEqual({
      link: LINK,
      shown: true,
      request: 0,
      hidden: true,
    });
  });

  it('接続が成立したら（eth_requestAccounts の答え）カードを消す', () => {
    const { rerender } = render(<MetaMaskHandoffCard />);
    dropLaunch();
    expect(screen.getByTestId('metamask-handoff-card')).toBeInTheDocument();

    (useAccount as jest.Mock).mockReturnValue({ isConnected: true });
    rerender(<MetaMaskHandoffCard />);
    expect(screen.queryByTestId('metamask-handoff-card')).not.toBeInTheDocument();
  });

  it('ページが隠れただけでは消えない（要求はまだ MetaMask に残っている）', () => {
    render(<MetaMaskHandoffCard />);
    dropLaunch();
    act(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(screen.getByTestId('metamask-handoff-card')).toBeInTheDocument();
  });
});
