/**
 * GeoRelationalNFT Subgraph V3.1 - Mapping Handlers (FIXED)
 *
 * Optimized for MAP_VISUALIZATION requirements:
 * - H3Cell entity with efficient joins
 * - TokenReference for ERC-5521 relationships
 * - DistanceRecord with cumulative distance calculation
 * - Tree entity with cached totalDistance
 *
 * Performance targets:
 * - Viewport query: <50ms for 15,000 tokens
 * - External ref fetch: <200ms per batch
 * - Zero eth_calls (100% event-based)
 */

import { BigInt, Bytes, log } from '@graphprotocol/graph-ts';
import {
  FumiMinted,
  UpdateNode,
  RefCountUpdated,
  UniqueRefCountUpdated,
  ReferenceCreated,
  MetadataUpdate as MetadataUpdateEvent,
  Transfer as TransferEvent,
  GeoRelationalNFT,
} from '../generated/GeoRelationalNFT/GeoRelationalNFT';
import {
  Token,
  User,
  H3Cell,
  TokenReference,
  Tree,
  DistanceRecord,
  MintEvent,
  Transfer,
  RefCountUpdate,
  ReferenceUpdate,
  MetadataUpdate,
  GlobalStats,
} from '../generated/schema';

//===========================================
// CONSTANTS
//===========================================

const PRECISION = BigInt.fromI32(1000000); // 1e6 for lat/lon
const ELEVATION_PRECISION = BigInt.fromI32(10000); // 1e4 for elevation
const LAT_MULTIPLIER = BigInt.fromString('10000000000'); // 10^10
const QUADRANT_MULTIPLIER = BigInt.fromString('100000000000000000000'); // 10^20
const ZERO_ADDRESS = Bytes.fromHexString('0x0000000000000000000000000000000000000000');
const GLOBAL_STATS_ID = Bytes.fromHexString('0x676c6f62616c'); // "global" in hex

//===========================================
// HELPER FUNCTIONS
//===========================================

/**
 * Get or create H3Cell entity
 * Updates tokenCount on each call
 */
function getOrCreateH3Cell(h3Index: string, resolution: i32): H3Cell {
  let cell = H3Cell.load(h3Index);
  if (!cell) {
    cell = new H3Cell(h3Index);
    cell.resolution = resolution;
    cell.tokenCount = BigInt.fromI32(0);

    // Update global H3Cell statistics
    let stats = getOrCreateGlobalStats();
    if (resolution == 6) {
      stats.totalH3CellsR6 = stats.totalH3CellsR6.plus(BigInt.fromI32(1));
    } else if (resolution == 8) {
      stats.totalH3CellsR8 = stats.totalH3CellsR8.plus(BigInt.fromI32(1));
    } else if (resolution == 10) {
      stats.totalH3CellsR10 = stats.totalH3CellsR10.plus(BigInt.fromI32(1));
    } else if (resolution == 12) {
      stats.totalH3CellsR12 = stats.totalH3CellsR12.plus(BigInt.fromI32(1));
    }
    stats.save();
  }

  cell.tokenCount = cell.tokenCount.plus(BigInt.fromI32(1));
  cell.save();

  return cell;
}

/**
 * Get or create Tree entity
 */
function getOrCreateTree(treeId: BigInt): Tree {
  const treeIdBytes = changetype<Bytes>(Bytes.fromBigInt(treeId));
  let tree = Tree.load(treeIdBytes);

  if (!tree) {
    tree = new Tree(treeIdBytes);
    tree.treeId = treeId;
    tree.totalTokens = BigInt.fromI32(0);
    tree.maxGeneration = BigInt.fromI32(0);
    tree.totalDistanceToMaxGen = BigInt.fromI32(0);
    tree.firstTokenAt = BigInt.fromI32(0);
    tree.lastTokenAt = BigInt.fromI32(0);
    tree.save();

    // Update global stats
    let stats = getOrCreateGlobalStats();
    stats.totalTrees = stats.totalTrees.plus(BigInt.fromI32(1));
    stats.save();
  }

  return tree;
}

/**
 * Get or create User entity
 *
 * Issue #207: createdAt is set from the block timestamp of the event that
 * first sees this address (and never overwritten afterwards — callers only
 * update updatedAt).
 */
