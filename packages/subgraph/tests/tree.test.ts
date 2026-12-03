/**
 * Tree statistics after relays (#416).
 *
 * The V3.1 DistanceRecord block in handleReferenceCreated also wrote
 * Tree.maxGeneration. It is gone; handleFumiMinted is now the only writer, so
 * this pins that a relay chain still moves the tree's counters.
 */
import { Address, BigInt } from '@graphprotocol/graph-ts';
import { assert, beforeEach, clearStore, describe, test } from 'matchstick-as';

import { handleFumiMinted, handleReferenceCreated } from '../src/mapping';
import {
  bi,
  USER_A,
  createFumiMintedEvent,
  createReferenceCreatedEvent,
  mockDecodeTokenId,
  tokenEntityId,
} from './utils';

const TREE = bi(7);
const ROOT = bi(100);
const CHILD_A = bi(200);
const CHILD_B = bi(201);
const GRANDCHILD = bi(300);

function mintRoot(): void {
  mockDecodeTokenId(ROOT, TREE, bi(0));
  handleFumiMinted(createFumiMintedEvent(ROOT, USER_A, Address.zero(), bi(1000), 0, 1));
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

describe('Tree (#416)', () => {
  beforeEach(() => {
    clearStore();
  });

  test('maxGeneration and totalTokens follow a relay chain with siblings', () => {
    mintRoot();
    chainMint(CHILD_A, ROOT, bi(1), bi(100), 2000, 2);
    chainMint(GRANDCHILD, CHILD_A, bi(2), bi(50), 3000, 3);
    // A later, shallower sibling must not pull the deepest generation back.
    chainMint(CHILD_B, ROOT, bi(1), bi(250), 4000, 4);

    const treeId = tokenEntityId(TREE);
    assert.fieldEquals('Tree', treeId, 'maxGeneration', '2');
    assert.fieldEquals('Tree', treeId, 'totalTokens', '4');
    assert.fieldEquals('Tree', treeId, 'lastTokenAt', '4000');
    // The distances the app reads live on the tokens, and are unchanged.
    assert.fieldEquals('Token', tokenEntityId(ROOT), 'maxChildDistance', '250');
    assert.fieldEquals('Token', tokenEntityId(ROOT), 'totalDistance', '400');
    assert.fieldEquals('Token', tokenEntityId(CHILD_A), 'totalDistance', '50');
  });
});
