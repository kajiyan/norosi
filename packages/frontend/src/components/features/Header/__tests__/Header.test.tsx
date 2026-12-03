import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import { Header } from '../Header';

/**
 * Single-chain header: no network *selector* (each deployment ships one chain).
 * Wrong-network recovery is a "Switch network" button rendered BESIDE the
 * AccountDropdown (never instead of it — the dropdown holds the app's only
 * manual Disconnect). NetworkSelector is retained as a future multi-chain asset
 * but is not rendered here.
 */
describe('Header — single-chain (recovery button beside AccountDropdown)', () => {
  it('connected: AccountDropdown を表示し、NetworkSelector 由来の UI を出さない', () => {
    render(<Header isConnected walletAddress="0x1234...5678" onDisconnect={jest.fn()} />);

    expect(screen.getByRole('button', { name: 'Account menu' })).toBeInTheDocument();
    expect(screen.getByText('0x1234...5678')).toBeInTheDocument();

    // NetworkSelector 由来の切替ボタン / display-only ネットワークチップは存在しない
    expect(screen.queryByRole('button', { name: 'Change network' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Current network')).not.toBeInTheDocument();
    // 正常ネットワーク時は復帰ボタンも出ない
    expect(screen.queryByRole('button', { name: 'Switch network' })).not.toBeInTheDocument();
  });

  it('disconnected: Connect ボタンを表示', () => {
    render(<Header buttonText="Connect Wallet" onConnectWallet={jest.fn()} />);
    expect(screen.getByText('Connect Wallet')).toBeInTheDocument();
  });

  it('hideWalletControls: すべてのウォレット UI を隠す（AccountDropdown も出さない）', () => {
    render(<Header isConnected walletAddress="0x1234...5678" hideWalletControls />);
    expect(screen.queryByRole('button', { name: 'Account menu' })).not.toBeInTheDocument();
  });

  it('wrong network: 復帰ボタンを AccountDropdown と並置し（切断経路を保持）、クリックで onSwitchNetwork', async () => {
    const user = userEvent.setup();
    const onSwitchNetwork = jest.fn();
    render(
      <Header
        isConnected
        walletAddress="0x1234...5678"
        onDisconnect={jest.fn()}
        showWrongNetwork
        onSwitchNetwork={onSwitchNetwork}
      />,
    );

    // 復帰ボタンと AccountDropdown が同時に存在する（Disconnect 導線を消さない）
    const switchButton = screen.getByRole('button', { name: 'Switch network' });
    expect(switchButton).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Account menu' })).toBeInTheDocument();
    // 可視ラベルはコンパクトな "Switch"（アクセシブルネームに包含 = WCAG 2.5.3）
    expect(switchButton).toHaveTextContent('Switch');

    await user.click(switchButton);
    expect(onSwitchNetwork).toHaveBeenCalledTimes(1);
  });

  it('wrong network + isSwitching: 無効化 + aria-busy（ラベルは不変で幅が揺れない）', () => {
    render(
      <Header
        isConnected
        walletAddress="0x1234...5678"
        onDisconnect={jest.fn()}
        showWrongNetwork
        onSwitchNetwork={jest.fn()}
        isSwitching
      />,
    );
    const switchButton = screen.getByRole('button', { name: 'Switch network' });
    expect(switchButton).toBeDisabled();
    expect(switchButton).toHaveAttribute('aria-busy', 'true');
    expect(switchButton).toHaveTextContent('Switch');
  });

  it('wrong network でも hideWalletControls なら復帰ボタンを出さない（#169 条件 A）', () => {
    render(
      <Header
        isConnected
        walletAddress="0x1234...5678"
        showWrongNetwork
        onSwitchNetwork={jest.fn()}
        hideWalletControls
      />,
    );
    expect(screen.queryByRole('button', { name: 'Switch network' })).not.toBeInTheDocument();
  });
});
