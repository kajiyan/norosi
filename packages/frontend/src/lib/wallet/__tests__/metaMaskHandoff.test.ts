import {
  METAMASK_HANDOFF_TIMING,
  __resetMetaMaskHandoffForTests,
  beginMetaMaskRequest,
  dismissMetaMaskHandoff,
  getMetaMaskHandoffSnapshot,
  hideMetaMaskHandoff,
  openMetaMaskDeeplink,
  retryMetaMaskHandoff,
  subscribeMetaMaskHandoff,
  withoutRpcPayload,
} from '../metaMaskHandoff';

const LINK = 'metamask://connect?channelId=abc&pubkey=0xpk&comm=socket&t=d&v=2';
const { HINT_DELAY_MS } = METAMASK_HANDOFF_TIMING;

// jsdom exposes visibilityState as a prototype getter; an instance property shadows it.
const setVisibility = (state: DocumentVisibilityState) => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
};

// jsdom's Location is unforgeable (jest.setup.js cannot replace it either), so a
// `window.location.href = ...` assignment is observable only as its "Not implemented:
// navigation" report. Counting those is the navigation assertion.
let consoleError: jest.SpyInstance;
const navigations = () =>
  consoleError.mock.calls.filter((call) => String(call[0]).includes('Not implemented: navigation'))
    .length;

beforeEach(() => {
  jest.useFakeTimers();
  __resetMetaMaskHandoffForTests();
  setVisibility('visible');
  consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  consoleError.mockRestore();
  jest.useRealTimers();
});

