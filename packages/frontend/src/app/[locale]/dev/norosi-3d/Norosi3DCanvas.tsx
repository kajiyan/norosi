'use client';

import { Canvas } from '@react-three/fiber';
import * as THREE from 'three';
import { Norosi, type NorosiProps } from '@/components/features/Norosi';
import { getWeatherColorHex } from '@/lib/weatherTokens';
import type { Norosi3DState } from './Norosi3DStage';

/** Orthographic zoom: 2×16 world units → 80×640 px in the 420×640 stage, base at the bottom. */
const ZOOM = 40;

export function Norosi3DCanvas({ state }: { state: Norosi3DState }) {
  const color = getWeatherColorHex(state.colorIndex);
  const parentColor =
    state.parentColorIndex < 0 ? color : getWeatherColorHex(state.parentColorIndex);
  // Spread like MintAnimationScene: the error-boundary wrapper erases the prop types
  const norosiProps: NorosiProps = {
    forceLod: state.lod,
    tokenId: state.seed,
    // The mint animation's size, so what is tuned here is what the mint shows
    smokeProps: {
      width: 2,
      height: 16,
      topColor: color,
      bottomColor: parentColor,
      ...state.tunables,
    },
    textMarqueeProps: { text: state.text, color: '#ffffff', speed: 0.25 },
  };
  return (
    <Canvas
      orthographic
      // rotation set explicitly: R3F would otherwise lookAt(0,0,0) and tilt the view
      camera={{ position: [0, 8, 20], rotation: [0, 0, 0], zoom: ZOOM, near: 0.1, far: 100 }}
      dpr={[1, 2]}
      // Transparent canvas: the stage's CSS background (sky gradient etc.) shows through
      gl={{ antialias: false, alpha: true }}
      onCreated={({ gl }) => {
        // As MintAnimationScene: raw shader output onto an sRGB canvas
        gl.toneMapping = THREE.NoToneMapping;
        gl.outputColorSpace = THREE.SRGBColorSpace;
      }}
      style={{ width: 420, height: 640 }}
    >
      <Norosi {...norosiProps} />
    </Canvas>
  );
}
