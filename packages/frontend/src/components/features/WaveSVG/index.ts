/**
 * WaveSVG module exports
 * SVG wave animation component matching Fumi.sol on-chain generation
 */

export { WaveSVG } from './WaveSVG';
export type { WaveSVGProps, WavePathData, WaveParams } from './types';
export { generateMainWavePaths, generateParentWavePaths, getCenteredStartX } from './waveGenerator';
export { getColorHex, COLOR_TABLE } from './constants';
