/**
 * Mint / Relay ダイアログの a11y テスト (Issue #214)
 *
 * 実 MintDialogContent / RelayMintDialogContent を直接レンダーし（isSubmitting は
 * plain prop）、以下を検証する:
 * - textarea のアクセシブルネーム ("Message") と、instruction への aria-describedby 解決
 * - 送信中に textarea が disabled になり、live region が固定ロック文言を通知する
 * - ウォレット状態が変化しても文言が不変・同一ノード（誤再通知の防止）
 * - 送信中も LocationStatus の DOM が変化しない（二重発火の限定検証）
 *
 * 既存の *.iosSubmit モーダルテストは両ダイアログを stub するため、実 textarea /
 * useId / MintSubmitStatus の検証にはこのファイルで直接レンダーする。
 */
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { NextIntlClientProvider } from 'next-intl';
import { clientMessages } from '@/i18n/messages';

// アニメーション系フックは stub（RAF/timer 不要）。Norosi2D は描画しない。
jest.mock('@/hooks', () => ({
  useEffectiveWeatherColorIndex: () => 1,
  usePrefersReducedMotion: () => false,
  useNorosiDialogAnimation: () => ({
    shouldMountNorosi: false,
    isNorosiVisible: false,
    isColorReady: false,
    gradientColors: [],
  }),
}));
jest.mock('@/components/features/Norosi2D/Norosi2D', () => ({ Norosi2D: () => null }));

import { MintDialogContent } from '../MintDialogContent';
import { RelayMintDialogContent } from '../RelayMintDialogContent';
import { SUBMIT_LOCK_MESSAGE } from '../MintSubmitStatus';
import {
  PRIVACY_DISCLOSURE_ONCHAIN,
  PRIVACY_DISCLOSURE_OFFCHAIN,
} from '@/lib/constants/mintPrivacyDisclosure';
import sensorReducer from '@/lib/slices/sensorSlice';

type SensorStore = ReturnType<typeof makeReadyStore>;

// selectLocationUiStatus を 'ready' にする（gate は locationFetchStatus === 'succeeded';
// updateGpsPosition 単独では ready にならない）。
const applyFulfilled = (store: SensorStore) => {
  store.dispatch({
    type: 'sensor/fetchCurrentLocation/fulfilled',
    payload: { latitude: 35, longitude: 139, accuracy: 10, timestamp: 1720000000000 },
    meta: { requestId: 'r1', arg: undefined, requestStatus: 'fulfilled' },
  } as never);
};

const makeReadyStore = () => configureStore({ reducer: { sensor: sensorReducer } });

const readyStore = () => {
  const store = makeReadyStore();
  applyFulfilled(store);
  return store;
};

const textarea = () => document.querySelector('.genkouyoushi__textarea') as HTMLTextAreaElement;
const submitStatus = () => screen.getByTestId('mint-submit-status');
const privacyDisclosure = () => screen.getByTestId('mint-privacy-disclosure');

