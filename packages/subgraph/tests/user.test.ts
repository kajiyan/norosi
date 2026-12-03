/**
 * User.createdAt tests (#207)
 *
 * The old getOrCreateUser hardcoded createdAt = 0 (confirmed live on both
 * networks). It now stamps the block timestamp of the first event that sees
 * the address, and later activity only moves updatedAt.
 */
import { Address, BigInt } from '@graphprotocol/graph-ts';
import { assert, beforeEach, clearStore, describe, test } from 'matchstick-as';

import { handleFumiMinted, handleTransfer } from '../src/mapping';
import {
  bi,
  USER_A,
  USER_B,
  createFumiMintedEvent,
  createTransferEvent,
  mockDecodeTokenId,
} from './utils';

const TOKEN = bi(100);
const TREE = bi(7);
const T1 = bi(1000);
const T2 = bi(2000);
const ZERO = Address.zero();

describe('User.createdAt (#207)', () => {
  beforeEach(() => {
    clearStore();
  });

  test('(d) mint sets createdAt to the block timestamp, not 0', () => {
    mockDecodeTokenId(TOKEN, TREE, bi(0));
    handleFumiMinted(createFumiMintedEvent(TOKEN, USER_A, ZERO, T1, 0, 1));

    const id = USER_A.toHexString();
    assert.fieldEquals('User', id, 'createdAt', T1.toString());
    assert.fieldEquals('User', id, 'updatedAt', T1.toString());
  });

  test('(d2) later Transfer moves updatedAt only; receiver gets its own createdAt', () => {
    mockDecodeTokenId(TOKEN, TREE, bi(0));
    handleFumiMinted(createFumiMintedEvent(TOKEN, USER_A, ZERO, T1, 0, 1));
    handleTransfer(createTransferEvent(USER_A, USER_B, TOKEN, T2, 0, 2));

    // Sender existed since T1: createdAt unchanged, updatedAt moved.
    assert.fieldEquals('User', USER_A.toHexString(), 'createdAt', T1.toString());
    assert.fieldEquals('User', USER_A.toHexString(), 'updatedAt', T2.toString());

    // Receiver first seen by the Transfer: createdAt stamped at T2.
    assert.fieldEquals('User', USER_B.toHexString(), 'createdAt', T2.toString());
    assert.fieldEquals('User', USER_B.toHexString(), 'balance', '1');
  });

  test('(d3) mint transfers (from = zero address) do not create a user for the zero address', () => {
    mockDecodeTokenId(TOKEN, TREE, bi(0));
    handleFumiMinted(createFumiMintedEvent(TOKEN, USER_A, ZERO, T1, 0, 1));
    handleTransfer(createTransferEvent(ZERO, USER_A, TOKEN, T1, 1, 1));

    assert.entityCount('User', 1);
  });
});
