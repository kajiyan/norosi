/**
 * TokenReference creation / duplicate-prevention tests (#207)
 *
 * Verifies the unified UTF8 "{from}-{to}" ID scheme and the frozen design
 * decision that handleUpdateNode NEVER creates TokenReference entities:
 * (a) the real mint event sequence creates exactly one TokenReference,
 * (b) a post-mint UpdateNode re-emitting the full referring map creates no
 *     duplicate and does not touch GlobalStats.totalReferences,
 * (e) self-edges and external-contract entries are ignored.
 */
import { Address, BigInt } from '@graphprotocol/graph-ts';
import { assert, beforeEach, clearStore, describe, test } from 'matchstick-as';

import { handleFumiMinted, handleReferenceCreated, handleUpdateNode } from '../src/mapping';
import {
  bi,
  CONTRACT_ADDRESS,
  EXTERNAL_CONTRACT,
  GLOBAL_STATS_ID,
  USER_A,
  createFumiMintedEvent,
  createReferenceCreatedEvent,
  createUpdateNodeEvent,
  mockDecodeTokenId,
  referenceEntityId,
} from './utils';

const PARENT = bi(100);
const CHILD = bi(200);
const TREE = bi(7);
const DISTANCE = bi(5000);
const T0 = bi(1000);
const T1 = bi(2000);
const T2 = bi(3000);
const ZERO = Address.zero();

/** Replays the exact mint event order: UpdateNode -> FumiMinted -> ReferenceCreated. */
function mintParentAndChild(): void {
  mockDecodeTokenId(PARENT, TREE, bi(0));
  mockDecodeTokenId(CHILD, TREE, bi(1));

  // Parent: plain mint (root) — FumiMinted only.
  handleFumiMinted(createFumiMintedEvent(PARENT, USER_A, ZERO, T0, 0, 1));

  // Child: chain mint. Mint-time UpdateNode fires BEFORE the Token exists.
  const referringIds = new Array<Array<BigInt>>();
  referringIds.push([PARENT]);
  handleUpdateNode(
    createUpdateNodeEvent(CHILD, USER_A, [CONTRACT_ADDRESS], referringIds, T1, 0, 2),
  );
  handleFumiMinted(createFumiMintedEvent(CHILD, USER_A, USER_A, T1, 1, 2));
  handleReferenceCreated(createReferenceCreatedEvent(CHILD, PARENT, DISTANCE, true, T1, 2, 2));
}

describe('TokenReference (#207)', () => {
  beforeEach(() => {
    clearStore();
  });

  test('(a) mint sequence creates exactly one TokenReference with the UTF8 id', () => {
    mintParentAndChild();

    assert.entityCount('TokenReference', 1);
    const id = referenceEntityId(CHILD, PARENT);
    assert.fieldEquals('TokenReference', id, 'distance', DISTANCE.toString());
    assert.fieldEquals('TokenReference', id, 'isInitialReference', 'true');
    assert.fieldEquals('GlobalStats', GLOBAL_STATS_ID, 'totalReferences', '1');

    // Mint-time UpdateNode was skipped before the audit entity was written.
    assert.entityCount('ReferenceUpdate', 0);
  });

  test('(b) post-mint UpdateNode re-emitting the full map creates no duplicate', () => {
    mintParentAndChild();

    // setNodeReferring(external-only) re-emits the FULL referring map: the
    // mint-time self-contract edge plus the newly added external entry.
    const externalIds = new Array<Array<BigInt>>();
    externalIds.push([PARENT]);
    externalIds.push([bi(42)]);
    handleUpdateNode(
      createUpdateNodeEvent(
        CHILD,
        USER_A,
        [CONTRACT_ADDRESS, EXTERNAL_CONTRACT],
        externalIds,
        T2,
        0,
        3,
      ),
    );

    // Still exactly one TokenReference (the binary-concat duplicate of the
    // old scheme would make this 2), and the single counter is untouched.
    assert.entityCount('TokenReference', 1);
    assert.fieldEquals(
      'TokenReference',
      referenceEntityId(CHILD, PARENT),
      'distance',
      DISTANCE.toString(),
    );
    assert.fieldEquals('GlobalStats', GLOBAL_STATS_ID, 'totalReferences', '1');

    // The audit trail records the post-mint update.
    assert.entityCount('ReferenceUpdate', 1);
  });

  test('(e) self-edges and unknown self-contract edges are skipped without creating entities', () => {
    mintParentAndChild();

    // Defensive inputs: a self-edge (CHILD->CHILD) and a self-contract edge
    // that never had a ReferenceCreated (CHILD->999).
    const ids = new Array<Array<BigInt>>();
    ids.push([CHILD, bi(999), PARENT]);
    handleUpdateNode(createUpdateNodeEvent(CHILD, USER_A, [CONTRACT_ADDRESS], ids, T2, 0, 4));

    assert.entityCount('TokenReference', 1);
    assert.fieldEquals('GlobalStats', GLOBAL_STATS_ID, 'totalReferences', '1');
  });

  test('(e2) external-contract entries never create TokenReference entities', () => {
    mintParentAndChild();

    const ids = new Array<Array<BigInt>>();
    ids.push([bi(1), bi(2)]);
    handleUpdateNode(createUpdateNodeEvent(CHILD, USER_A, [EXTERNAL_CONTRACT], ids, T2, 0, 5));

    assert.entityCount('TokenReference', 1);
    assert.entityCount('ReferenceUpdate', 1);
  });
});