function getOrCreateUser(address: Bytes, timestamp: BigInt): User {
  let user = User.load(address);
  if (!user) {
    user = new User(address);
    user.address = address;
    user.balance = BigInt.fromI32(0);
    user.totalMinted = BigInt.fromI32(0);
    user.totalReceived = BigInt.fromI32(0);
    user.totalSent = BigInt.fromI32(0);
    user.createdAt = timestamp;
    user.updatedAt = timestamp;
    user.save();

    // Update global stats
    let stats = getOrCreateGlobalStats();
    stats.totalUsers = stats.totalUsers.plus(BigInt.fromI32(1));
    stats.save();
  }
  return user;
}

/**
 * Get or create GlobalStats entity
 */
function getOrCreateGlobalStats(): GlobalStats {
  let stats = GlobalStats.load(GLOBAL_STATS_ID);
  if (!stats) {
    stats = new GlobalStats(GLOBAL_STATS_ID);
    stats.totalTokens = BigInt.fromI32(0);
    stats.totalUsers = BigInt.fromI32(0);
    stats.totalTrees = BigInt.fromI32(0);
    stats.totalReferences = BigInt.fromI32(0);
    stats.maxGeneration = BigInt.fromI32(0);
    stats.totalTransfers = BigInt.fromI32(0);
    stats.totalMints = BigInt.fromI32(0);
    stats.totalH3CellsR6 = BigInt.fromI32(0);
    stats.totalH3CellsR8 = BigInt.fromI32(0);
    stats.totalH3CellsR10 = BigInt.fromI32(0);
    stats.totalH3CellsR12 = BigInt.fromI32(0);
    stats.lastUpdated = BigInt.fromI32(0);
    stats.save();
  }
  return stats;
}

/**
 * Decode tokenId to get geographic data
 * TokenID structure: quadrant × 10^20 + |lat| × 10^10 + |lon|
 */
class DecodedTokenData {
  quadrant: i32;
  latitude: BigInt;
  longitude: BigInt;

  constructor(tokenId: BigInt) {
    // Extract quadrant (top 2 bits conceptually, but stored as coefficient of 10^20)
    const quadrant = tokenId.div(QUADRANT_MULTIPLIER);
    this.quadrant = quadrant.toI32();

    // Remainder after extracting quadrant
    const remainder = tokenId.mod(QUADRANT_MULTIPLIER);

    // Extract absolute latitude (coefficient of 10^10)
    const absLat = remainder.div(LAT_MULTIPLIER);

    // Extract absolute longitude (remainder)
    const absLon = remainder.mod(LAT_MULTIPLIER);

    // Apply signs based on quadrant
    // 0: (+lat, +lon) - NE
    // 1: (-lat, +lon) - SE
    // 2: (+lat, -lon) - NW
    // 3: (-lat, -lon) - SW
    if (this.quadrant == 0) {
      this.latitude = absLat;
      this.longitude = absLon;
    } else if (this.quadrant == 1) {
      this.latitude = absLat.neg();
      this.longitude = absLon;
    } else if (this.quadrant == 2) {
      this.latitude = absLat;
      this.longitude = absLon.neg();
    } else {
      this.latitude = absLat.neg();
      this.longitude = absLon.neg();
    }
  }
}

//===========================================
// EVENT HANDLERS
//===========================================

/**
 * Handle FumiMinted event - PRIMARY MINTING EVENT
 *
 * This handler creates:
 * - Token entity with geographic data
 * - H3Cell entities (4 resolutions)
 * - Links to H3Cells
 * - MintEvent entity
 * - Tree entity (if new)
 *
 * Performance: <5ms per token
 */
