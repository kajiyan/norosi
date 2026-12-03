/**
 * Issue #323 Phase 2 — selectSessionVisibleTokens (the Map + AR display gate).
 *
 * Tests the memoized selector's compute function (`.resultFunc`) directly so the build gate
 * (`isCutoffEnabled()`, which reads NEXT_PUBLIC_CHAIN_ID at runtime under Jest) can be varied
 * per case without memoization interference.
 */
import type { Token } from '@/types/index';
import { selectSessionVisibleTokens } from '@/lib/slices/nftMapSlice';

type CutoffStatus = 'idle' | 'loading' | 'ready' | 'error';

const compute = selectSessionVisibleTokens.resultFunc as (
  visible: Token[],
  cutoff: number,
  status: CutoffStatus,
) => Token[];

const tok = (id: string, createdAt: number): Token =>
  ({ id, createdAt: String(createdAt) }) as Token;

function run(chainId: string, visible: Token[], cutoff: number, status: CutoffStatus): Token[] {
  const old = process.env.NEXT_PUBLIC_CHAIN_ID;
  process.env.NEXT_PUBLIC_CHAIN_ID = chainId;
  try {
    return compute(visible, cutoff, status);
  } finally {
    if (old === undefined) delete process.env.NEXT_PUBLIC_CHAIN_ID;
    else process.env.NEXT_PUBLIC_CHAIN_ID = old;
  }
}

const AMOY = '80002';
const POLYGON = '137';

describe('selectSessionVisibleTokens (Issue #323 Phase 2)', () => {
  const tokens = [tok('a', 100), tok('b', 200), tok('c', 300)];

  it('disabled (prod / non-Amoy) → passthrough regardless of status/cutoff', () => {
    expect(run(POLYGON, tokens, 250, 'idle')).toBe(tokens);
    expect(run(POLYGON, tokens, 250, 'ready')).toBe(tokens);
  });

  it.each<CutoffStatus>(['idle', 'loading', 'error'])(
    'enabled + status %s → [] (fail-closed, no flash)',
    (status) => {
      expect(run(AMOY, tokens, 0, status)).toEqual([]);
    },
  );

  it('enabled + ready + cutoff 0 (unset) → all', () => {
    expect(run(AMOY, tokens, 0, 'ready')).toEqual(tokens);
  });

  it('enabled + ready + cutoff > 0 → only createdAt >= cutoff', () => {
    const result = run(AMOY, tokens, 200, 'ready');
    expect(result.map((t) => t.id)).toEqual(['b', 'c']);
  });
});
