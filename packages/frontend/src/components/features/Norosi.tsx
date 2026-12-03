import { useFrame } from '@react-three/fiber';
import { useRef, useMemo, useEffect, useState } from 'react';
import * as THREE from 'three';

import { withErrorBoundary } from '@/components/ui/ErrorBoundary';
import { WEATHER_TOKEN_COLORS } from '@/lib/weatherTokens';
import { TextMarquee } from './TextMarquee';
import { getSharedPlaneGeometry } from './NorosiGeometryCache';
import {
  singleVertexShader,
  singleFragmentShader,
  createNorosiUniforms,
  NorosiUniforms,
  toLodValue,
  nextLod,
  srgbColor,
  setWaveParams,
  resolveTunables,
  applyTunables,
  ribbonPadding,
  DEFAULT_SEED,
  type RibbonTunables,
} from './norosiShaders';

const FALLBACK_TOP_COLOR = WEATHER_TOKEN_COLORS.clear; // '#F3A0B6'
const FALLBACK_BOTTOM_COLOR = WEATHER_TOKEN_COLORS.cloudy; // '#D3FFE2'
const DEFAULT_SMOKE_WIDTH = 3;
const DEFAULT_SMOKE_HEIGHT = 25;
// On-screen width guess until the first frame measures it
const INITIAL_WIDTH_PX = 256;
const MIN_DIMENSION = 0.1;
const MAX_DIMENSION = 250;

type SmokeSettings = {
  width: number;
  height: number;
  topColor: string;
  bottomColor: string;
  opacity: number;
};

