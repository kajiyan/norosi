/**
 * Matchstick test helpers (#207)
 *
 * Typed mock-event factories and eth_call mocks for the GeoRelationalNFT
 * mapping handlers. Every factory takes an explicit logIndex / timestamp /
 * txSeed so tests can replay the exact on-chain event ordering
 * (UpdateNode -> FumiMinted -> ReferenceCreated within one mint tx, and
 * post-mint UpdateNode in a separate tx).
 */
import { Address, BigInt, Bytes, ethereum } from '@graphprotocol/graph-ts';
import { createMockedFunction, newMockEvent } from 'matchstick-as';

import {
  FumiMinted,
  ReferenceCreated,
  Transfer,
  UpdateNode,
} from '../generated/GeoRelationalNFT/GeoRelationalNFT';

// Must match event.address in every event the handlers receive: the
// self-contract filter in handleUpdateNode compares against it.
export const CONTRACT_ADDRESS = Address.fromString('0xE6039D476D85098A61Fc7aB60aB78439852C5B83');
export const EXTERNAL_CONTRACT = Address.fromString('0xB8b9F718Ba34B8352b04B754f72291745bf22098');
export const USER_A = Address.fromString('0x0000000000000000000000000000000000000aaa');
export const USER_B = Address.fromString('0x0000000000000000000000000000000000000bbb');
export const GLOBAL_STATS_ID = '0x676c6f62616c'; // Bytes.fromUTF8('global')

/**
 * Canonical (minimal-byte) BigInt for ids that flow into Bytes.fromBigInt.
 * BigInt.fromI32 keeps a fixed 4-byte payload, but the matchstick store
 * round-trips BigInt fields through their decimal form, so mixing the two
 * makes the same numeric id produce different entity-id bytes.
 */
export function bi(value: i32): BigInt {
  return BigInt.fromString(value.toString());
}

/** Token entity id (Bytes.fromBigInt) as hex string, for assert.fieldEquals. */
export function tokenEntityId(tokenId: BigInt): string {
  return changetype<Bytes>(Bytes.fromBigInt(tokenId)).toHexString();
}

/** Unified TokenReference id (UTF8 "{from}-{to}") as hex string. */
export function referenceEntityId(fromTokenId: BigInt, toTokenId: BigInt): string {
  return changetype<Bytes>(
    Bytes.fromUTF8(fromTokenId.toString() + '-' + toTokenId.toString()),
  ).toHexString();
}

/** DistanceRecord id (UTF8 "{tree}-{generation}-{fromTokenId}") as hex string. */
export function distanceRecordEntityId(
  tree: BigInt,
  generation: BigInt,
  fromTokenId: BigInt,
): string {
  return changetype<Bytes>(
    Bytes.fromUTF8(tree.toString() + '-' + generation.toString() + '-' + fromTokenId.toString()),
  ).toHexString();
}

/**
 * Mock decodeTokenId(uint256) -> ((uint256,int256,int256,int256,uint256,uint256,uint256))
 * Components: quadrant, latitude, longitude, elevation, colorIndex, tree, generation.
 * The handler reads elevation/colorIndex/tree/generation (indexes 3-6).
 */
export function mockDecodeTokenId(tokenId: BigInt, tree: BigInt, generation: BigInt): void {
  // Explicit element construction (no .map closures in AssemblyScript).
  const tupleArray: Array<ethereum.Value> = [
    ethereum.Value.fromUnsignedBigInt(BigInt.fromI32(0)), // quadrant
    ethereum.Value.fromSignedBigInt(BigInt.fromI32(35000000)), // latitude
    ethereum.Value.fromSignedBigInt(BigInt.fromI32(139000000)), // longitude
    ethereum.Value.fromSignedBigInt(BigInt.fromI32(10)), // elevation
    ethereum.Value.fromUnsignedBigInt(BigInt.fromI32(1)), // colorIndex
    ethereum.Value.fromUnsignedBigInt(tree),
    ethereum.Value.fromUnsignedBigInt(generation),
  ];
  const tuple = changetype<ethereum.Tuple>(tupleArray);
  createMockedFunction(
    CONTRACT_ADDRESS,
    'decodeTokenId',
    'decodeTokenId(uint256):((uint256,int256,int256,int256,uint256,uint256,uint256))',
  )
    .withArgs([ethereum.Value.fromUnsignedBigInt(tokenId)])
    .returns([ethereum.Value.fromTuple(tuple)]);

  createMockedFunction(CONTRACT_ADDRESS, 'tokenTreeIndex', 'tokenTreeIndex(uint256):(uint256)')
    .withArgs([ethereum.Value.fromUnsignedBigInt(tokenId)])
    .returns([ethereum.Value.fromUnsignedBigInt(BigInt.fromI32(0))]);
}