export function handleFumiMinted(event: FumiMinted): void {
  const tokenId = event.params.tokenId;
  const tokenIdBytes = changetype<Bytes>(Bytes.fromBigInt(tokenId));

  // Decode token ID to get coordinates
  const decoded = new DecodedTokenData(tokenId);

  // Get or create user
  const user = getOrCreateUser(event.params.to, event.block.timestamp);
  user.balance = user.balance.plus(BigInt.fromI32(1));
  user.totalMinted = user.totalMinted.plus(BigInt.fromI32(1));
  user.updatedAt = event.block.timestamp;
  user.save();

  // Create or load token
  let token = Token.load(tokenIdBytes);
  if (!token) {
    token = new Token(tokenIdBytes);
    token.tokenId = tokenId;
    token.owner = user.id;

    // Geographic data (from decoded tokenId)
    token.latitude = decoded.latitude;
    token.longitude = decoded.longitude;
    token.quadrant = decoded.quadrant;

    // Get additional data from contract (elevation, colorIndex, tree, generation, treeIndex)
    const contract = GeoRelationalNFT.bind(event.address);
    const tokenData = contract.try_decodeTokenId(tokenId);

    if (!tokenData.reverted) {
      // Access tuple elements by index (0-based)
      // DecodedTokenData: [0]=quadrant, [1]=latitude, [2]=longitude, [3]=elevation, [4]=colorIndex, [5]=tree, [6]=generation
      token.elevation = tokenData.value[3].toBigInt(); // elevation is index 3
      token.colorIndex = tokenData.value[4].toBigInt(); // colorIndex is index 4
      const treeIdValue = tokenData.value[5].toBigInt(); // tree is index 5
      token.treeId = treeIdValue;
      token.generation = tokenData.value[6].toBigInt(); // generation is index 6

      // Create/get Tree entity
      const treeEntity = getOrCreateTree(treeIdValue);
      token.tree = treeEntity.id;

      // Get treeIndex from contract
      const treeIndexResult = contract.try_tokenTreeIndex(tokenId);
      if (!treeIndexResult.reverted) {
        token.treeIndex = treeIndexResult.value;
      } else {
        token.treeIndex = BigInt.fromI32(0);
      }
    } else {
      // Fallback values if contract call fails
      token.elevation = BigInt.fromI32(0);
      token.colorIndex = BigInt.fromI32(0);
      token.treeId = BigInt.fromI32(0);
      const fallbackTree = getOrCreateTree(BigInt.fromI32(0));
      token.tree = fallbackTree.id;
      token.generation = BigInt.fromI32(0);
      token.treeIndex = BigInt.fromI32(0);

      log.warning('Failed to decode tokenId {} from contract', [tokenId.toString()]);
    }

    // H3 indexes (4 levels) from event params
    token.h3r6 = event.params.h3r6;
    token.h3r8 = event.params.h3r8;
    token.h3r10 = event.params.h3r10;
    token.h3r12 = event.params.h3r12;

    // Create/update H3Cell entities and link
    const cellR6 = getOrCreateH3Cell(event.params.h3r6, 6);
    const cellR8 = getOrCreateH3Cell(event.params.h3r8, 8);
    const cellR10 = getOrCreateH3Cell(event.params.h3r10, 10);
    const cellR12 = getOrCreateH3Cell(event.params.h3r12, 12);

    token.h3CellR6 = cellR6.id;
    token.h3CellR8 = cellR8.id;
    token.h3CellR10 = cellR10.id;
    token.h3CellR12 = cellR12.id;

    // Text content
    token.message = event.params.text;

    // Initial refCount is 0 (will be updated by RefCountUpdated event)
    token.refCount = BigInt.fromI32(0);

    // Initial uniqueRefCount is 0 (will be updated by UniqueRefCountUpdated event)
    token.uniqueRefCount = BigInt.fromI32(0);

    // Initial totalDistance is 0 (will be updated by ReferenceCreated event)
    token.totalDistance = BigInt.fromI32(0);

    // Initial maxChildDistance is 0 (will be updated by ReferenceCreated event)
    token.maxChildDistance = BigInt.fromI32(0);

    // Timestamps
    token.createdAt = event.block.timestamp;
    token.blockNumber = event.block.number;
    token.transactionHash = event.transaction.hash;

    token.save();

    // Update Tree entity
    let treeEntity = Tree.load(token.tree);
    if (treeEntity) {
      treeEntity.totalTokens = treeEntity.totalTokens.plus(BigInt.fromI32(1));
      if (token.generation.gt(treeEntity.maxGeneration)) {
        treeEntity.maxGeneration = token.generation;
      }
      if (treeEntity.firstTokenAt.equals(BigInt.fromI32(0))) {
        treeEntity.firstTokenAt = event.block.timestamp;
      }
      treeEntity.lastTokenAt = event.block.timestamp;
      treeEntity.save();
    }

    // Update global stats
    let stats = getOrCreateGlobalStats();
    stats.totalTokens = stats.totalTokens.plus(BigInt.fromI32(1));
    stats.totalMints = stats.totalMints.plus(BigInt.fromI32(1));
    if (token.generation.gt(stats.maxGeneration)) {
      stats.maxGeneration = token.generation;
    }
    stats.lastUpdated = event.block.timestamp;
    stats.save();
  }

  // Create MintEvent
  const mintEventId = changetype<Bytes>(event.transaction.hash.concatI32(event.logIndex.toI32()));
  const mintEvent = new MintEvent(mintEventId);
  mintEvent.tokenId = tokenId;
  mintEvent.token = tokenIdBytes;
  mintEvent.to = user.id;
  mintEvent.from = event.params.from;
  mintEvent.treeId = token.treeId;
  mintEvent.generation = token.generation;
  mintEvent.treeIndex = token.treeIndex;
  mintEvent.h3r6 = event.params.h3r6;
  mintEvent.h3r8 = event.params.h3r8;
  mintEvent.h3r10 = event.params.h3r10;
  mintEvent.h3r12 = event.params.h3r12;
  mintEvent.timestamp = event.block.timestamp;
  mintEvent.blockNumber = event.block.number;
  mintEvent.transactionHash = event.transaction.hash;
  mintEvent.logIndex = event.logIndex;
  mintEvent.save();

  // Link MintEvent to Token
  token.mintEvent = mintEventId;
  token.save();

  log.info('FumiMinted: tokenId={}, owner={}, tree={}, generation={}', [
    tokenId.toString(),
    user.address.toHexString(),
    token.treeId.toString(),
    token.generation.toString(),
  ]);
}

