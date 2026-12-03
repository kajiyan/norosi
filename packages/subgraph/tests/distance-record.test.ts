/**
 * DistanceRecord per-branch ID tests (#207)
 *
 * The old "{tree}-{generation}" ID silently skipped every same-generation
 * sibling after the first. The new "{tree}-{generation}-{fromTokenId}" ID
 * gives one record per chain-minted token, and cumulativeDistance follows
 * the token's true ancestry (parent lookup keyed on toTokenId).
 */
import { Address, BigInt } from '@graphprotocol/graph-ts';
import { assert, beforeEach, clearStore, describe, test } from 'matchstick-as';

import { handleFumiMinted, handleReferenceCreated } from '../src/mapping';
import {
  bi,
  USER_A,
  createFumiMintedEvent,
  createReferenceCreatedEvent,
  distanceRecordEntityId,
  mockDecodeTokenId,
  tokenEntityId,
} from './utils';

const TREE = bi(7);
const ROOT = bi(100);
const CHILD_A = bi(200);
const CHILD_B = bi(201);
const GRANDCHILD = bi(300);
const ZERO = Address.zero();

const GEN0 = bi(0);
const GEN1 = bi(1);
const GEN2 = bi(2);

function mintRoot(): void {
  mockDecodeTokenId(ROOT, TREE, GEN0);
  handleFumiMinted(createFumiMintedEvent(ROOT, USER_A, ZERO, bi(1000), 0, 1));
}

function chainMint(
  tokenId: BigInt,
  parentTokenId: BigInt,
  generation: BigInt,
  distance: BigInt,
  timestamp: i32,
  txSeed: i32,
): void {
  mockDecodeTokenId(tokenId, TREE, generation);
  handleFumiMinted(createFumiMintedEvent(tokenId, USER_A, USER_A, bi(timestamp), 1, txSeed));
  handleReferenceCreated(
    createReferenceCreatedEvent(tokenId, parentTokenId, distance, true, bi(timestamp), 2, txSeed),
  );
}

describe('DistanceRecord (#207)', () => {
  beforeEach(() => {
    clearStore();
  });

  test('(c) same-generation siblings get distinct records (old scheme skipped the second)', () => {
    mintRoot();
    chainMint(CHILD_A, ROOT, GEN1, bi(100), 2000, 2);
    chainMint(CHILD_B, ROOT, GEN1, bi(250), 3000, 3);

    assert.entityCount('DistanceRecord', 2);

    // Root was plain-minted (no DistanceRecord), so each child falls back to
    // its own distance — entity-state verification of the gen>0 fallback.
    const idA = distanceRecordEntityId(TREE, GEN1, CHILD_A);
    assert.fieldEquals('DistanceRecord', idA, 'cumulativeDistance', '100');
    assert.fieldEquals('DistanceRecord', idA, 'previousDistance', '0');
    assert.fieldEquals('DistanceRecord', idA, 'previousGeneration', '0');
    assert.fieldEquals('DistanceRecord', idA, 'recordedByToken', tokenEntityId(CHILD_A));

    const idB = distanceRecordEntityId(TREE, GEN1, CHILD_B);
    assert.fieldEquals('DistanceRecord', idB, 'cumulativeDistance', '250');
    assert.fieldEquals('DistanceRecord', idB, 'recordedByToken', tokenEntityId(CHILD_B));
  });

  test('(c2) cumulativeDistance follows the actual parent branch', () => {
    mintRoot();
    chainMint(CHILD_A, ROOT, GEN1, bi(100), 2000, 2);
    chainMint(CHILD_B, ROOT, GEN1, bi(250), 3000, 3);
    // Grandchild under CHILD_A: must chain from CHILD_A's record (100), not
    // CHILD_B's (250) — the old per-generation ID could pick the wrong branch.
    chainMint(GRANDCHILD, CHILD_A, GEN2, bi(50), 4000, 4);

    const id = distanceRecordEntityId(TREE, GEN2, GRANDCHILD);
    assert.fieldEquals('DistanceRecord', id, 'cumulativeDistance', '150');
    assert.fieldEquals('DistanceRecord', id, 'previousDistance', '100');
    assert.fieldEquals('DistanceRecord', id, 'previousGeneration', '1');

    // Tree cache tracks the deepest generation's branch.
    assert.fieldEquals('Tree', tokenEntityId(TREE), 'totalDistanceToMaxGen', '150');
  });
});