/** Stamp common mock-event fields: contract address, tx identity, ordering. */
function stampEvent<T extends ethereum.Event>(
  event: T,
  timestamp: BigInt,
  logIndex: i32,
  txSeed: i32,
): T {
  event.address = CONTRACT_ADDRESS;
  event.block.timestamp = timestamp;
  event.transaction.hash = Bytes.fromI32(txSeed);
  event.logIndex = BigInt.fromI32(logIndex);
  return event;
}

export function createFumiMintedEvent(
  tokenId: BigInt,
  to: Address,
  from: Address,
  timestamp: BigInt,
  logIndex: i32,
  txSeed: i32,
): FumiMinted {
  const event = stampEvent(changetype<FumiMinted>(newMockEvent()), timestamp, logIndex, txSeed);
  event.parameters = new Array<ethereum.EventParam>();
  event.parameters.push(
    new ethereum.EventParam('tokenId', ethereum.Value.fromUnsignedBigInt(tokenId)),
  );
  event.parameters.push(new ethereum.EventParam('to', ethereum.Value.fromAddress(to)));
  event.parameters.push(new ethereum.EventParam('from', ethereum.Value.fromAddress(from)));
  event.parameters.push(new ethereum.EventParam('text', ethereum.Value.fromString('test')));
  event.parameters.push(new ethereum.EventParam('h3r6', ethereum.Value.fromString('r6')));
  event.parameters.push(new ethereum.EventParam('h3r8', ethereum.Value.fromString('r8')));
  event.parameters.push(new ethereum.EventParam('h3r10', ethereum.Value.fromString('r10')));
  event.parameters.push(new ethereum.EventParam('h3r12', ethereum.Value.fromString('r12')));
  return event;
}

export function createReferenceCreatedEvent(
  fromTokenId: BigInt,
  toTokenId: BigInt,
  distance: BigInt,
  isInitialReference: boolean,
  timestamp: BigInt,
  logIndex: i32,
  txSeed: i32,
): ReferenceCreated {
  const event = stampEvent(
    changetype<ReferenceCreated>(newMockEvent()),
    timestamp,
    logIndex,
    txSeed,
  );
  event.parameters = new Array<ethereum.EventParam>();
  event.parameters.push(
    new ethereum.EventParam('fromTokenId', ethereum.Value.fromUnsignedBigInt(fromTokenId)),
  );
  event.parameters.push(
    new ethereum.EventParam('toTokenId', ethereum.Value.fromUnsignedBigInt(toTokenId)),
  );
  event.parameters.push(
    new ethereum.EventParam('distance', ethereum.Value.fromUnsignedBigInt(distance)),
  );
  event.parameters.push(
    new ethereum.EventParam('isInitialReference', ethereum.Value.fromBoolean(isInitialReference)),
  );
  return event;
}

/**
 * UpdateNode(tokenId, owner, address[] referring, uint256[][] referringIds,
 * address[] referred, uint256[][] referredIds).
 * `referringContracts[i]` pairs with `referringTokenIds[i]`.
 */
export function createUpdateNodeEvent(
  tokenId: BigInt,
  owner: Address,
  referringContracts: Array<Address>,
  referringTokenIds: Array<Array<BigInt>>,
  timestamp: BigInt,
  logIndex: i32,
  txSeed: i32,
): UpdateNode {
  const event = stampEvent(changetype<UpdateNode>(newMockEvent()), timestamp, logIndex, txSeed);
  event.parameters = new Array<ethereum.EventParam>();
  event.parameters.push(
    new ethereum.EventParam('tokenId', ethereum.Value.fromUnsignedBigInt(tokenId)),
  );
  event.parameters.push(new ethereum.EventParam('owner', ethereum.Value.fromAddress(owner)));
  event.parameters.push(
    new ethereum.EventParam(
      '_address_referringList',
      ethereum.Value.fromAddressArray(referringContracts),
    ),
  );
  event.parameters.push(
    new ethereum.EventParam(
      '_tokenIds_referringList',
      ethereum.Value.fromUnsignedBigIntMatrix(referringTokenIds),
    ),
  );
  event.parameters.push(
    new ethereum.EventParam(
      '_address_referredList',
      ethereum.Value.fromAddressArray(new Array<Address>()),
    ),
  );
  event.parameters.push(
    new ethereum.EventParam(
      '_tokenIds_referredList',
      ethereum.Value.fromUnsignedBigIntMatrix(new Array<Array<BigInt>>()),
    ),
  );
  return event;
}

export function createTransferEvent(
  from: Address,
  to: Address,
  tokenId: BigInt,
  timestamp: BigInt,
  logIndex: i32,
  txSeed: i32,
): Transfer {
  const event = stampEvent(changetype<Transfer>(newMockEvent()), timestamp, logIndex, txSeed);
  event.parameters = new Array<ethereum.EventParam>();
  event.parameters.push(new ethereum.EventParam('from', ethereum.Value.fromAddress(from)));
  event.parameters.push(new ethereum.EventParam('to', ethereum.Value.fromAddress(to)));
  event.parameters.push(
    new ethereum.EventParam('tokenId', ethereum.Value.fromUnsignedBigInt(tokenId)),
  );
  return event;
}