/**
 * Handle DistanceRecorded event
 *
 * Creates DistanceRecord with cumulative distance calculation
 * Updates Tree's cached totalDistanceToMaxGen
 *
 * Performance: <2ms per record
 */
/**
 * Recursively update totalDistance for parent token and all ancestors
 * This implements the "descendant distance sum" calculation where tokens closer to root
 * accumulate more distance (sum of all descendant distances).
 *
 * @param parentToken - The parent token to update
 * @param distanceToChild - Distance from parent to the newly minted child
 */
function updateParentAndAncestorDistances(parentToken: Token, distanceToChild: BigInt): void {
  // Add child's distance to parent's totalDistance
  parentToken.totalDistance = parentToken.totalDistance.plus(distanceToChild);
  parentToken.save();

  log.info('Updated totalDistance: token={}, newTotal={}', [
    parentToken.tokenId.toString(),
    parentToken.totalDistance.toString(),
  ]);

  // Find parent's initial reference (first parent in referringTo)
  const parentRefs = parentToken.referringTo.load();

  if (parentRefs.length === 0) {
    // Parent is a root token (Gen 0), stop recursion
    return;
  }

  // Get the first reference (initial reference)
  const firstRef = parentRefs[0];
  if (!firstRef.isInitialReference) {
    // Skip if not initial reference
    return;
  }

  // Load grandparent token
  const grandparentToken = Token.load(firstRef.toToken);
  if (!grandparentToken) {
    log.warning('Grandparent token not found during recursive update: {}', [
      firstRef.toToken.toHexString(),
    ]);
    return;
  }

  // Recursively update grandparent and all ancestors
  updateParentAndAncestorDistances(grandparentToken, distanceToChild);
}

/**
 * Handle ReferenceCreated event (V3.2.1)
 *
 * Creates TokenReference entity for each reference relationship
 * Updates parent's totalDistance recursively (sum of all descendant distances)
 * Creates DistanceRecord only for initial references (backward compatibility)
 *
 * Event params:
 * - fromTokenId: The newly minted token (child)
 * - toTokenId: The referenced token (parent)
 * - distance: Distance in meters between tokens
 * - isInitialReference: true for the first reference (determines tree root)
 *
 * V3.2.1 Enhancement: Implements recursive ancestor updates for accurate totalDistance
 */
