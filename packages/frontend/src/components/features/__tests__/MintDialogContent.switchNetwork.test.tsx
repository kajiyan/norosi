/**
 * Content-level (prop-driven) tests for the wrong-network "Switch network" state
 * of MintDialogContent / RelayMintDialogContent. The chainId/lock logic lives in
 * the wrappers + useTargetChainSwitch — here we only verify the button reacts to
 * showSwitchNetwork / isSwitching / isSubmitting exactly as specified.
 */
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';

jest.mock('@/hooks', () => ({
  useEffectiveWeatherColorIndex: () => 1,
  useNorosiDialogAnimation: () => ({
    shouldMountNorosi: false,
    isNorosiVisible: false,
    isColorReady: false,
    gradientColors: [],
  }),
  useNorosiScrollAnimation: () => ({
    norosiRef: { current: null },
    isNorosi2DReady: false,
    hasInitialPosition: false,
    hasAnimated: false,
    setInitialPosition: jest.fn(),
    startAnimation: jest.fn(),
    reset: jest.fn(),
    handleNorosi2DReady: jest.fn(),
  }),
}));
jest.mock('@/components/features/Norosi2D/Norosi2D', () => ({ Norosi2D: () => null }));

import { MintDialogContent } from '../MintDialogContent';
import { RelayMintDialogContent } from '../RelayMintDialogContent';
import sensorReducer from '@/lib/slices/sensorSlice';

const readyStore = () => {
  const store = configureStore({ reducer: { sensor: sensorReducer } });
  store.dispatch({
    type: 'sensor/fetchCurrentLocation/fulfilled',
    payload: { latitude: 35, longitude: 139, accuracy: 10, timestamp: 1720000000000 },
    meta: { requestId: 'r1', arg: undefined, requestStatus: 'fulfilled' },
  } as never);
  return store;
};

const mintBase = {
  isOpen: true,
  onClose: jest.fn(),
  text: 'hi',
  onTextChange: jest.fn(),
  onSubmit: jest.fn(),
  canSubmit: true,
  isSubmitting: false,
  isWalletConnected: true,
  showSwitchNetwork: false,
  onSwitchNetwork: jest.fn(),
  isSwitching: false,
};

const relayBase = {
  isOpen: true,
  onClose: jest.fn(),
  text: 'hi',
  onTextChange: jest.fn(),
  onSubmit: jest.fn(),
  canSubmit: true,
  isSubmitting: false,
  isOnChain: true,
  refTokenId: '123',
  parentColorIndex: 1,
  newColorIndex: 2,
  parentRefCount: 0,
  showSwitchNetwork: false,
  onSwitchNetwork: jest.fn(),
  isSwitching: false,
};

const renderMint = (props: Partial<typeof mintBase>) =>
  render(
    <Provider store={readyStore()}>
      <MintDialogContent {...mintBase} {...props} />
    </Provider>,
  );

const renderRelay = (props: Partial<typeof relayBase>) =>
  render(
    <Provider store={readyStore()}>
      <RelayMintDialogContent {...relayBase} {...props} />
    </Provider>,
  );

beforeEach(() => jest.clearAllMocks());

describe('MintDialogContent — Switch network', () => {
  it('showSwitchNetwork で主ボタンが "Switch network" になり、クリックで onSwitchNetwork が発火（onSubmit は呼ばない）', () => {
    const onSwitchNetwork = jest.fn();
    const onSubmit = jest.fn();
    renderMint({ showSwitchNetwork: true, onSwitchNetwork, onSubmit });

    const btn = screen.getByRole('button', { name: 'Switch network' });
    fireEvent.click(btn);
    expect(onSwitchNetwork).toHaveBeenCalledTimes(1);
    expect(onSubmit).not.toHaveBeenCalled();
    // 切替は位置情報と無関係なので aria-describedby を外す
    expect(btn).not.toHaveAttribute('aria-describedby');
  });

  it('canSubmit=false でも Switch network は押せる（メッセージ未確定でも切替可能）', () => {
    const onSwitchNetwork = jest.fn();
    renderMint({ showSwitchNetwork: true, canSubmit: false, onSwitchNetwork });

    const btn = screen.getByRole('button', { name: 'Switch network' });
    expect(btn).toBeEnabled();
    fireEvent.click(btn);
    expect(onSwitchNetwork).toHaveBeenCalledTimes(1);
  });

  it('isSwitching 中は Switch network が disabled / aria-busy', () => {
    renderMint({ showSwitchNetwork: true, isSwitching: true });
    const btn = screen.getByRole('button', { name: 'Switch network' });
    expect(btn).toBeDisabled();
    expect(btn).toHaveAttribute('aria-busy', 'true');
  });

  it('送信中は切替表示より優先: isSubmitting なら "Mint" のまま（Switch network を出さない）', () => {
    renderMint({ showSwitchNetwork: true, isSubmitting: true });
    expect(screen.queryByRole('button', { name: 'Switch network' })).not.toBeInTheDocument();
    const mintBtn = screen.getByRole('button', { name: 'Mint' });
    expect(mintBtn).toHaveAttribute('aria-busy', 'true');
    // 通常送信ボタンには位置情報 aria-describedby が残る
    expect(mintBtn).toHaveAttribute('aria-describedby', 'mint-location-status');
  });
});

describe('RelayMintDialogContent — Switch network', () => {
  it('showSwitchNetwork で "Switch network" 表示・クリックで onSwitchNetwork', () => {
    const onSwitchNetwork = jest.fn();
    const onSubmit = jest.fn();
    renderRelay({ showSwitchNetwork: true, onSwitchNetwork, onSubmit });

    const btn = screen.getByRole('button', { name: 'Switch network' });
    fireEvent.click(btn);
    expect(onSwitchNetwork).toHaveBeenCalledTimes(1);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(btn).not.toHaveAttribute('aria-describedby');
  });

  it('送信中優先: isSubmitting なら "Mint to Relay" のまま', () => {
    renderRelay({ showSwitchNetwork: true, isSubmitting: true });
    expect(screen.queryByRole('button', { name: 'Switch network' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Mint to Relay' })).toBeInTheDocument();
  });
});
