/**
 * MintSubmitStatus のテスト (Issue #214)
 *
 * 送信ロックを読み上げる sr-only の永続 live region。属性・active による内容切替・
 * WCAG ARIA22（同一 DOM ノードの内容更新）を検証する。
 */
import { render, screen } from '@testing-library/react';
import { MintSubmitStatus, SUBMIT_LOCK_MESSAGE } from '../MintSubmitStatus';

const region = () => screen.getByTestId('mint-submit-status');

describe('MintSubmitStatus', () => {
  it('inactive: 永続ノードが空のまま存在し、a11y 属性を持つ', () => {
    render(<MintSubmitStatus active={false} />);
    const node = region();
    expect(node).toHaveAttribute('role', 'status');
    expect(node).toHaveAttribute('aria-live', 'polite');
    expect(node).toHaveAttribute('aria-atomic', 'true');
    expect(node).toHaveClass('sr-only');
    expect(node).toBeEmptyDOMElement();
  });

  it('active: 固定のロック文言を読み上げる', () => {
    render(<MintSubmitStatus active />);
    const node = region();
    expect(node).toHaveAttribute('role', 'status');
    expect(node).toHaveAttribute('aria-live', 'polite');
    expect(node).toHaveAttribute('aria-atomic', 'true');
    expect(node).toHaveTextContent(SUBMIT_LOCK_MESSAGE);
  });

  it('inactive → active → inactive でも同一 DOM ノードのまま内容だけ更新される（WCAG ARIA22）', () => {
    const { rerender } = render(<MintSubmitStatus active={false} />);
    const before = region();
    expect(before).toBeEmptyDOMElement();

    rerender(<MintSubmitStatus active />);
    const after = region();
    // 別ノードへの置換ではなく、同一ノードの内容更新であること
    expect(after).toBe(before);
    expect(after).toHaveTextContent(SUBMIT_LOCK_MESSAGE);

    rerender(<MintSubmitStatus active={false} />);
    expect(region()).toBe(before);
    expect(region()).toBeEmptyDOMElement();
  });
});