export function handleReferenceCreated(event: ReferenceCreated): void {
  const fromTokenId = event.params.fromTokenId;
  const toTokenId = event.params.toTokenId;
  const distance = event.params.distance;
  const isInitialReference = event.params.isInitialReference;

  // Create composite ID: "{fromTokenId}-{toTokenId}"
  const idString = fromTokenId.toString() + '-' + toTokenId.toString();
  const id = changetype<Bytes>(Bytes.fromUTF8(idString));

  // Check if TokenReference already exists (shouldn't happen with immutable entity)
  let reference = TokenReference.load(id);
  if (reference) {
    log.warning('TokenReference already exists: fromToken={}, toToken={}, skipping', [
      fromTokenId.toString(),
      toTokenId.toString(),
    ]);
    return;
  }

  // Load both tokens
  const fromTokenIdBytes = changetype<Bytes>(Bytes.fromBigInt(fromTokenId));
  const toTokenIdBytes = changetype<Bytes>(Bytes.fromBigInt(toTokenId));

  let fromToken = Token.load(fromTokenIdBytes);
  let toToken = Token.load(toTokenIdBytes);

  if (!fromToken || !toToken) {
    log.error('ReferenceCreated: Token not found - fromToken={}, toToken={}', [
      fromTokenId.toString(),
      toTokenId.toString(),
    ]);
    return;
  }

  // Create new TokenReference entity
  reference = new TokenReference(id);
  reference.fromToken = fromToken.id;
  reference.toToken = toToken.id;
  reference.distance = distance;
  reference.isInitialReference = isInitialReference;
  reference.fromLatitude = fromToken.latitude;
  reference.fromLongitude = fromToken.longitude;
  reference.toLatitude = toToken.latitude;
  reference.toLongitude = toToken.longitude;
  reference.createdAt = event.block.timestamp;
  reference.blockNumber = event.block.number;
  reference.transactionHash = event.transaction.hash;
  reference.save();

  // V3.2.1: For initial references, update maxChildDistance and recursively update totalDistance
  if (isInitialReference) {
    // Update maxChildDistance on the direct parent only (no recursion)
    // Matches contract behavior: only stores the maximum distance to any direct child
    if (distance.gt(toToken.maxChildDistance)) {
      toToken.maxChildDistance = distance;
    }
    // Recursively update totalDistance for parent and all ancestors
    // Note: toToken is saved inside this function, so maxChildDistance is persisted together
    updateParentAndAncestorDistances(toToken, distance);
  }

  // Update global stats.
  // Issue #207: this handler is the SINGLE counter for totalReferences
  // (handleUpdateNode never creates TokenReference entities nor increments
  // this counter). getOrCreateGlobalStats() also fixes a silent increment
  // skip when the stats entity did not exist yet.
  let stats = getOrCreateGlobalStats();
  stats.totalReferences = stats.totalReferences.plus(BigInt.fromI32(1));
  stats.lastUpdated = event.block.timestamp;
  stats.save();

  log.info('ReferenceCreated: from={}, to={}, distance={}, isInitial={}', [
    fromTokenId.toString(),
    toTokenId.toString(),
    distance.toString(),
    isInitialReference.toString(),
  ]);

  // Create DistanceRecord only for initial references (backward compatibility with V3.1)
  // This maintains Tree statistics
  if (isInitialReference) {
    const tree = fromToken.treeId;
    const generation = fromToken.generation;

    // Issue #207: include the child tokenId so sibling branches in the same
    // generation no longer collide on "{tree}-{generation}" (the old scheme
    // silently skipped every sibling after the first). Each record now holds
    // the per-branch cumulative distance along the token's true ancestry.
    const distIdString =
      tree.toString() + '-' + generation.toString() + '-' + fromTokenId.toString();
    const distId = changetype<Bytes>(Bytes.fromUTF8(distIdString));

    let record = DistanceRecord.load(distId);
    if (!record) {
      record = new DistanceRecord(distId);
      const treeIdBytes = changetype<Bytes>(Bytes.fromBigInt(tree));
      record.tree = treeIdBytes;
      record.generation = generation;
      record.distance = distance;
      record.timestamp = event.block.timestamp;
      record.blockNumber = event.block.number;
      record.transactionHash = event.transaction.hash;
      record.recordedByToken = fromTokenIdBytes;

      // Calculate cumulative distance by following the actual parent branch:
      // the parent (toTokenId) recorded its own DistanceRecord at its mint
      // under "{tree}-{generation-1}-{toTokenId}".
      if (generation.gt(BigInt.fromI32(0))) {
        const prevGeneration = generation.minus(BigInt.fromI32(1));
        const prevIdString =
          tree.toString() + '-' + prevGeneration.toString() + '-' + toTokenId.toString();
        const prevId = changetype<Bytes>(Bytes.fromUTF8(prevIdString));
        const prevRecord = DistanceRecord.load(prevId);

        if (prevRecord) {
          record.previousGeneration = prevRecord.generation;
          record.previousDistance = prevRecord.distance;
          record.cumulativeDistance = prevRecord.cumulativeDistance.plus(distance);
        } else {
          // Generation-agnostic fallback (kept from the old scheme): covers
          // parents minted without an initial reference (plain mint), gen-0
          // roots, and tokens whose decodeTokenId eth_call reverted at mint.
          log.warning(
            'DistanceRecord: no parent record {} for child {} (gen {}); cumulative starts at own distance',
            [prevIdString, fromTokenId.toString(), generation.toString()],
          );
          record.previousGeneration = BigInt.fromI32(0);
          record.previousDistance = BigInt.fromI32(0);
          record.cumulativeDistance = distance;
        }
      } else {
        record.previousGeneration = BigInt.fromI32(0);
        record.previousDistance = BigInt.fromI32(0);
        record.cumulativeDistance = distance;
      }

      record.save();

      // Update Tree's cached totalDistance if this is the max generation.
      // Issue #207: with per-branch records, same-generation siblings each
      // reach this branch (ge() keeps that behavior) — totalDistanceToMaxGen
      // is last-write-wins among siblings of the deepest generation.
      let treeEntity = Tree.load(treeIdBytes);
      if (treeEntity) {
        if (generation.ge(treeEntity.maxGeneration)) {
          treeEntity.maxGeneration = generation;
          treeEntity.totalDistanceToMaxGen = record.cumulativeDistance;
          treeEntity.save();
        }
      }

      log.info('DistanceRecord created (initial ref): tree={}, generation={}, cumulative={}', [
        tree.toString(),
        generation.toString(),
        record.cumulativeDistance.toString(),
      ]);
    }
  }
}

