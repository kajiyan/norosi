import { latLngToCell, gridDisk } from 'h3-js';

/**
 * H3値を計算するインターface
 * 4-level H3 geospatial indexing (r6, r8, r10, r12)
 */
export interface H3Values {
  h3r6: string;
  h3r8: string;
  h3r10: string;
  h3r12: string;
}

/**
 * 拡張H3値インターface（隣接セルを含む）
 */
export interface H3ValuesWithNeighbors extends H3Values {
  h3r6Neighbors: string[];
  h3r8Neighbors: string[];
  h3r10Neighbors: string[];
  h3r12Neighbors: string[];
}

/**
 * 緯度経度からH3インデックスを計算する
 * @param latitude 緯度
 * @param longitude 経度
 * @returns H3値（解像度6、8、10、12）
 */
export function calculateH3Indices(latitude: number, longitude: number): H3Values {
  const h3r6 = latLngToCell(latitude, longitude, 6)
    .replace(/^0[xX]/, '')
    .toLowerCase();
  const h3r8 = latLngToCell(latitude, longitude, 8)
    .replace(/^0[xX]/, '')
    .toLowerCase();
  const h3r10 = latLngToCell(latitude, longitude, 10)
    .replace(/^0[xX]/, '')
    .toLowerCase();
  const h3r12 = latLngToCell(latitude, longitude, 12)
    .replace(/^0[xX]/, '')
    .toLowerCase();

  return { h3r6, h3r8, h3r10, h3r12 };
}

/**
 * 緯度経度からH3インデックスと隣接セルを計算する
 * @param latitude 緯度
 * @param longitude 経度
 * @param includeNeighbors 隣接セルも含めるか（デフォルト: false）
 * @returns H3値と隣接セル（解像度6、8、10、12）
 */
export function calculateH3IndicesWithNeighbors(
  latitude: number,
  longitude: number,
  includeNeighbors: boolean = false,
): H3ValuesWithNeighbors {
  // Calculate main H3 cells with 0x prefix for h3-js functions
  const h3r6WithPrefix = latLngToCell(latitude, longitude, 6);
  const h3r8WithPrefix = latLngToCell(latitude, longitude, 8);
  const h3r10WithPrefix = latLngToCell(latitude, longitude, 10);
  const h3r12WithPrefix = latLngToCell(latitude, longitude, 12);

  // Remove 0x prefix for subgraph compatibility
  const h3r6 = h3r6WithPrefix.replace(/^0[xX]/, '').toLowerCase();
  const h3r8 = h3r8WithPrefix.replace(/^0[xX]/, '').toLowerCase();
  const h3r10 = h3r10WithPrefix.replace(/^0[xX]/, '').toLowerCase();
  const h3r12 = h3r12WithPrefix.replace(/^0[xX]/, '').toLowerCase();

  const result: H3ValuesWithNeighbors = {
    h3r6,
    h3r8,
    h3r10,
    h3r12,
    h3r6Neighbors: [],
    h3r8Neighbors: [],
    h3r10Neighbors: [],
    h3r12Neighbors: [],
  };

  if (includeNeighbors) {
    // Get neighbors using gridDisk with k=1 (immediate neighbors only)
    // gridDisk includes the center cell, so we filter it out
    const r6Disk = gridDisk(h3r6WithPrefix, 1);
    const r8Disk = gridDisk(h3r8WithPrefix, 1);
    const r10Disk = gridDisk(h3r10WithPrefix, 1);
    const r12Disk = gridDisk(h3r12WithPrefix, 1);

    // Remove center cell and 0x prefix from neighbors for subgraph compatibility
    result.h3r6Neighbors = r6Disk
      .filter((n: string) => n !== h3r6WithPrefix)
      .map((n: string) => n.replace(/^0[xX]/, '').toLowerCase());
    result.h3r8Neighbors = r8Disk
      .filter((n: string) => n !== h3r8WithPrefix)
      .map((n: string) => n.replace(/^0[xX]/, '').toLowerCase());
    result.h3r10Neighbors = r10Disk
      .filter((n: string) => n !== h3r10WithPrefix)
      .map((n: string) => n.replace(/^0[xX]/, '').toLowerCase());
    result.h3r12Neighbors = r12Disk
      .filter((n: string) => n !== h3r12WithPrefix)
      .map((n: string) => n.replace(/^0[xX]/, '').toLowerCase());
  }

  return result;
}
