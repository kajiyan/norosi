import { useRef, useMemo, useEffect, useCallback, useState } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { logger } from '@/lib/logger';

const MARQUEE_VERTEX_SHADER = `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const MARQUEE_FRAGMENT_SHADER = `
  precision highp float;
  uniform sampler2D uMap;
  uniform vec2 uRepeat;
  uniform vec2 uOffset;
  uniform float uOpacity;
  uniform float uEdgeFade;
  varying vec2 vUv;
  void main() {
    vec2 scrolledUv = vUv * uRepeat + uOffset;
    scrolledUv.x = fract(scrolledUv.x);
    vec4 texColor = texture2D(uMap, scrolledUv);
    float edgeAlpha = smoothstep(0.0, uEdgeFade, vUv.x);
    gl_FragColor = vec4(texColor.rgb, texColor.a * uOpacity * edgeAlpha);
  }
`;

interface TextMarqueeProps {
  active?: boolean;
  x?: number;
  y?: number;
  z?: number;
  /** メッシュのZ回転。デフォルトは従来通り -90 度 */
  rotationZ?: number;
  text?: string;
  displayChars?: number;
  width?: number | null;
  /** メッシュの高さ（ワールド単位）。ノロシの幅に一致させる用途 */
  height?: number | null;
  /** メッシュ高さに掛ける倍率。ノロシ幅に対する帯厚みの割合 */
  heightScale?: number;
  color?: string;
  bgColor?: string;
  speed?: number;
  horizontalPadding?: number;
  /** フォントサイズをスケールする基準となるワールド幅（例: ノロシの width）。未指定時は従来サイズ */
  worldWidthForFont?: number;
  /** Edge fade width as fraction of mesh width (0 = disabled, 0.12 = 12% fade at trailing edge) */
  edgeFade?: number;
}

export function TextMarquee({
  active = true,
  x = 0,
  y = 0,
  z = 0.1,
  text = 'three.js !',
  displayChars = 10,
  width = null,
  height = null,
  heightScale = 0.76,
  color = '#000000',
  bgColor = '#ffffff',
  speed = 1.0,
  horizontalPadding = 1.0,
  worldWidthForFont,
  rotationZ = -Math.PI / 2,
  edgeFade = 0.12,
}: TextMarqueeProps) {
  const groupRef = useRef<THREE.Group>(null!);
  const meshRef = useRef<THREE.Mesh>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const contextRef = useRef<CanvasRenderingContext2D | null>(null);
  const textureRef = useRef<THREE.CanvasTexture | null>(null);
  const materialRef = useRef<THREE.ShaderMaterial | null>(null);
  const resourcesReadyRef = useRef(false);

  // ワールド→ピクセル換算（従来の FONT_SIZE の役割）
  const PIXELS_PER_WORLD_UNIT = 100;
  // 既定の帯の高さ（ワールド）
  const DEFAULT_PLANE_HEIGHT = 1.5;
  // 実際に使う帯の高さ（ワールド）。未指定なら既定
  const planeHeightUnits = (height ?? DEFAULT_PLANE_HEIGHT) * heightScale;
  // ノロシ幅の既定基準（Norosi のデフォルト smokeProps.width = 3）
  const DEFAULT_WORLD_WIDTH_REF = 3;

  // 実際に使用するピクセル/ワールド単位（縦方向のスライス高さから算出して整合）
  const pixelsPerWorldUnitRef = useRef<number>(PIXELS_PER_WORLD_UNIT);
  // 表示領域の横幅に対する UV 幅（repeat.x）
  const repeatXRef = useRef<number>(0);

  // フォントのピクセルサイズ（キャンバスに描く実際のフォントサイズ）
  const fontPixelSize = useMemo(() => {
    if (worldWidthForFont == null) return PIXELS_PER_WORLD_UNIT;
    const scale = worldWidthForFont / DEFAULT_WORLD_WIDTH_REF;
    return Math.max(12, PIXELS_PER_WORLD_UNIT * scale);
  }, [worldWidthForFont]);

  // キャンバスの高さ（フォントに基づく）
  const CANVAS_HEIGHT = useMemo(() => Math.floor(fontPixelSize * 2), [fontPixelSize]);
  const [materialReady, setMaterialReady] = useState(false);

  // GPU 上限と iOS canvas 上限 (4096) を考慮した安全な texture 寸法上限。
  // 巨大 canvas (>MAX_TEXTURE_SIZE) は WebGLRenderer が自動 resize して
  // 同期 GPU 操作で main thread を block するため、必ずこの cap 内に収める。
  const { gl } = useThree();
  const texturePolicyCap = useMemo(() => {
    const glMax =
      gl.capabilities?.maxTextureSize ??
      ((): number => {
        const ctx = gl.getContext();
        return (ctx.getParameter(ctx.MAX_TEXTURE_SIZE) as number) || 4096;
      })();
    const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
    const isIOS =
      /iPad|iPhone|iPod/.test(ua) ||
      (typeof navigator !== 'undefined' &&
        navigator.platform === 'MacIntel' &&
        (navigator.maxTouchPoints ?? 0) > 1);
    const appSafeCap = isIOS ? 4096 : 8192;
    return Math.max(1024, Math.min(glMax, appSafeCap));
  }, [gl]);

  // 品質下限。これ未満まで縮小が必要な超長文は tile 分割の follow-up 対象
  const MIN_EFFECTIVE_FONT_PX = 48;

  const createCanvasAndTexture = useCallback(() => {
    if (!canvasRef.current) {
      canvasRef.current = document.createElement('canvas');
      canvasRef.current.height = CANVAS_HEIGHT;
    }

    if (!contextRef.current && canvasRef.current) {
      const context = canvasRef.current.getContext('2d');
      if (!context) {
        console.warn('TextMarquee: failed to acquire 2D canvas context.');
        return null;
      }
      contextRef.current = context;
    }

    if (!textureRef.current && canvasRef.current) {
      textureRef.current = new THREE.CanvasTexture(canvasRef.current);
      textureRef.current.wrapS = THREE.RepeatWrapping;
      textureRef.current.wrapT = THREE.ClampToEdgeWrapping;
      textureRef.current.generateMipmaps = false;
      textureRef.current.minFilter = THREE.LinearFilter;
      textureRef.current.magFilter = THREE.LinearFilter;
    }

    if (!materialRef.current && textureRef.current) {
      materialRef.current = new THREE.ShaderMaterial({
        vertexShader: MARQUEE_VERTEX_SHADER,
        fragmentShader: MARQUEE_FRAGMENT_SHADER,
        uniforms: {
          uMap: { value: textureRef.current },
          uRepeat: { value: new THREE.Vector2(1, 1) },
          uOffset: { value: new THREE.Vector2(0, 0) },
          uOpacity: { value: 1.0 },
          uEdgeFade: { value: edgeFade },
        },
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
    }

    if (!canvasRef.current || !contextRef.current || !textureRef.current || !materialRef.current) {
      return null;
    }

    return {
      canvas: canvasRef.current,
      context: contextRef.current,
      texture: textureRef.current,
      material: materialRef.current,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- edgeFade is updated via uniform in useEffect, not by recreating material
  }, [CANVAS_HEIGHT]);

  const disposeResources = useCallback(
    (resetState = true) => {
      if (textureRef.current) {
        textureRef.current.dispose();
        textureRef.current = null;
      }
      if (materialRef.current) {
        materialRef.current.dispose();
        materialRef.current = null;
      }
      contextRef.current = null;
      canvasRef.current = null;
      const wasReady = resourcesReadyRef.current;
      resourcesReadyRef.current = false;
      if (resetState && wasReady) {
        setMaterialReady(false);
      }
    },
    [setMaterialReady],
  );

  const { geometry } = useMemo(() => {
    let calculatedPlaneWidth: number;
    if (width !== null) {
      calculatedPlaneWidth = width;
    } else {
      const charWidthInUnits = 1;
      calculatedPlaneWidth = displayChars * charWidthInUnits;
    }

    const planeHeight = planeHeightUnits;
    const planeGeometry = new THREE.PlaneGeometry(calculatedPlaneWidth, planeHeight);
    planeGeometry.translate(-calculatedPlaneWidth / 2, 0, 0);

    return { geometry: planeGeometry, planeWidth: calculatedPlaneWidth };
  }, [width, displayChars, planeHeightUnits]);

  // Cleanup geometry on unmount (prevent memory leak)
  useEffect(() => {
    return () => {
      geometry.dispose();
    };
  }, [geometry]);

  const updateCanvasText = useCallback(() => {
    const resources = createCanvasAndTexture();
    if (!resources) return;

    const { canvas, context, texture } = resources;

    if (!resourcesReadyRef.current) {
      resourcesReadyRef.current = true;
      setMaterialReady(true);
    }

    // Japanese fonts for Apple, Windows and Android/Linux. sans-serif stays unquoted: quoted,
    // it names a font called "sans-serif" instead of the generic family.
    const FONT_FAMILY =
      "'Hiragino Kaku Gothic ProN', 'ヒラギノ角ゴ ProN W3', 'Meiryo', 'メイリオ', 'Noto Sans CJK JP', sans-serif";

    // ── Base 計測 (worldWidthForFont から導出した本来の fontPixelSize) ──
    const baseFontPixelSize = fontPixelSize;
    context.font = `bold ${baseFontPixelSize}px ${FONT_FAMILY}`;
    const baseTextMetrics = context.measureText(text);
    const baseTotalTextWidth = baseTextMetrics.width;
    const basePatternWidth = baseTotalTextWidth + baseFontPixelSize * horizontalPadding;

    // ── Raster 解像度スケーリング (cap 超過時のみ font を縮小) ──
    // 「Font 縮小」ではなく canvas に描く raster 解像度を下げる位置づけ。
    // 世界座標上の帯サイズはこの後 sliceHeight/pixelsPerWorldUnit/repeatX を
    // 連動再計算することで保たれる。超長文時だけ少しぼやけて見える。
    const scale = basePatternWidth > texturePolicyCap ? texturePolicyCap / basePatternWidth : 1;
    const effectiveFontPixelSize =
      scale < 1
        ? Math.max(MIN_EFFECTIVE_FONT_PX, Math.floor(baseFontPixelSize * scale))
        : baseFontPixelSize;
    const rasterScaled = effectiveFontPixelSize !== baseFontPixelSize;

    // ── 縮小反映後の再計測 ──
    let effectiveMetrics = baseTextMetrics;
    if (rasterScaled) {
      context.font = `bold ${effectiveFontPixelSize}px ${FONT_FAMILY}`;
      effectiveMetrics = context.measureText(text);
    }
    const effectiveTotalTextWidth = effectiveMetrics.width;
    const effectivePadding = effectiveFontPixelSize * horizontalPadding;
    const effectivePatternWidth = effectiveTotalTextWidth + effectivePadding;

    // ── Canvas 寸法決定: 必ず cap 以下、single-pattern (二重描画廃止) ──
    if (effectiveTotalTextWidth === 0) {
      canvas.width = 1;
    } else {
      canvas.width = Math.max(1, Math.min(texturePolicyCap, Math.ceil(effectivePatternWidth)));
    }
    const effectiveCanvasHeight = Math.max(1, Math.floor(effectiveFontPixelSize * 2));
    canvas.height = effectiveCanvasHeight;

    // ── 背景塗りと描画 (1 パターンのみ; wrapS=RepeatWrapping + shader fract で seamless) ──
    context.fillStyle = bgColor;
    context.fillRect(0, 0, canvas.width, canvas.height);

    context.font = `bold ${effectiveFontPixelSize}px ${FONT_FAMILY}`;
    context.fillStyle = color;
    context.textAlign = 'left';
    context.textBaseline = 'middle';

    if (effectiveTotalTextWidth > 0) {
      context.fillText(text, 0, effectiveCanvasHeight / 2);
    }

    // ── sliceHeight / pixelsPerWorldUnit / repeatX を effective base で再計算 ──
    // これにより raster scale が効いても world 座標上の帯サイズが大きく崩れない
    const ascent =
      (effectiveMetrics as TextMetrics).actualBoundingBoxAscent ?? effectiveFontPixelSize * 0.8;
    const descent =
      (effectiveMetrics as TextMetrics).actualBoundingBoxDescent ?? effectiveFontPixelSize * 0.2;
    const measuredTextHeight = ascent + descent;
    const verticalPadding = Math.max(2, Math.floor(effectiveFontPixelSize * 0.25));
    const sliceHeight = Math.min(
      effectiveCanvasHeight,
      Math.ceil(measuredTextHeight + verticalPadding),
    );

    const pixelsPerWorldUnit = sliceHeight / planeHeightUnits;
    pixelsPerWorldUnitRef.current = pixelsPerWorldUnit;

    let displayPixelWidth: number;
    if (width !== null) {
      displayPixelWidth = width * pixelsPerWorldUnit;
    } else {
      displayPixelWidth = displayChars * pixelsPerWorldUnit;
    }

    const repeatX = canvas.width > 0 ? displayPixelWidth / canvas.width : 0;
    repeatXRef.current = repeatX;

    const repeatY = sliceHeight / effectiveCanvasHeight;
    const y_offset = (effectiveCanvasHeight - sliceHeight) / 2 / effectiveCanvasHeight;

    // Update ShaderMaterial uniforms (not texture.repeat/offset)
    const material = materialRef.current;
    if (material) {
      material.uniforms.uRepeat.value.set(repeatX, repeatY);
      material.uniforms.uOffset.value.y = y_offset;
    }

    texture.needsUpdate = true;

    // ── 超長文 (縮小でも cap 不足) は tile 分割の follow-up 対象として記録 ──
    if (effectivePatternWidth > texturePolicyCap) {
      logger.warn(
        'TextMarquee',
        'text too long even after raster scaling — tile splitting needed',
        {
          textLength: text.length,
          baseFontPixelSize,
          effectiveFontPixelSize,
          effectivePatternWidth,
          texturePolicyCap,
        },
      );
    }

    // ── Instrumentation (NEXT_PUBLIC_DEBUG_TEXTMARQUEE=1 のときのみ) ──
    if (process.env.NEXT_PUBLIC_DEBUG_TEXTMARQUEE === '1') {
      const estimatedBytes = canvas.width * canvas.height * 4 * 1.33;
      logger.debug('TextMarquee', 'canvas updated', {
        textLength: text.length,
        baseFontPx: baseFontPixelSize,
        effectiveFontPx: effectiveFontPixelSize,
        rasterScaled,
        canvasW: canvas.width,
        canvasH: canvas.height,
        estimatedMiB: +(estimatedBytes / 1024 / 1024).toFixed(2),
        capExceeded: effectivePatternWidth > texturePolicyCap,
        texturePolicyCap,
      });
    }
  }, [
    text,
    color,
    bgColor,
    horizontalPadding,
    width,
    displayChars,
    createCanvasAndTexture,
    fontPixelSize,
    planeHeightUnits,
    texturePolicyCap,
    setMaterialReady,
  ]);

  useEffect(() => {
    if (!active) {
      disposeResources();
      return;
    }
    updateCanvasText();
  }, [active, updateCanvasText, disposeResources]);

  useFrame((_, delta) => {
    if (!active) return;
    const material = materialRef.current;
    const canvas = canvasRef.current;

    if (material && canvas && canvas.width > 0) {
      // speed は「表示幅あたりのスクロール回数/秒（ループ/秒）」として解釈
      const repeatX = repeatXRef.current || material.uniforms.uRepeat.value.x || 0;
      const uvPerSecond = repeatX * speed;
      material.uniforms.uOffset.value.x += uvPerSecond * delta;
    }
  });

  // Update edgeFade uniform when prop changes
  useEffect(() => {
    if (materialRef.current) {
      materialRef.current.uniforms.uEdgeFade.value = edgeFade;
    }
  }, [edgeFade]);

  useEffect(() => {
    return () => {
      disposeResources(false);
    };
  }, [disposeResources]);

  // L1: Create fallback material once, update color separately (avoid recreation)
  const fallbackMaterial = useMemo(() => {
    return new THREE.MeshBasicMaterial({
      transparent: true,
      opacity: 0.8,
      side: THREE.DoubleSide,
    });
  }, []); // Empty dependency - create once

  // L1: Update fallback material color when it changes
  useEffect(() => {
    fallbackMaterial.color.set(color);
  }, [fallbackMaterial, color]);

  // Cleanup fallback material on unmount
  useEffect(() => {
    return () => {
      fallbackMaterial.dispose();
    };
  }, [fallbackMaterial]);

  if (!active) return null;

  // Disable raycasting function - prevents TextMarquee from blocking gaze selection
  const noRaycast = useCallback(() => {}, []);

  return (
    <group ref={groupRef} position={[x, y, z]}>
      <mesh
        ref={meshRef}
        geometry={geometry}
        material={materialReady && materialRef.current ? materialRef.current : fallbackMaterial}
        rotation={[0, 0, rotationZ]}
        raycast={noRaycast}
      />
    </group>
  );
}