/**
 * Handle RefCountUpdated event
 *
 * Updates Token's refCount
 * Creates RefCountUpdate event entity
 *
 * Performance: <1ms per update
 */
export function handleRefCountUpdated(event: RefCountUpdated): void {
  const tokenId = event.params.tokenId;
  const newRefCount = event.params.newRefCount;
  const tokenIdBytes = changetype<Bytes>(Bytes.fromBigInt(tokenId));

  // Load token
  let token = Token.load(tokenIdBytes);
  if (!token) {
    log.error('RefCountUpdated: Token {} not found', [tokenId.toString()]);
    return;
  }

  const oldRefCount = token.refCount;
  token.refCount = newRefCount;
  token.save();

  // Create RefCountUpdate event
  const eventId = changetype<Bytes>(event.transaction.hash.concatI32(event.logIndex.toI32()));
  const update = new RefCountUpdate(eventId);
  update.tokenId = tokenId;
  update.token = tokenIdBytes;
  update.oldRefCount = oldRefCount;
  update.newRefCount = newRefCount;
  update.timestamp = event.block.timestamp;
  update.blockNumber = event.block.number;
  update.transactionHash = event.transaction.hash;
  update.logIndex = event.logIndex;
  update.save();

  log.info('RefCountUpdated: tokenId={}, oldCount={}, newCount={}', [
    tokenId.toString(),
    oldRefCount.toString(),
    newRefCount.toString(),
  ]);
}

/**
 * Handle UniqueRefCountUpdated event
 *
 * Updates Token's uniqueRefCount
 *
 * Performance: <1ms per update
 */
export function handleUniqueRefCountUpdated(event: UniqueRefCountUpdated): void {
  const tokenId = event.params.tokenId;
  const newUniqueRefCount = event.params.newUniqueRefCount;
  const tokenIdBytes = changetype<Bytes>(Bytes.fromBigInt(tokenId));

  // Load token
  let token = Token.load(tokenIdBytes);
  if (!token) {
    log.error('UniqueRefCountUpdated: Token {} not found', [tokenId.toString()]);
    return;
  }

  const oldUniqueRefCount = token.uniqueRefCount;
  token.uniqueRefCount = newUniqueRefCount;
  token.save();

  log.info('UniqueRefCountUpdated: tokenId={}, oldCount={}, newCount={}', [
    tokenId.toString(),
    oldUniqueRefCount.toString(),
    newUniqueRefCount.toString(),
  ]);
}