describe('MintDialogContent a11y (Issue #214)', () => {
  const baseProps = {
    isOpen: true,
    onClose: jest.fn(),
    text: '',
    onTextChange: jest.fn(),
    onSubmit: jest.fn(),
    canSubmit: true,
    isSubmitting: false,
    isWalletConnected: true,
    showSwitchNetwork: false,
    onSwitchNetwork: jest.fn(),
    isSwitching: false,
  };

  it('textarea にアクセシブルネームと instruction 説明が結び付く', () => {
    render(
      <Provider store={readyStore()}>
        <MintDialogContent {...baseProps} />
      </Provider>,
    );
    const el = textarea();
    expect(el).toHaveAccessibleName('Message');

    const id = el.getAttribute('aria-describedby');
    expect(id).not.toBeNull();
    expect(document.getElementById(id!)).toHaveTextContent(/You're about to/);
    expect(el).toHaveAccessibleDescription(/You're about to/);
  });

  it('送信中は textarea が disabled になり、live region がロックを通知する', () => {
    const store = readyStore();
    const { rerender } = render(
      <Provider store={store}>
        <MintDialogContent {...baseProps} isSubmitting={false} />
      </Provider>,
    );
    expect(submitStatus()).toBeEmptyDOMElement();

    rerender(
      <Provider store={store}>
        <MintDialogContent {...baseProps} isSubmitting />
      </Provider>,
    );
    expect(textarea()).toBeDisabled();
    expect(submitStatus()).toHaveTextContent(SUBMIT_LOCK_MESSAGE);
  });

  it('送信中に isWalletConnected が変化しても文言は不変・同一ノード（誤再通知を防ぐ）', () => {
    const store = readyStore();
    const { rerender } = render(
      <Provider store={store}>
        <MintDialogContent {...baseProps} isSubmitting isWalletConnected />
      </Provider>,
    );
    const before = submitStatus();
    expect(before).toHaveTextContent(SUBMIT_LOCK_MESSAGE);
    expect(before).not.toHaveTextContent(/transaction|Minting/);

    rerender(
      <Provider store={store}>
        <MintDialogContent {...baseProps} isSubmitting isWalletConnected={false} />
      </Provider>,
    );
    const after = submitStatus();
    expect(after).toBe(before);
    expect(after).toHaveTextContent(SUBMIT_LOCK_MESSAGE);
  });

  it('送信中も LocationStatus の DOM は変化しない（二重発火の限定検証）', () => {
    const store = readyStore();
    const { rerender } = render(
      <Provider store={store}>
        <MintDialogContent {...baseProps} isSubmitting={false} />
      </Provider>,
    );
    const loc = screen.getByTestId('location-status');
    expect(loc).toHaveAttribute('data-ready', 'true');
    const locText = loc.textContent;

    rerender(
      <Provider store={store}>
        <MintDialogContent {...baseProps} isSubmitting />
      </Provider>,
    );
    const locAfter = screen.getByTestId('location-status');
    expect(locAfter).toBe(loc);
    expect(locAfter).toHaveAttribute('data-ready', 'true');
    expect(locAfter.textContent).toBe(locText);
  });

  it('privacy 開示: isWalletConnected で on-chain / off-chain を出し分ける (#312)', () => {
    const store = readyStore();
    const { rerender } = render(
      <Provider store={store}>
        <MintDialogContent {...baseProps} isWalletConnected />
      </Provider>,
    );
    expect(privacyDisclosure()).toHaveTextContent(PRIVACY_DISCLOSURE_ONCHAIN);
    expect(screen.getByTestId('mint-gas-note')).toHaveTextContent(
      'A small gas fee in POL applies.',
    );

    rerender(
      <Provider store={store}>
        <MintDialogContent {...baseProps} isWalletConnected={false} />
      </Provider>,
    );
    expect(privacyDisclosure()).toHaveTextContent(PRIVACY_DISCLOSURE_OFFCHAIN);
    expect(screen.queryByTestId('mint-gas-note')).not.toBeInTheDocument();
  });

  it('privacy 開示の中に /privacy への "Read the Privacy Policy" リンクを含む (#156)', () => {
    render(
      <Provider store={readyStore()}>
        <MintDialogContent {...baseProps} />
      </Provider>,
    );
    const link = screen.getByRole('link', { name: 'Read the Privacy Policy' });
    expect(link).toHaveAttribute('href', '/en/privacy');
    expect(privacyDisclosure()).toContainElement(link);
  });

  it('privacy リンクは新しいタブで開き、ダイアログと下書きを残す（onClose を呼ばない）', () => {
    // /privacy にはダイアログへ戻る導線が無い。同じタブで開くと下書きが消えるため、新しいタブで開く。
    const onClose = jest.fn();
    render(
      <Provider store={readyStore()}>
        <MintDialogContent {...baseProps} onClose={onClose} />
      </Provider>,
    );
    const link = screen.getByRole('link', { name: 'Read the Privacy Policy' });
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).not.toHaveAttribute('aria-disabled');
    // preventDefault されない = ブラウザが新しいタブで開く
    expect(fireEvent.click(link)).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('送信中は privacy リンクの遷移をブロックし onClose も呼ばない（backdrop/Escape と同一不変条件）', () => {
    const onClose = jest.fn();
    render(
      <Provider store={readyStore()}>
        <MintDialogContent {...baseProps} onClose={onClose} isSubmitting />
      </Provider>,
    );
    const link = screen.getByRole('link', { name: 'Read the Privacy Policy' });
    // Button.tsx の disabled アンカー慣行（aria-disabled）に合わせる
    expect(link).toHaveAttribute('aria-disabled', 'true');
    const notPrevented = fireEvent.click(link);
    // fireEvent は preventDefault されると false を返す = 遷移がキャンセルされた
    expect(notPrevented).toBe(false);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('日本語: ラベル・開示文・ロケール付きのプライバシーリンク', () => {
    render(
      <NextIntlClientProvider locale="ja" messages={clientMessages('ja')}>
        <Provider store={readyStore()}>
          <MintDialogContent {...baseProps} isWalletConnected={false} />
        </Provider>
      </NextIntlClientProvider>,
    );
    expect(screen.getByRole('button', { name: 'のろしを上げる' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'やめる' })).toBeInTheDocument();
    expect(textarea()).toHaveAccessibleName('ことば');
    expect(privacyDisclosure()).toHaveTextContent('24時間以内に自動で表示されなくなります。');
    const link = screen.getByRole('link', { name: 'プライバシーポリシー' });
    expect(link).toHaveAttribute('href', '/privacy');
    expect(privacyDisclosure()).toContainElement(link);
  });
});

describe('RelayMintDialogContent a11y (Issue #214)', () => {
  const baseProps = {
    isOpen: true,
    onClose: jest.fn(),
    text: '',
    onTextChange: jest.fn(),
    onSubmit: jest.fn(),
    canSubmit: true,
    isSubmitting: false,
    isOnChain: true,
    refTokenId: '123',
    parentToken: null,
    parentColorIndex: 1,
    newColorIndex: 2,
    parentRefCount: 0,
    showSwitchNetwork: false,
    onSwitchNetwork: jest.fn(),
    isSwitching: false,
  };

  it('日本語: 消えるのろしからのリレーは内部 ID を出さず、NFT からのリレーは #ID を出す', () => {
    const renderJa = (refTokenId: string) =>
      render(
        <NextIntlClientProvider locale="ja" messages={clientMessages('ja')}>
          <Provider store={readyStore()}>
            <RelayMintDialogContent {...baseProps} isOnChain={false} refTokenId={refTokenId} />
          </Provider>
        </NextIntlClientProvider>,
      );
    const { unmount } = renderJa('sig_1760262149000_a1b2c3d4e5f6');
    expect(screen.getByText('消えるのろしからリレー')).toBeInTheDocument();
    expect(screen.queryByText(/sig_/)).not.toBeInTheDocument();
    unmount();
    renderJa('123');
    expect(screen.getByText(/からリレー$/)).toHaveTextContent('#123からリレー');
  });

  it('textarea にアクセシブルネームと instruction 説明が結び付く', () => {
    render(
      <Provider store={readyStore()}>
        <RelayMintDialogContent {...baseProps} />
      </Provider>,
    );
    const el = textarea();
    expect(el).toHaveAccessibleName('Message');

    const id = el.getAttribute('aria-describedby');
    expect(id).not.toBeNull();
    expect(document.getElementById(id!)).toHaveTextContent(/relay a signal/i);
    expect(el).toHaveAccessibleDescription(/relay a signal/i);
  });

  it('送信中は disabled + 同一の固定文言（transaction / on-chain を含まない）', () => {
    const store = readyStore();
    const { rerender } = render(
      <Provider store={store}>
        <RelayMintDialogContent {...baseProps} isSubmitting={false} />
      </Provider>,
    );
    expect(submitStatus()).toBeEmptyDOMElement();

    rerender(
      <Provider store={store}>
        <RelayMintDialogContent {...baseProps} isSubmitting />
      </Provider>,
    );
    expect(textarea()).toBeDisabled();
    const node = submitStatus();
    expect(node).toHaveTextContent(SUBMIT_LOCK_MESSAGE);
    expect(node).not.toHaveTextContent(/transaction|on-chain/i);
  });

  it('privacy 開示: isOnChain で on-chain / off-chain を出し分ける (#312 回帰ガード)', () => {
    const store = readyStore();
    const { rerender } = render(
      <Provider store={store}>
        <RelayMintDialogContent {...baseProps} isOnChain />
      </Provider>,
    );
    expect(privacyDisclosure()).toHaveTextContent(PRIVACY_DISCLOSURE_ONCHAIN);
    expect(screen.getByTestId('mint-gas-note')).toHaveTextContent(
      'A small gas fee in POL applies.',
    );

    rerender(
      <Provider store={store}>
        <RelayMintDialogContent {...baseProps} isOnChain={false} />
      </Provider>,
    );
    // #312: 以前は常に on-chain 表記だった off-chain relay が、正しく off-chain を表示する
    expect(privacyDisclosure()).toHaveTextContent(PRIVACY_DISCLOSURE_OFFCHAIN);
    expect(screen.queryByTestId('mint-gas-note')).not.toBeInTheDocument();
  });

  it('privacy 開示の中に /privacy への "Read the Privacy Policy" リンクを含む (#156)', () => {
    render(
      <Provider store={readyStore()}>
        <RelayMintDialogContent {...baseProps} isOnChain={false} />
      </Provider>,
    );
    const link = screen.getByRole('link', { name: 'Read the Privacy Policy' });
    expect(link).toHaveAttribute('href', '/en/privacy');
    expect(privacyDisclosure()).toContainElement(link);
  });

  it('privacy リンクは新しいタブで開き、ダイアログと下書きを残す（onClose を呼ばない）', () => {
    const onClose = jest.fn();
    render(
      <Provider store={readyStore()}>
        <RelayMintDialogContent {...baseProps} onClose={onClose} />
      </Provider>,
    );
    const link = screen.getByRole('link', { name: 'Read the Privacy Policy' });
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).not.toHaveAttribute('aria-disabled');
    expect(fireEvent.click(link)).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('送信中は privacy リンクの遷移をブロックし onClose も呼ばない', () => {
    const onClose = jest.fn();
    render(
      <Provider store={readyStore()}>
        <RelayMintDialogContent {...baseProps} onClose={onClose} isSubmitting />
      </Provider>,
    );
    const link = screen.getByRole('link', { name: 'Read the Privacy Policy' });
    expect(link).toHaveAttribute('aria-disabled', 'true');
    const notPrevented = fireEvent.click(link);
    expect(notPrevented).toBe(false);
    expect(onClose).not.toHaveBeenCalled();
  });
});
