// NOTE: NetworkSelector is currently NOT rendered by the app — the connected
// Header omits it because each deployment ships a single chain (wrong-network
// recovery lives on the mint/relay submit button; see useTargetChainSwitch).
// These tests are retained to keep the component correct for a FUTURE multi-chain
// re-introduction; they exercise the component's modes directly, not app wiring.
import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import { NetworkSelector } from '../NetworkSelector';
import type { Network } from '../types';

const amoy: Network = { id: 80002, name: 'Polygon Amoy', icon: <div data-testid="amoy-icon" /> };

describe('NetworkSelector', () => {
  it('display-only モード: onNetworkChange 未指定なら切替ボタンを描画しない', () => {
    render(<NetworkSelector currentNetwork={amoy} />);

    // 表示専用は div (aria-label = network name)。切替用の button は出さない。
    expect(screen.queryByRole('button', { name: 'Change network' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Polygon Amoy')).toBeInTheDocument();
  });

  // Future multi-chain: direct-click mode (networks omitted + onNetworkChange
  // provided) fires the handler on click — the shape a re-introduced header would
  // use to open a chain modal.
  it('direct-click モード: networks 空 + onNetworkChange 指定でクリック時にハンドラが発火する', () => {
    const onNetworkChange = jest.fn();
    render(
      <NetworkSelector currentNetwork={amoy} networks={[]} onNetworkChange={onNetworkChange} />,
    );

    const button = screen.getByRole('button', { name: 'Change network' });
    fireEvent.click(button);
    expect(onNetworkChange).toHaveBeenCalledTimes(1);
  });

  // Future multi-chain: an unsupported chain still renders an actionable toggle
  // (kept correct for re-introduction; today's app recovers via the mint button).
  it('unsupported チェーンでも切替ボタンを描画し、クリックでハンドラが発火する', () => {
    const onNetworkChange = jest.fn();
    const unsupported: Network = {
      id: 1,
      name: 'Ethereum',
      icon: <div />,
      unsupported: true,
    };
    render(
      <NetworkSelector
        currentNetwork={unsupported}
        networks={[]}
        onNetworkChange={onNetworkChange}
      />,
    );

    const button = screen.getByRole('button', { name: 'Change network' });
    fireEvent.click(button);
    expect(onNetworkChange).toHaveBeenCalledTimes(1);
  });
});