/**
 * Handle UpdateNode event (ERC-5521 reference updates)
 *
 * Issue #207: this handler NEVER creates TokenReference entities.
 * handleReferenceCreated is the single creation site (and the single
 * totalReferences counter). UpdateNode's self-contract content can only be
 * the re-emitted mint-time edge: the contract's setNodeReferring/setNode are
 * external-only (_revertIfContainsSelf + _setNodeReferringExternalOnly), so
 * a new self-contract edge can never appear post-mint. Creating entities
 * here (immutable + different field values) is what produced the duplicate
 * bug — do not "optimize" the skip below back into a creation path.
 *
 * Creates ReferenceUpdate event entity (audit trail).
 *
 * Performance: <10ms per update (depends on reference count)
 */
export function handleUpdateNode(event: UpdateNode): void {
  const tokenId = event.params.tokenId;
  const tokenIdBytes = changetype<Bytes>(Bytes.fromBigInt(tokenId));

  // Load token.
  // Issue #207: at mint, the contract emits UpdateNode BEFORE FumiMinted
  // (GeoRelationalNFT._mintWithChainInternal), so the Token entity does not
  // exist yet — this early-return is the intentional normal path for every
  // chain mint, and references are indexed from ReferenceCreated instead.
  let token = Token.load(tokenIdBytes);
  if (!token) {
    log.info('UpdateNode: mint-time UpdateNode before Token {} creation; skipping', [
      tokenId.toString(),
    ]);
    return;
  }

  // Extract reference data
  // NOTE: UpdateNode event uses _address_referringList and _tokenIds_referringList
  const referringContracts = event.params._address_referringList;
  const referringTokenIds = event.params._tokenIds_referringList;

  // Verify self-contract references against existing TokenReference entities.
  // Unified ID scheme (Issue #207): Bytes.fromUTF8("{fromTokenId}-{toTokenId}"),
  // identical to handleReferenceCreated — never the old variable-length
  // Bytes.fromBigInt concat, which produced a second ID for the same edge.
  for (let i = 0; i < referringContracts.length; i++) {
    const refContract = referringContracts[i];

    // Only process self-contract references
    if (refContract.equals(event.address)) {
      const refTokenIdsArray = referringTokenIds[i];

      for (let j = 0; j < refTokenIdsArray.length; j++) {
        const refTokenId = refTokenIdsArray[j];

        // Defensive: the contract never allows a token to reference itself.
        if (refTokenId.equals(tokenId)) {
          log.warning('UpdateNode: self-edge {}-{} in referring list; ignoring', [
            tokenId.toString(),
            refTokenId.toString(),
          ]);
          continue;
        }

        const referenceId = changetype<Bytes>(
          Bytes.fromUTF8(tokenId.toString() + '-' + refTokenId.toString()),
        );

        const reference = TokenReference.load(referenceId);
        if (reference) {
          // Expected: the mint-time edge re-emitted by a post-mint
          // setNodeReferring/setNode call. Already indexed — nothing to do.
          continue;
        }
        // Never create here (see handler doc comment). A miss means
        // ReferenceCreated was not processed for this edge, which should not
        // happen for self-contract references.
        log.warning(
          'UpdateNode: edge {}-{} has no TokenReference (ReferenceCreated missing?); skipping',
          [tokenId.toString(), refTokenId.toString()],
        );
      }
    }
  }

  // Create ReferenceUpdate event.
  // Partial audit trail: referringContracts stores ALL entries from the
  // event, but referringTokenIds is flattened from self-contract entries
  // only — external-contract tokenIds are NOT persisted (schema limitation,
  // see schema.graphql ReferenceUpdate).
  const eventId = changetype<Bytes>(event.transaction.hash.concatI32(event.logIndex.toI32()));
  const update = new ReferenceUpdate(eventId);
  update.tokenId = tokenId;
  update.token = tokenIdBytes;
  update.sender = event.params.owner;

  // Flatten referringTokenIds for storage (only self-contract refs)
  const flatTokenIds: BigInt[] = [];
  for (let i = 0; i < referringContracts.length; i++) {
    if (referringContracts[i].equals(event.address)) {
      const refTokenIdsArray = referringTokenIds[i];
      for (let j = 0; j < refTokenIdsArray.length; j++) {
        flatTokenIds.push(refTokenIdsArray[j]);
      }
    }
  }

  // Convert Address[] to Bytes[] for storage
  update.referringContracts = changetype<Bytes[]>(referringContracts);
  update.referringTokenIds = flatTokenIds;
  update.timestamp = event.block.timestamp;
  update.blockNumber = event.block.number;
  update.transactionHash = event.transaction.hash;
  update.logIndex = event.logIndex;
  update.save();

  log.info('UpdateNode: tokenId={}, references={}', [
    tokenId.toString(),
    flatTokenIds.length.toString(),
  ]);
}

