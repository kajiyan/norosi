/**
 * Issue #323 Phase 2 — insertMintedTokenForSession clamp thunk.
 *
 * Verifies the optimistic token's `createdAt` is clamped up to the session cutoff at the
 * ACTION-PAYLOAD stage. `tokenPersistMiddleware` persists `action.payload` (not post-reducer
 * state) to IndexedDB, so clamping the dispatched payload is what makes the clamped value
 * reach IndexedDB — a reducer-only clamp would not. Here we assert the dispatched
 * `insertMintedToken` action carries the clamped payload.
 */
import type { Token } from '@/types/index';
import { insertMintedTokenForSession } from '@/lib/slices/nftMapSlice';
import type { NFTMapState } from '@/lib/slices/nftMapSlice';

const token = { id: 'x', createdAt: '100' } as Token;

function dispatchThunk(chainId: string, sessionCutoffEpochSec: number) {
  const old = process.env.NEXT_PUBLIC_CHAIN_ID;
  process.env.NEXT_PUBLIC_CHAIN_ID = chainId;
  const dispatch = jest.fn();
  const getState = () => ({ nftMap: { sessionCutoffEpochSec } as NFTMapState });
  try {
    // ThunkAction: calling the action creator returns (dispatch, getState, extra) => void.
    insertMintedTokenForSession(token)(dispatch, getState as never, undefined);
  } finally {
    if (old === undefined) delete process.env.NEXT_PUBLIC_CHAIN_ID;
    else process.env.NEXT_PUBLIC_CHAIN_ID = old;
  }
  return dispatch.mock.calls[0][0];
}

describe('insertMintedTokenForSession (Issue #323 Phase 2)', () => {
  it('stg + cutoff > local createdAt → clamps createdAt up to cutoff', () => {
    const action = dispatchThunk('80002', 500);
    expect(action.type).toBe('nftMap/insertMintedToken');
    expect(action.payload.createdAt).toBe('500');
  });

  it('stg + cutoff <= local createdAt → keeps createdAt', () => {
    const action = dispatchThunk('80002', 50);
    expect(action.payload.createdAt).toBe('100');
  });

  it('stg + cutoff 0 (unset) → keeps createdAt', () => {
    const action = dispatchThunk('80002', 0);
    expect(action.payload.createdAt).toBe('100');
  });

  it('disabled (prod) → dispatches the token unchanged', () => {
    const action = dispatchThunk('137', 500);
    expect(action.payload).toBe(token);
  });
});
