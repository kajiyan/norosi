import { expect } from 'chai';
import { ethers } from 'hardhat';
import type { GeoMath } from '../../typechain-types';

/**
 * GeoMath is referenced immutably by GeoRelationalNFT, and every relay's distance is written
 * on-chain with it. It had no test of its own, and V1's flat-plane shortcut was wrong away
 * from the equator, across the antimeridian and over long distances (Issue #426 follow-up).
 *
 * It is now the Haversine formula on the app's sphere (R = 6,371,000 m), and these tests hold
 * it to floating point anywhere on the globe. (The same integer arithmetic, replayed off-chain,
 * was compared with the reference over 1.6 million pairs; the samples here are the same kinds.)
 */
describe('GeoMath.calculateDistance vs floating-point Haversine', function () {
  this.timeout(120_000);

  let geoMath: GeoMath;

  const EARTH_RADIUS_M = 6_371_000;
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const millionths = (deg: number) => Math.round(deg * 1e6);
  const clampLat = (lat: number) => Math.max(-90, Math.min(90, lat));

  /**
   * The reference, in millionths of a degree. It is the Haversine distance written so that
   * floating point stays exact next to the antipode as well: with a = sin²(c/2) and
   * b = cos²(c/2) both computed as sums (nothing subtracted), c/2 = atan2(√a, √b).
   */
  function haversine(lat1: number, lon1: number, lat2: number, lon2: number): number {
    let dLon = Math.abs(lon2 - lon1);
    if (dLon > 180e6) dLon = 360e6 - dLon;
    const p = rad(Math.abs(lat2 - lat1) / 2e6);
    const l = rad(dLon / 2e6);
    const s = rad(Math.abs(lat1 + lat2) / 2e6);
    const a = Math.sin(p) ** 2 * Math.cos(l) ** 2 + Math.cos(s) ** 2 * Math.sin(l) ** 2;
    const b = Math.cos(p) ** 2 * Math.cos(l) ** 2 + Math.sin(s) ** 2 * Math.sin(l) ** 2;
    return 2 * EARTH_RADIUS_M * Math.atan2(Math.sqrt(a), Math.sqrt(b));
  }

  /** The app's own expression (packages/frontend/src/utils/gpsUtils.ts), for comparison. */
  function appHaversine(lat1: number, lon1: number, lat2: number, lon2: number): number {
    const [a, b, c, d] = [lat1, lon1, lat2, lon2].map((v) => v / 1e6);
    const x = Math.min(
      1,
      Math.sin(rad(c - a) / 2) ** 2 +
        Math.cos(rad(a)) * Math.cos(rad(c)) * Math.sin(rad(d - b) / 2) ** 2,
    );
    return EARTH_RADIUS_M * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
  }

  const onChain = async (p: number[]) =>
    Number(await geoMath.calculateDistance(p[0], p[1], p[2], p[3]));

  /** Largest difference, in metres, between the contract and the reference over `pairs`. */
  async function worstDifference(pairs: number[][]): Promise<number> {
    let worst = 0;
    for (const p of pairs) {
      // Two different coordinates are never reported as 0 m (see the last tests).
      const expected = Math.max(haversine(p[0], p[1], p[2], p[3]), 0.5);
      worst = Math.max(worst, Math.abs((await onChain(p)) - expected));
    }
    return worst;
  }

  // Deterministic pseudo-random numbers, so a failure is reproducible.
  let seed = 20261110;
  const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
  const pairs = (n: number, make: () => number[]) =>
    Array.from({ length: n }, () => make().map(millionths));

  before(async function () {
    geoMath = await (await ethers.getContractFactory('GeoMath')).deploy();
  });

  it('returns 0 for the same point', async function () {
    expect(await onChain([35_680_000, 139_760_000, 35_680_000, 139_760_000])).to.equal(0);
  });

  // The contract rounds to the metre, so 0.5 m is the best possible; 1 m is the bar.
  it('any two points on the globe: within 1 m', async function () {
    const sample = pairs(400, () => [
      rnd() * 180 - 90,
      rnd() * 360 - 180,
      rnd() * 180 - 90,
      rnd() * 360 - 180,
    ]);
    expect(await worstDifference(sample)).to.be.at.most(1);
  });

  it('relay-sized hops (up to ~33 km), at every latitude: within 1 m', async function () {
    const sample = pairs(400, () => {
      const lat = (rnd() * 180 - 90) * 0.98;
      const lon = rnd() * 360 - 180;
      const r = rnd() * 0.3;
      const t = rnd() * 2 * Math.PI;
      return [
        lat,
        lon,
        clampLat(lat + r * Math.sin(t)),
        lon + (r * Math.cos(t)) / Math.max(0.05, Math.cos(rad(lat))),
      ];
    });
    expect(await worstDifference(sample)).to.be.at.most(1);
  });

  it('a few metres apart: within 1 m', async function () {
    const sample = pairs(300, () => {
      const lat = (rnd() * 180 - 90) * 0.98;
      const lon = rnd() * 360 - 180;
      return [lat, lon, lat + (rnd() - 0.5) * 2e-4, lon + (rnd() - 0.5) * 2e-4];
    });
    expect(await worstDifference(sample)).to.be.at.most(1);
  });

  it('across the antimeridian: within 1 m (V1 turned 21 km into 38,331 km)', async function () {
    const sample = pairs(300, () => {
      const lat = (rnd() * 180 - 90) * 0.9;
      return [lat, 179 + rnd(), lat + (rnd() - 0.5), -179 - rnd()];
    });
    expect(await worstDifference(sample)).to.be.at.most(1);
    // Taveuni, Fiji straddles 180°: 0.2° of longitude, about 21 km.
    expect(await onChain([-16_800_000, 179_900_000, -16_800_000, -179_900_000])).to.be.within(
      21_000,
      21_500,
    );
  });

  it('near the poles: within 1 m (V1 returned 0 for east–west hops above 81°)', async function () {
    const sample = pairs(300, () => [
      85 + rnd() * 5,
      rnd() * 360 - 180,
      85 + rnd() * 5,
      rnd() * 360 - 180,
    ]);
    expect(await worstDifference(sample)).to.be.at.most(1);
    expect(await onChain([88_000_000, 10_000_000, 88_000_000, 15_000_000])).to.be.greaterThan(
      19_000,
    );
  });

  it('around the exact antipode, from metres to tens of kilometres: within 1 m', async function () {
    // A formula that computes sin²(c/2) and then takes asin loses the last metres here
    // (it saturated at πR within ~4 m of the antipode). cos²(c/2) is computed directly instead.
    for (const spread of [900, 400_000]) {
      const sample = Array.from({ length: 300 }, () => {
        const lat = Math.round((rnd() * 178 - 89) * 1e6);
        const lon = Math.round((rnd() * 358 - 179) * 1e6);
        const jitter = () => Math.round((rnd() * 2 - 1) * spread);
        return [
          lat,
          lon,
          Math.max(-90e6, Math.min(90e6, -lat + jitter())),
          (lon > 0 ? lon - 180e6 : lon + 180e6) + jitter(),
        ];
      });
      expect(await worstDifference(sample), `spread ${spread}`).to.be.at.most(1);
    }
    // 4 m from the antipode, where the earlier version returned πR = 20,015,087 m.
    expect(await onChain([-5_595_234, 151_742_692, 5_595_267, -28_257_315])).to.equal(20_015_083);
    // Exactly opposite points are half the circumference apart.
    expect(await onChain([35_000_000, 139_000_000, -35_000_000, -41_000_000])).to.equal(20_015_087);
  });

  it('agrees with the expression the app uses for its range rule', async function () {
    const sample = pairs(300, () => {
      const lat = (rnd() * 180 - 90) * 0.98;
      const lon = rnd() * 358 - 179;
      return [lat, lon, clampLat(lat + (rnd() - 0.5) * 0.6), lon + (rnd() - 0.5) * 0.6];
    });
    for (const p of sample) {
      expect(Math.abs((await onChain(p)) - appHaversine(p[0], p[1], p[2], p[3]))).to.be.at.most(1);
    }
  });

  it('known distances', async function () {
    const cases: [string, number[], number][] = [
      // label, [lat1, lon1, lat2, lon2] in degrees, great-circle km on this sphere
      ['Tokyo – London (V1: +19%)', [35.681236, 139.767125, 51.5074, -0.1278], 9_562],
      ['Tokyo – Osaka', [35.681236, 139.767125, 34.702485, 135.495951], 403],
      ['pole to pole', [90, 0, -90, 0], 20_015],
      ['a quarter of the equator', [0, 0, 0, 90], 10_008],
      ['half of the equator', [0, -180, 0, 0], 20_015],
    ];
    for (const [label, deg, km] of cases) {
      const p = deg.map(millionths);
      expect(Math.round((await onChain(p)) / 1000), label).to.equal(km);
      expect(Math.abs((await onChain(p)) - haversine(p[0], p[1], p[2], p[3])), label).to.be.at.most(
        1,
      );
    }
  });

  it('is symmetric', async function () {
    const a = [35_680_000, 139_760_000, 34_690_000, 135_500_000];
    expect(await onChain(a)).to.equal(await onChain([a[2], a[3], a[0], a[1]]));
    const b = [-16_800_000, 179_900_000, -16_900_000, -179_900_000];
    expect(await onChain(b)).to.equal(await onChain([b[2], b[3], b[0], b[1]]));
    expect(await onChain([0, 170_000_000, 0, -170_000_000])).to.equal(
      await onChain([0, 0, 0, 20_000_000]),
    );
  });

  it('two different coordinates are never 0 m apart (a relay always shows a distance)', async function () {
    // 0.11 m, 0.33 m and 0.44 m north; 0.09 m east: all below half a metre.
    for (const p of [
      [35_678_900, 139_766_100, 35_678_901, 139_766_100],
      [35_678_900, 139_766_100, 35_678_903, 139_766_100],
      [35_678_900, 139_766_100, 35_678_904, 139_766_100],
      [35_678_900, 139_766_100, 35_678_900, 139_766_101],
    ]) {
      expect(await onChain(p), p.join(',')).to.equal(1);
    }
    expect(await onChain([35_678_900, 139_766_100, 35_678_905, 139_766_100])).to.equal(1); // 0.56 m
    expect(await onChain([35_678_900, 139_766_100, 35_678_914, 139_766_100])).to.equal(2); // 1.56 m
    // Even at a pole, where every longitude is the same place.
    expect(await onChain([90_000_000, 0, 90_000_000, 123_000_000])).to.equal(1);
    // Only identical coordinates are 0.
    expect(await onChain([90_000_000, 5, 90_000_000, 5])).to.equal(0);
  });

  it('accepts the extreme coordinates the NFT contract allows, and nothing beyond them', async function () {
    await onChain([90_000_000, 180_000_000, -90_000_000, -180_000_000]);
    await onChain([-90_000_000, -180_000_000, 90_000_000, 180_000_000]);
    await onChain([90_000_000, -180_000_000, 90_000_000, 180_000_000]);
    // Out-of-range input reverts instead of returning a number that means nothing.
    await expect(geoMath.calculateDistance(91_000_000, 0, -91_000_000, 0)).to.be.reverted;
    await expect(geoMath.calculateDistance(0, 0, 0, 541_000_000)).to.be.reverted;
  });
});