describe('metaMaskHandoff', () => {
  it('遷移直後はカード無し、HINT_DELAY_MS 後もページが見えたままなら案内を出す', () => {
    const listener = jest.fn();
    subscribeMetaMaskHandoff(listener);

    openMetaMaskDeeplink(LINK);
    expect(navigations()).toBe(1);
    expect(getMetaMaskHandoffSnapshot()).toEqual({
      link: LINK,
      shown: false,
      request: 0,
      hidden: false,
    });

    jest.advanceTimersByTime(HINT_DELAY_MS);
    expect(getMetaMaskHandoffSnapshot()).toEqual({
      link: LINK,
      shown: true,
      request: 0,
      hidden: false,
    });
    expect(listener).toHaveBeenCalled();
  });

  it('判定時にページが隠れていれば（MetaMask が前面に出た）案内を出さない', () => {
    openMetaMaskDeeplink(LINK);
    setVisibility('hidden');
    jest.advanceTimersByTime(HINT_DELAY_MS);
    expect(getMetaMaskHandoffSnapshot()).toEqual({
      link: LINK,
      shown: false,
      request: 0,
      hidden: false,
    });
  });

  it('ページが隠れている間の launch は遷移だけして判定を始めない（戻ってきても偽のカードを出さない）', () => {
    setVisibility('hidden');
    openMetaMaskDeeplink(LINK);
    expect(navigations()).toBe(1);
    expect(getMetaMaskHandoffSnapshot()).toBeNull();

    setVisibility('visible');
    jest.advanceTimersByTime(HINT_DELAY_MS);
    expect(getMetaMaskHandoffSnapshot()).toBeNull();
  });

  it('カードが出た後にページが隠れても（電話のロック等）消さない — 消すのは要求の持ち主', () => {
    openMetaMaskDeeplink(LINK);
    jest.advanceTimersByTime(HINT_DELAY_MS);
    setVisibility('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(getMetaMaskHandoffSnapshot()).toEqual({
      link: LINK,
      shown: true,
      request: 0,
      hidden: false,
    });
  });

  it('retry は rpc ペイロードを落とした同じリンクでもう一度遷移し、カードと持ち主はそのまま判定する', () => {
    const owner = beginMetaMaskRequest();
    const withRpc = `${LINK}&scheme=norosi&rpc=QUJD`;
    openMetaMaskDeeplink(withRpc);
    jest.advanceTimersByTime(HINT_DELAY_MS);

    retryMetaMaskHandoff();
    expect(navigations()).toBe(2);
    expect(getMetaMaskHandoffSnapshot()).toEqual({
      link: `${LINK}&scheme=norosi`,
      shown: true,
      request: owner,
      hidden: false,
    });

    jest.advanceTimersByTime(HINT_DELAY_MS);
    expect(getMetaMaskHandoffSnapshot()).toEqual({
      link: `${LINK}&scheme=norosi`,
      shown: true,
      request: owner,
      hidden: false,
    });
  });

  it('withoutRpcPayload は rpc だけを外し、他のパラメータと rpc 無しのリンクは変えない', () => {
    expect(withoutRpcPayload(`${LINK}&rpc=a+b/c=`)).toBe(LINK);
    expect(withoutRpcPayload(`${LINK}&rpc=QUJD&redirect=true`)).toBe(`${LINK}&redirect=true`);
    expect(withoutRpcPayload(LINK)).toBe(LINK);
  });

  it('持ち主のトークン付き dismiss は自分の要求のカードだけを消す（古い要求の完了で新しいカードは消えない）', () => {
    const siwe = beginMetaMaskRequest();
    openMetaMaskDeeplink(`${LINK}&r=siwe`);
    jest.advanceTimersByTime(HINT_DELAY_MS);
    expect(getMetaMaskHandoffSnapshot()?.request).toBe(siwe);

    // A chain switch starts while the SIWE request is parked: the card now belongs to it.
    const chainSwitch = beginMetaMaskRequest();
    openMetaMaskDeeplink(`${LINK}&r=switch`);
    jest.advanceTimersByTime(HINT_DELAY_MS);
    expect(getMetaMaskHandoffSnapshot()).toEqual({
      link: `${LINK}&r=switch`,
      shown: true,
      request: chainSwitch,
      hidden: false,
    });

    dismissMetaMaskHandoff(siwe); // the old SIWE attempt settles
    expect(getMetaMaskHandoffSnapshot()?.request).toBe(chainSwitch);

    dismissMetaMaskHandoff(chainSwitch);
    expect(getMetaMaskHandoffSnapshot()).toBeNull();
  });

  it('新しい要求に隠された待機中の要求は、新しい方の持ち主が消すとカードが戻る（再送リンクを失わない）', () => {
    const siwe = beginMetaMaskRequest();
    openMetaMaskDeeplink(`${LINK}&r=siwe&rpc=QUJD`);
    jest.advanceTimersByTime(HINT_DELAY_MS);

    const chainSwitch = beginMetaMaskRequest();
    openMetaMaskDeeplink(`${LINK}&r=switch`);
    jest.advanceTimersByTime(HINT_DELAY_MS);
    expect(getMetaMaskHandoffSnapshot()?.request).toBe(chainSwitch);

    dismissMetaMaskHandoff(chainSwitch); // the switch answered; the SIWE prompt is still out there
    expect(getMetaMaskHandoffSnapshot()).toEqual({
      link: `${LINK}&r=siwe&rpc=QUJD`,
      shown: true,
      request: siwe,
      hidden: false,
    });

    retryMetaMaskHandoff(); // re-fires the SIWE link (minus rpc), still owned by the SIWE attempt
    expect(getMetaMaskHandoffSnapshot()).toEqual({
      link: `${LINK}&r=siwe`,
      shown: true,
      request: siwe,
      hidden: false,
    });
    dismissMetaMaskHandoff(siwe);
    expect(getMetaMaskHandoffSnapshot()).toBeNull();
  });

  it('閉じるはカードを隠すだけでエントリは残り、その要求の retry で戻る', () => {
    const siwe = beginMetaMaskRequest();
    openMetaMaskDeeplink(`${LINK}&r=siwe`);
    jest.advanceTimersByTime(HINT_DELAY_MS);

    hideMetaMaskHandoff();
    expect(getMetaMaskHandoffSnapshot()).toEqual({
      link: `${LINK}&r=siwe`,
      shown: true,
      request: siwe,
      hidden: true,
    });

    retryMetaMaskHandoff(siwe); // a re-submit that reuses the parked request
    expect(navigations()).toBe(2);
    expect(getMetaMaskHandoffSnapshot()).toEqual({
      link: `${LINK}&r=siwe`,
      shown: true,
      request: siwe,
      hidden: false,
    });
  });

  it('トークン付きの retry は、最新でない要求のエントリでもそのリンクを開く', () => {
    const chainSwitch = beginMetaMaskRequest();
    openMetaMaskDeeplink(`${LINK}&r=switch`);
    const siwe = beginMetaMaskRequest();
    openMetaMaskDeeplink(`${LINK}&r=siwe`);
    jest.advanceTimersByTime(HINT_DELAY_MS);
    expect(getMetaMaskHandoffSnapshot()?.request).toBe(siwe);

    retryMetaMaskHandoff(chainSwitch);
    expect(navigations()).toBe(3);
    expect(getMetaMaskHandoffSnapshot()).toEqual({
      link: `${LINK}&r=switch`,
      shown: true,
      request: chainSwitch,
      hidden: false,
    });
  });

  it('トークン無しの dismiss（接続成立・復元）は現在のカードを無条件に消し、判定タイマーも止める', () => {
    beginMetaMaskRequest();
    openMetaMaskDeeplink(LINK);
    dismissMetaMaskHandoff();
    jest.advanceTimersByTime(HINT_DELAY_MS);
    expect(getMetaMaskHandoffSnapshot()).toBeNull();
  });

  it('新しいリクエストは判定をやり直す', () => {
    openMetaMaskDeeplink(LINK);
    jest.advanceTimersByTime(HINT_DELAY_MS);

    const paused = `${LINK}&redirect=true`;
    openMetaMaskDeeplink(paused);
    expect(getMetaMaskHandoffSnapshot()).toEqual({
      link: paused,
      shown: false,
      request: 0,
      hidden: false,
    });
  });
});