function clampNumber(value: number | undefined, fallback: number, min = -Infinity, max = Infinity) {
  if (typeof value !== 'number' || Number.isNaN(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function clampDimension(value: number | undefined, fallback: number) {
  return clampNumber(value, fallback, MIN_DIMENSION, MAX_DIMENSION);
}

function clamp01(value: number | undefined, fallback: number) {
  return clampNumber(value, fallback, 0, 1);
}

function sanitizeColor(input: string | undefined, fallback: string) {
  if (!input) return fallback;
  const candidate = input.trim();
  if (!candidate) return fallback;
  const color = new THREE.Color();
  try {
    color.setStyle(candidate);
    return candidate;
  } catch {
    return fallback;
  }
}

function colorFromString(color: string) {
  // sRGB numbers kept as-is: the shader writes raw values (see srgbColor)
  return srgbColor(color);
}

function setNumber(uniform: THREE.IUniform, value: number) {
  if (uniform.value !== value) {
    uniform.value = value;
  }
}

function setColor(uniform: THREE.IUniform<THREE.Color>, color: THREE.Color) {
  const current = uniform.value;
  if (current instanceof THREE.Color && !current.equals(color)) {
    current.copy(color);
  }
}

/**
 * The R3F smoke column (mint animation, /dev/norosi-3d): a fixed plane facing +z with
 * the TextMarquee in front. No billboarding, culling or tap target — AR draws its smoke
 * with the A-Frame component in ar8/norosiSmoke.ts.
 */
export interface NorosiProps {
  position?: [number, number, number];
  rotation?: [number, number, number];
  scale?: number | [number, number, number];
  /** Seeds the ribbon shapes (deterministic per token); DEFAULT_SEED when absent */
  tokenId?: string;
  /**
   * Force a specific LOD level, bypassing automatic screen-size calculation.
   * Useful when the Norosi appears small on screen but high quality is needed
   * (e.g., mint animation with narrow viewport).
   * Default: undefined (automatic LOD based on screen-space width)
   */
  forceLod?: 'low' | 'medium' | 'high';
  /**
   * Size, colours and opacity, plus optional look overrides — the ribbon
   * tunables (RIBBON_TUNABLES in norosiShaders.ts; missing ones take defaults).
   * topColor is the token colour, bottomColor the gradient bottom (parent).
   */
  smokeProps?: {
    width?: number;
    height?: number;
    topColor?: string;
    bottomColor?: string;
    opacity?: number;
  } & Partial<RibbonTunables>;
  textMarqueeProps?: {
    x?: number;
    y?: number;
    z?: number;
    text?: string;
    color?: string;
    bgColor?: string;
    speed?: number;
    width?: number;
    height?: number;
    horizontalPadding?: number;
    edgeFade?: number;
  };
}

function NorosiComponent({
  position = [0, 0, 0],
  rotation = [0, 0, 0],
  scale = 1,
  tokenId,
  forceLod,
  smokeProps = {},
  textMarqueeProps = {},
}: NorosiProps = {}) {
  const groupRef = useRef<THREE.Group>(null);
  const materialRef = useRef<THREE.ShaderMaterial>(null);

  const pL = useMemo(() => new THREE.Vector3(), []);
  const pR = useMemo(() => new THREE.Vector3(), []);
  const ndcL = useMemo(() => new THREE.Vector3(), []);
  const ndcR = useMemo(() => new THREE.Vector3(), []);

  const { width, height, topColor, bottomColor, opacity, ...tunableProps } = smokeProps;
  // Cheap to resolve every render; applied to the uniforms by the effect below
  const tunables = resolveTunables(tunableProps);
  const padding = ribbonPadding(tunables);

  const smokeSettings: SmokeSettings = useMemo(
    () => ({
      width: clampDimension(width, DEFAULT_SMOKE_WIDTH),
      height: clampDimension(height, DEFAULT_SMOKE_HEIGHT),
      topColor: sanitizeColor(topColor, FALLBACK_TOP_COLOR),
      bottomColor: sanitizeColor(bottomColor, FALLBACK_BOTTOM_COLOR),
      opacity: clamp01(opacity, 1.0),
    }),
    [width, height, topColor, bottomColor, opacity],
  );

  // Created once; the effects and the frame loop below write their values in place
  const [uniforms] = useState<NorosiUniforms>(() =>
    createNorosiUniforms({
      width: smokeSettings.width,
      height: smokeSettings.height,
      topColor: smokeSettings.topColor,
      bottomColor: smokeSettings.bottomColor,
      opacity: smokeSettings.opacity,
      seed: tokenId ?? DEFAULT_SEED,
      widthPx: INITIAL_WIDTH_PX,
      lod: forceLod ?? 'high',
      tunables,
    }),
  );
  const topColorValue = useMemo(
    () => colorFromString(smokeSettings.topColor),
    [smokeSettings.topColor],
  );
  const bottomColorValue = useMemo(
    () => colorFromString(smokeSettings.bottomColor),
    [smokeSettings.bottomColor],
  );

  useEffect(() => {
    setColor(uniforms.uTopColor, topColorValue);
    setColor(uniforms.uBottomColor, bottomColorValue);
    setNumber(uniforms.uOpacity, smokeSettings.opacity);
  }, [uniforms, smokeSettings, topColorValue, bottomColorValue]);

  // Look tunables (no deps: a fresh object every render, and writing ~20 numbers is cheap).
  // Declared after the colour effect: it derives the posterized end colours from them.
  useEffect(() => {
    applyTunables(uniforms, tunables);
  });

  // Ribbon shapes follow the token (deterministic per seed)
  useEffect(() => {
    setWaveParams(uniforms, tokenId ?? DEFAULT_SEED);
  }, [uniforms, tokenId]);

  // Height / width: the shader's Fumi-px height (the on-screen width and LOD: useFrame)
  useEffect(() => {
    setNumber(uniforms.uAspect, smokeSettings.height / smokeSettings.width);
  }, [uniforms, smokeSettings.width, smokeSettings.height]);

  // H2: one shared unit plane, scaled per smoke — the padding follows the tunables, so a
  // size-keyed geometry would pile up a new cached plane for every slider value
  const sharedGeometry = getSharedPlaneGeometry(1, 1);

  // M2: the material sits under a dispose={null} mesh, so R3F leaves it — dispose on unmount
  useEffect(() => {
    const material = materialRef.current;
    return () => material?.dispose();
  }, []);

  // Per frame (uniforms written directly, never setState): time, and the on-screen width
  // of the logical body at mid-height — the shader's step anti-aliasing and the LOD
  useFrame(({ camera, size }, delta) => {
    const group = groupRef.current;
    if (!group) return;
    const u = uniforms;
    setNumber(u.uTime, u.uTime.value + delta);

    pL.set(-smokeSettings.width / 2, smokeSettings.height / 2, 0).applyMatrix4(group.matrixWorld);
    pR.set(smokeSettings.width / 2, smokeSettings.height / 2, 0).applyMatrix4(group.matrixWorld);
    ndcL.copy(pL).project(camera);
    ndcR.copy(pR).project(camera);
    const widthPx = Math.abs(ndcR.x - ndcL.x) * 0.5 * size.width;
    setNumber(u.uWidthPx, Math.max(1, widthPx));
    // The uniform itself holds the LOD state (nextLod's hysteresis reads it back)
    setNumber(u.uLod, forceLod ? toLodValue(forceLod) : nextLod(u.uLod.value, widthPx));
  });

  return (
    <group ref={groupRef} position={position} rotation={rotation} scale={scale}>
      {/* dispose={null} prevents R3F from auto-disposing the shared geometry */}
      <mesh
        position={[0, smokeSettings.height / 2, 0]}
        scale={[smokeSettings.width * padding, smokeSettings.height, 1]}
        geometry={sharedGeometry}
        dispose={null}
      >
        <shaderMaterial
          ref={materialRef}
          vertexShader={singleVertexShader}
          fragmentShader={singleFragmentShader}
          depthTest
          depthWrite={false}
          transparent
          side={THREE.DoubleSide}
          uniforms={uniforms}
        />
      </mesh>

      {/* TextMarquee: y=0 is correct — after rotationZ=-π/2, the band extends
          upward from y=0 to y=width (=smokeSettings.height), matching the smoke range */}
      <TextMarquee
        active
        x={textMarqueeProps.x ?? 0}
        y={textMarqueeProps.y ?? 0}
        z={textMarqueeProps.z ?? 0.1}
        text={textMarqueeProps.text ?? 'Hello World'}
        color={textMarqueeProps.color ?? '#ffffff'}
        bgColor={textMarqueeProps.bgColor ?? 'rgba(0,0,0,0)'}
        speed={textMarqueeProps.speed ?? 0.2}
        width={textMarqueeProps.width ?? smokeSettings.height}
        height={textMarqueeProps.height ?? smokeSettings.width}
        horizontalPadding={textMarqueeProps.horizontalPadding ?? 1.0}
        worldWidthForFont={smokeSettings.width}
        edgeFade={textMarqueeProps.edgeFade}
      />
    </group>
  );
}

const NorosiFallback = () => <group />;

export const Norosi = withErrorBoundary(NorosiComponent, {
  fallback: NorosiFallback,
  onError: (error) => {
    console.error('Failed to render Norosi smoke shader', error);
  },
});

export { NorosiComponent };