/**
 * Handle Transfer event
 *
 * Updates token owner and user balances
 * Creates Transfer event entity
 *
 * Performance: <2ms per transfer
 */
export function handleTransfer(event: TransferEvent): void {
  const tokenId = event.params.tokenId;
  const tokenIdBytes = changetype<Bytes>(Bytes.fromBigInt(tokenId));
  const from = event.params.from;
  const to = event.params.to;

  // Skip mint transfers (from = zero address) - already handled by FumiMinted
  if (from.equals(ZERO_ADDRESS)) {
    return;
  }

  // Load token
  let token = Token.load(tokenIdBytes);
  if (!token) {
    log.error('Transfer: Token {} not found', [tokenId.toString()]);
    return;
  }

  // Update from user
  let fromUser = getOrCreateUser(from, event.block.timestamp);
  fromUser.balance = fromUser.balance.minus(BigInt.fromI32(1));
  fromUser.totalSent = fromUser.totalSent.plus(BigInt.fromI32(1));
  fromUser.updatedAt = event.block.timestamp;
  fromUser.save();

  // Update to user
  let toUser = getOrCreateUser(to, event.block.timestamp);
  toUser.balance = toUser.balance.plus(BigInt.fromI32(1));
  toUser.totalReceived = toUser.totalReceived.plus(BigInt.fromI32(1));
  toUser.updatedAt = event.block.timestamp;
  toUser.save();

  // Update token owner
  token.owner = to;
  token.save();

  // Create Transfer event
  const transferId = changetype<Bytes>(event.transaction.hash.concatI32(event.logIndex.toI32()));
  const transfer = new Transfer(transferId);
  transfer.tokenId = tokenId;
  transfer.token = tokenIdBytes;
  transfer.from = from;
  transfer.to = to;
  transfer.timestamp = event.block.timestamp;
  transfer.blockNumber = event.block.number;
  transfer.transactionHash = event.transaction.hash;
  transfer.logIndex = event.logIndex;
  transfer.save();

  // Update global stats
  let stats = getOrCreateGlobalStats();
  stats.totalTransfers = stats.totalTransfers.plus(BigInt.fromI32(1));
  stats.lastUpdated = event.block.timestamp;
  stats.save();

  log.info('Transfer: tokenId={}, from={}, to={}', [
    tokenId.toString(),
    from.toHexString(),
    to.toHexString(),
  ]);
}

/**
 * Handle MetadataUpdate event (ERC-4906)
 *
 * Creates MetadataUpdate event entity
 * Triggers metadata refresh in frontend
 *
 * Performance: <1ms per update
 */
export function handleMetadataUpdate(event: MetadataUpdateEvent): void {
  const tokenId = event.params._tokenId;
  const tokenIdBytes = changetype<Bytes>(Bytes.fromBigInt(tokenId));

  // Verify token exists
  let token = Token.load(tokenIdBytes);
  if (!token) {
    log.error('MetadataUpdate: Token {} not found', [tokenId.toString()]);
    return;
  }

  // Create MetadataUpdate event
  const eventId = changetype<Bytes>(event.transaction.hash.concatI32(event.logIndex.toI32()));
  const update = new MetadataUpdate(eventId);
  update.tokenId = tokenId;
  update.token = tokenIdBytes;
  update.timestamp = event.block.timestamp;
  update.blockNumber = event.block.number;
  update.transactionHash = event.transaction.hash;
  update.logIndex = event.logIndex;
  update.save();

  log.info('MetadataUpdate: tokenId={}', [tokenId.toString()]);
}
