import {
  AUTH_SESSION_INVALIDATED_EVENT,
  getAuthAddress,
  notifyAuthSessionInvalidated,
  readAuthMeta,
  writeAuthMeta,
} from '../authHint';

const AUTH_META_KEY = 'norosi_auth_meta';
const VALID_ADDRESS = '0xabc0000000000000000000000000000000000000';

describe('authHint', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('round-trips a finite, well-formed display hint', () => {
    const expiresAt = Date.now() + 60_000;
    writeAuthMeta(VALID_ADDRESS, expiresAt);

    expect(readAuthMeta()).toEqual({ address: VALID_ADDRESS, expiresAt });
    expect(getAuthAddress()).toBe(VALID_ADDRESS);
  });

  it.each([
    ['non-EVM address', `{"address":"0xabc","expiresAt":${Date.now() + 60_000}}`],
    ['infinite expiry', `{"address":"${VALID_ADDRESS}","expiresAt":1e400}`],
    ['negative expiry', `{"address":"${VALID_ADDRESS}","expiresAt":-1}`],
    ['array body', '[]'],
    ['null body', 'null'],
  ])('rejects a malformed hint: %s', (_label, raw) => {
    localStorage.setItem(AUTH_META_KEY, raw);
    expect(readAuthMeta()).toBeNull();
    expect(getAuthAddress()).toBeNull();
  });

  it('does not persist invalid values', () => {
    writeAuthMeta('not-a-wallet', Number.POSITIVE_INFINITY);
    expect(localStorage.getItem(AUTH_META_KEY)).toBeNull();
  });

  it('authoritative invalidation notifies this tab without mutating shared storage', () => {
    writeAuthMeta(VALID_ADDRESS, Date.now() + 60_000);
    const listener = jest.fn();
    window.addEventListener(AUTH_SESSION_INVALIDATED_EVENT, listener);

    notifyAuthSessionInvalidated();

    expect(localStorage.getItem(AUTH_META_KEY)).not.toBeNull();
    expect(listener).toHaveBeenCalledTimes(1);
    window.removeEventListener(AUTH_SESSION_INVALIDATED_EVENT, listener);
  });
});
