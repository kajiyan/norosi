/**
 * AccountDropdown のテスト (Issue #156)
 *
 * ウォレット接続後のヘッダー・ドロップダウンから /privacy へ到達できることを
 * 実 Radix メニューを開いて検証する（E2E は実ウォレット接続を扱えないため、
 * この経路のカバレッジはこのコンポーネントテストが持つ）。
 *
 * jsdom には Radix DropdownMenu が前提とする DOM API が一部無いので、
 * ResizeObserver / PointerCapture / scrollIntoView を shim する。
 */
import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AccountDropdown } from '../AccountDropdown';

beforeAll(() => {
  // @floating-ui (Radix Popper) が autoUpdate で直接 new する
  class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= ResizeObserverStub;
  // Radix の pointer 系ハンドリング + メニューアイテムのフォーカス移動
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.setPointerCapture ??= () => {};
  Element.prototype.releasePointerCapture ??= () => {};
  Element.prototype.scrollIntoView ??= () => {};
});

describe('AccountDropdown — Privacy link (#156)', () => {
  it('メニューを開くと /privacy への Privacy リンクが表示される', async () => {
    const user = userEvent.setup();
    render(<AccountDropdown walletAddress="0x1234...5678" onDisconnect={jest.fn()} />);

    await user.click(screen.getByRole('button', { name: 'Account menu' }));

    const link = await screen.findByRole('menuitem', { name: 'Privacy' });
    expect(link).toHaveAttribute('href', '/en/privacy');
  });

  it('メニューには Disconnect も並ぶ（Privacy リンクが既存項目を壊さない）', async () => {
    const user = userEvent.setup();
    render(<AccountDropdown walletAddress="0x1234...5678" onDisconnect={jest.fn()} />);

    await user.click(screen.getByRole('button', { name: 'Account menu' }));

    expect(await screen.findByRole('menuitem', { name: 'Privacy' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Disconnect' })).toBeInTheDocument();
  });
});
