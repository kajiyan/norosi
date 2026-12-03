/**
 * ReferredByCard の a11y テスト (Issue #313)
 *
 * displayOnly の Genkouyoushi グリッドは aria-hidden なので、本文を sr-only で露出する。
 * 単なる getByText は aria-hidden 配下も拾うため、AT 露出（aria-hidden 祖先が無い）・
 * 読み上げ順（メトリクスより前 = WCAG 1.3.2）・空メッセージ非生成・グリッドの aria-hidden
 * 維持まで検証する。
 */
import { render, screen } from '@testing-library/react';
import { ReferredByCard } from '../ReferredByCard';
import { createMockToken } from '@/test-utils/createMockToken';

describe('ReferredByCard a11y (Issue #313)', () => {
  it('displayOnly の本文を sr-only テキストとして AT に露出する', () => {
    const message = 'accessible message';
    const { container } = render(
      <ReferredByCard token={createMockToken({ message })} chain="amoy" address="0x123" />,
    );

    // sr-only テキストとして露出しており、aria-hidden 配下ではない
    const sr = screen.getByText(message, { selector: '.referred-by-card__paper > .sr-only' });
    expect(sr).toHaveClass('sr-only');
    expect(sr.closest('[aria-hidden="true"]')).toBeNull();

    // 装飾グリッドは aria-hidden のまま（回帰防止）
    expect(container.querySelector('.genkouyoushi__grid-container')).toHaveAttribute(
      'aria-hidden',
      'true',
    );

    // 意味のある順序: 本文 → 非 aria-hidden のメトリクス footer（WCAG 1.3.2）
    const footer = container.querySelector('.genkouyoushi__footer');
    expect(footer).not.toBeNull();
    expect(sr.compareDocumentPosition(footer!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('空メッセージでは sr-only ノードを生成しない', () => {
    const { container } = render(
      <ReferredByCard token={createMockToken({ message: '' })} chain="amoy" address="0x123" />,
    );
    expect(container.querySelector('.referred-by-card__paper > .sr-only')).toBeNull();
  });
});

describe('ReferredByCard の天気アイコン', () => {
  const iconOf = (colorIndex: string) =>
    render(
      <ReferredByCard token={createMockToken({ colorIndex })} chain="amoy" address="0x123" />,
    ).container.querySelector('.referred-by-card__weather-icon');

  it.each(['0', '12'])('天気の番号 %s はアイコンを出す', (colorIndex) => {
    expect(iconOf(colorIndex)).not.toBeNull();
  });

  // 13 を 12 に丸めると「霧」のアイコンと読み上げが出てしまう。
  it.each(['13', '', 'x'])(
    '天気の記録なし・読めない値（"%s"）はアイコンを出さない',
    (colorIndex) => {
      expect(iconOf(colorIndex)).toBeNull();
    },
  );
});
