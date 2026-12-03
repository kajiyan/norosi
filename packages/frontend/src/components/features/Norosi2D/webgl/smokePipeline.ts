/**
 * @fileoverview WebGL2 post-process pipeline replacing the smoke's SVG filter
 *
 * Issue #290: on iOS WebKit the CSS reference filter (`filter: url(#...)`)
 * runs in software on the CPU for every canvas repaint. This pipeline
 * reproduces the same look on the GPU.
 *
 * FILTER SEMANTICS (derived from the SVG chain in hooks/useFilter.ts):
 * The chain is feGaussianBlur(σ) → feComponentTransfer(discrete) →
 * feFlood(3×3)+feTile → feComposite(in) → feMorphology(dilate r) →
 * feBlend(multiply). The feFlood/feTile/feComposite sub-chain is a NO-OP:
 * a 3×3 opaque tile tiled over the region is solid, and compositing 'in'
 * against a solid mask is the identity. The rendered look therefore is
 *
 *   multiply( blur(src), dilate( posterize( blur(src) ) ) )
 *
 * evaluated with SVG filter semantics:
 * - all primitives operate in linearRGB (the SVG default — no
 *   color-interpolation-filters attribute is set on the filter)
 * - blur / dilate / blend operate on PREMULTIPLIED rgba
 * - feComponentTransfer (posterize) operates on UNpremultiplied rgb,
 *   alpha untouched; discrete: v = table[min(n-1, floor(C·n))]
 * - feMorphology dilate = per-channel (incl. alpha) box max over (2r+1)²
 * - samples outside the source are transparent black, no renormalization
 *
 * PASS LAYOUT (5 draw calls / frame):
 *   upload src (unpremultiplied sRGB)
 *   1. linearize:  sRGB→linear, premultiply, downsample → blur-res RGBA16F
 *   2. blur X      (separable gaussian, blur res)
 *   3. blur Y
 *   4. posterize + dilate X → output-res RGBA8
 *   5. dilate Y + multiply-blend with upsampled blur → canvas (sRGB out)
 *
 * The blur runs at half CSS resolution (σ is halved with it); the posterize
 * threshold and dilate run at full output resolution so the hard band edges
 * the posterize creates stay crisp.
 */

export interface SmokePipelineParams {
  /** feGaussianBlur stdDeviation in CSS px (FILTER.GAUSSIAN_BLUR) */
  gaussianBlur: number;
  /** feMorphology dilate radius in CSS px (FILTER.HALFTONE_RADIUS) */
  dilateRadius: number;
  /** feComponentTransfer discrete tableValues (FILTER.POSTERIZE_LEVELS, e.g. '0 0.5 1') */
  posterizeLevels: string;
  /**
   * feBlend mode (FILTER.BLEND_MODE). Only 'multiply' is implemented by the
   * final shader pass — any other value returns null from createSmokePipeline
   * so the caller falls back to the CSS filter, which supports them all.
   * (FILTER.DOT_SIZE / DOT_COLOR need no equivalent: the feFlood/feTile/
   * feComposite sub-chain is a no-op for ANY value — the flood fills its own
   * tile source region, so the tiled mask is always solid.)
   */
  blendMode: string;
}

export interface SmokePipeline {
  /** Uploads the source canvas and runs all passes into the output canvas */
  render(source: HTMLCanvasElement): void;
  /** Releases all GL resources */
  dispose(): void;
  /** True once the GL context has been lost (renders become no-ops) */
  isContextLost(): boolean;
}

/** Blur chain resolution relative to CSS px (σ scales with it) */
const BLUR_RESOLUTION_SCALE = 0.5;
/** Output backing-store cap (device px per CSS px) */
const MAX_OUTPUT_PIXEL_RATIO = 3;
/** Hard cap for shader loop uniforms */
const MAX_KERNEL_RADIUS = 24;
const MAX_POSTERIZE_LEVELS = 8;

const VERTEX_SRC = `#version 300 es
out vec2 vUv;
void main() {
  // Fullscreen triangle from gl_VertexID (no attributes needed)
  vec2 pos = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  vUv = pos;
  gl_Position = vec4(pos * 2.0 - 1.0, 0.0, 1.0);
}
`;

const SRGB_HELPERS = `
float srgbToLinear(float c) {
  return c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4);
}
vec3 srgbToLinear(vec3 c) {
  return vec3(srgbToLinear(c.r), srgbToLinear(c.g), srgbToLinear(c.b));
}
float linearToSrgb(float c) {
  return c <= 0.0031308 ? c * 12.92 : 1.055 * pow(c, 1.0 / 2.4) - 0.055;
}
vec3 linearToSrgb(vec3 c) {
  return vec3(linearToSrgb(c.r), linearToSrgb(c.g), linearToSrgb(c.b));
}
`;

/** sRGB (unpremultiplied) → premultiplied linear, with downsampling via bilinear */
const LINEARIZE_FRAG = `#version 300 es
precision highp float;
uniform sampler2D uSrc;
in vec2 vUv;
out vec4 outColor;
${SRGB_HELPERS}
void main() {
  vec4 c = texture(uSrc, vUv);
  outColor = vec4(srgbToLinear(c.rgb) * c.a, c.a);
}
`;

/** Separable gaussian blur on premultiplied linear; out-of-bounds taps are transparent */
const BLUR_FRAG = `#version 300 es
precision highp float;
uniform sampler2D uSrc;
uniform vec2 uTexelStep;   // one-tap step in uv (direction baked in)
uniform float uWeights[${MAX_KERNEL_RADIUS + 1}];
uniform int uRadius;
in vec2 vUv;
out vec4 outColor;
void main() {
  vec4 acc = texture(uSrc, vUv) * uWeights[0];
  for (int i = 1; i <= ${MAX_KERNEL_RADIUS}; i++) {
    if (i > uRadius) break;
    vec2 offset = uTexelStep * float(i);
    vec2 uvA = vUv + offset;
    vec2 uvB = vUv - offset;
    // SVG filter: samples outside the source are transparent black (no renormalization)
    if (all(greaterThanEqual(uvA, vec2(0.0))) && all(lessThanEqual(uvA, vec2(1.0)))) {
      acc += texture(uSrc, uvA) * uWeights[i];
    }
    if (all(greaterThanEqual(uvB, vec2(0.0))) && all(lessThanEqual(uvB, vec2(1.0)))) {
      acc += texture(uSrc, uvB) * uWeights[i];
    }
  }
  outColor = acc;
}
`;

const POSTERIZE_HELPERS = `
uniform float uTable[${MAX_POSTERIZE_LEVELS}];
uniform int uTableSize;
float discreteTransfer(float c) {
  int k = int(floor(c * float(uTableSize)));
  k = clamp(k, 0, uTableSize - 1);
  return uTable[k];
}
// feComponentTransfer operates on UNpremultiplied rgb; alpha untouched
vec4 posterizePremultiplied(vec4 premul) {
  vec3 unpremul = premul.a > 0.0 ? premul.rgb / premul.a : vec3(0.0);
  vec3 p = vec3(discreteTransfer(unpremul.r), discreteTransfer(unpremul.g), discreteTransfer(unpremul.b));
  return vec4(p * premul.a, premul.a);
}
`;

/** Posterize (discrete transfer) then horizontal leg of the separable box-max dilate */
const POSTERIZE_DILATE_X_FRAG = `#version 300 es
precision highp float;
uniform sampler2D uSrc;      // blurred, premultiplied linear, blur res
uniform vec2 uTexelStep;     // one output pixel in uv, x direction
uniform int uRadius;         // dilate radius in output px
in vec2 vUv;
out vec4 outColor;
${POSTERIZE_HELPERS}
void main() {
  vec4 acc = posterizePremultiplied(texture(uSrc, vUv));
  for (int i = 1; i <= ${MAX_KERNEL_RADIUS}; i++) {
    if (i > uRadius) break;
    vec2 offset = uTexelStep * float(i);
    vec2 uvA = vUv + offset;
    vec2 uvB = vUv - offset;
    // out-of-bounds = transparent black; max() with 0 is a no-op, so just skip
    if (all(greaterThanEqual(uvA, vec2(0.0))) && all(lessThanEqual(uvA, vec2(1.0)))) {
      acc = max(acc, posterizePremultiplied(texture(uSrc, uvA)));
    }
    if (all(greaterThanEqual(uvB, vec2(0.0))) && all(lessThanEqual(uvB, vec2(1.0)))) {
      acc = max(acc, posterizePremultiplied(texture(uSrc, uvB)));
    }
  }
  outColor = acc;
}
`;

/** Vertical dilate leg + feBlend(multiply) with the blurred input + sRGB encode */
const DILATE_Y_BLEND_FRAG = `#version 300 es
precision highp float;
uniform sampler2D uDilated;  // posterized + x-dilated, premultiplied linear, output res
uniform sampler2D uBlurred;  // blurred, premultiplied linear, blur res
uniform vec2 uTexelStep;     // one output pixel in uv, y direction
uniform int uRadius;
in vec2 vUv;
out vec4 outColor;
${SRGB_HELPERS}
void main() {
  vec4 dilated = texture(uDilated, vUv);
  for (int i = 1; i <= ${MAX_KERNEL_RADIUS}; i++) {
    if (i > uRadius) break;
    vec2 offset = uTexelStep * float(i);
    vec2 uvA = vUv + offset;
    vec2 uvB = vUv - offset;
    if (all(greaterThanEqual(uvA, vec2(0.0))) && all(lessThanEqual(uvA, vec2(1.0)))) {
      dilated = max(dilated, texture(uDilated, uvA));
    }
    if (all(greaterThanEqual(uvB, vec2(0.0))) && all(lessThanEqual(uvB, vec2(1.0)))) {
      dilated = max(dilated, texture(uDilated, uvB));
    }
  }

  vec4 blurred = texture(uBlurred, vUv);

  // feBlend mode="multiply" on premultiplied values:
  // in (source) = blurred, in2 (backdrop) = dilated
  vec3 co = blurred.rgb * dilated.rgb + blurred.rgb * (1.0 - dilated.a) + dilated.rgb * (1.0 - blurred.a);
  float ao = blurred.a + dilated.a - blurred.a * dilated.a;

  // linear premultiplied → sRGB premultiplied (canvas is premultipliedAlpha: true)
  vec3 unpremul = ao > 0.0 ? co / ao : vec3(0.0);
  outColor = vec4(linearToSrgb(clamp(unpremul, 0.0, 1.0)) * ao, ao);
}
`;

interface Target {
  texture: WebGLTexture;
  framebuffer: WebGLFramebuffer;
  width: number;
  height: number;
}

function compileProgram(gl: WebGL2RenderingContext, fragSrc: string): WebGLProgram {
  const compile = (type: number, src: string): WebGLShader => {
    const shader = gl.createShader(type);
    if (!shader) throw new Error('createShader failed');
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) {
      throw new Error(`shader compile failed: ${gl.getShaderInfoLog(shader)}`);
    }
    return shader;
  };
  const program = gl.createProgram();
  if (!program) throw new Error('createProgram failed');
  gl.attachShader(program, compile(gl.VERTEX_SHADER, VERTEX_SRC));
  gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fragSrc));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
    throw new Error(`program link failed: ${gl.getProgramInfoLog(program)}`);
  }
  return program;
}

/** Gaussian weights for the given σ (index 0 = center), normalized */
export function gaussianWeights(sigma: number, radius: number): number[] {
  const weights: number[] = [];
  let sum = 0;
  for (let i = 0; i <= radius; i++) {
    const w = Math.exp(-(i * i) / (2 * sigma * sigma));
    weights.push(w);
    sum += i === 0 ? w : 2 * w;
  }
  return weights.map((w) => w / sum);
}

/** Parses feComponentTransfer tableValues ('0 0.5 1' → [0, 0.5, 1]) */
export function parsePosterizeLevels(levels: string): number[] {
  const values = levels
    .trim()
    .split(/\s+/)
    .map(Number)
    .filter((v) => Number.isFinite(v));
  return values.length > 0 ? values.slice(0, MAX_POSTERIZE_LEVELS) : [0, 0.5, 1];
}

/**
 * Creates the pipeline on the given output canvas, or null when WebGL2 /
 * required features are unavailable (caller falls back to the CSS filter)
 */
export function createSmokePipeline(
  outputCanvas: HTMLCanvasElement,
  params: SmokePipelineParams,
  onContextLost?: () => void,
): SmokePipeline | null {
  // Unsupported filter configuration → let the caller use the CSS path
  // (checked before touching the canvas so no GL context is consumed)
  if (params.blendMode !== 'multiply') {
    return null;
  }

  const gl = outputCanvas.getContext('webgl2', {
    alpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    premultipliedAlpha: true,
    preserveDrawingBuffer: false,
  });
  if (!gl) return null;

  // Half-float render targets keep the linear-space blur banding-free.
  // (WebGL2 samples 16F linearly in core; rendering to it needs the extension.)
  const canRenderHalfFloat =
    gl.getExtension('EXT_color_buffer_float') !== null ||
    gl.getExtension('EXT_color_buffer_half_float') !== null;
  const blurInternalFormat = canRenderHalfFloat ? gl.RGBA16F : gl.RGBA8;
  const blurType = canRenderHalfFloat ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE;

  let disposed = false;
  const handleContextLost = (event: Event): void => {
    event.preventDefault();
    onContextLost?.();
  };
  outputCanvas.addEventListener('webglcontextlost', handleContextLost);

  let programs: Record<'linearize' | 'blur' | 'posterizeDilateX' | 'dilateYBlend', WebGLProgram>;
  try {
    programs = {
      linearize: compileProgram(gl, LINEARIZE_FRAG),
      blur: compileProgram(gl, BLUR_FRAG),
      posterizeDilateX: compileProgram(gl, POSTERIZE_DILATE_X_FRAG),
      dilateYBlend: compileProgram(gl, DILATE_Y_BLEND_FRAG),
    };
  } catch {
    outputCanvas.removeEventListener('webglcontextlost', handleContextLost);
    return null;
  }

  const srcTexture = gl.createTexture();
  let srcWidth = 0;
  let srcHeight = 0;

  const createTarget = (): Target => ({
    texture: gl.createTexture() as WebGLTexture,
    framebuffer: gl.createFramebuffer() as WebGLFramebuffer,
    width: 0,
    height: 0,
  });
  // blurA: linearized → blurY result / blurB: blurX result / dilateX: posterized
  const blurA = createTarget();
  const blurB = createTarget();
  const dilateX = createTarget();

  const allocateTarget = (
    target: Target,
    width: number,
    height: number,
    internalFormat: number,
    type: number,
  ): void => {
    if (target.width === width && target.height === height) return;
    gl.bindTexture(gl.TEXTURE_2D, target.texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, width, height, 0, gl.RGBA, type, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target.texture, 0);
    target.width = width;
    target.height = height;
  };

  const table = parsePosterizeLevels(params.posterizeLevels);
  const paddedTable = [...table, ...new Array(MAX_POSTERIZE_LEVELS - table.length).fill(0)];

  // σ in blur-res pixels (stdDeviation is specified in CSS px); constant per pipeline
  const sigma = params.gaussianBlur * BLUR_RESOLUTION_SCALE;
  const blurRadius = Math.min(MAX_KERNEL_RADIUS, Math.max(1, Math.ceil(sigma * 3)));
  const paddedWeights = (() => {
    const weights = gaussianWeights(sigma, blurRadius);
    return [...weights, ...new Array(MAX_KERNEL_RADIUS + 1 - weights.length).fill(0)];
  })();

  const uniform = (program: WebGLProgram, name: string): WebGLUniformLocation | null =>
    gl.getUniformLocation(program, name);

  const drawPass = (program: WebGLProgram, target: Target | null, setup: () => void): void => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.framebuffer : null);
    gl.viewport(
      0,
      0,
      target ? target.width : gl.drawingBufferWidth,
      target ? target.height : gl.drawingBufferHeight,
    );
    gl.useProgram(program);
    setup();
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };

  const render = (source: HTMLCanvasElement): void => {
    if (disposed || gl.isContextLost()) return;
    if (source.width === 0 || source.height === 0) return;

    // CSS size drives all derived resolutions (source backing may be DPR-capped)
    const cssWidth = parseFloat(source.style.width) || source.clientWidth || source.width;
    const cssHeight = parseFloat(source.style.height) || source.clientHeight || source.height;
    if (cssWidth === 0 || cssHeight === 0) return;

    const outputRatio = Math.min(
      typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
      MAX_OUTPUT_PIXEL_RATIO,
    );
    const outputWidth = Math.max(1, Math.round(cssWidth * outputRatio));
    const outputHeight = Math.max(1, Math.round(cssHeight * outputRatio));
    if (outputCanvas.width !== outputWidth || outputCanvas.height !== outputHeight) {
      outputCanvas.width = outputWidth;
      outputCanvas.height = outputHeight;
    }

    const blurWidth = Math.max(1, Math.round(cssWidth * BLUR_RESOLUTION_SCALE));
    const blurHeight = Math.max(1, Math.round(cssHeight * BLUR_RESOLUTION_SCALE));
    allocateTarget(blurA, blurWidth, blurHeight, blurInternalFormat, blurType);
    allocateTarget(blurB, blurWidth, blurHeight, blurInternalFormat, blurType);
    allocateTarget(dilateX, outputWidth, outputHeight, gl.RGBA8, gl.UNSIGNED_BYTE);

    // Upload the Paper.js canvas (unpremultiplied sRGB), flipped to GL orientation
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, srcTexture);
    if (source.width !== srcWidth || source.height !== srcHeight) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, source);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      srcWidth = source.width;
      srcHeight = source.height;
    } else {
      // Preallocated texture + texSubImage2D: the fast per-frame upload path on iOS
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, source);
    }

    const dilateRadius = Math.min(
      MAX_KERNEL_RADIUS,
      Math.max(1, Math.round(params.dilateRadius * outputRatio)),
    );

    // 1. linearize + premultiply + downsample → blurA
    drawPass(programs.linearize, blurA, () => {
      gl.bindTexture(gl.TEXTURE_2D, srcTexture);
      gl.uniform1i(uniform(programs.linearize, 'uSrc'), 0);
    });

    // 2. blur X: blurA → blurB
    drawPass(programs.blur, blurB, () => {
      gl.bindTexture(gl.TEXTURE_2D, blurA.texture);
      gl.uniform1i(uniform(programs.blur, 'uSrc'), 0);
      gl.uniform2f(uniform(programs.blur, 'uTexelStep'), 1 / blurWidth, 0);
      gl.uniform1fv(uniform(programs.blur, 'uWeights'), paddedWeights);
      gl.uniform1i(uniform(programs.blur, 'uRadius'), blurRadius);
    });

    // 3. blur Y: blurB → blurA (blurA now holds the blurred result)
    drawPass(programs.blur, blurA, () => {
      gl.bindTexture(gl.TEXTURE_2D, blurB.texture);
      gl.uniform1i(uniform(programs.blur, 'uSrc'), 0);
      gl.uniform2f(uniform(programs.blur, 'uTexelStep'), 0, 1 / blurHeight);
      gl.uniform1fv(uniform(programs.blur, 'uWeights'), paddedWeights);
      gl.uniform1i(uniform(programs.blur, 'uRadius'), blurRadius);
    });

    // 4. posterize + dilate X → dilateX (output res)
    drawPass(programs.posterizeDilateX, dilateX, () => {
      gl.bindTexture(gl.TEXTURE_2D, blurA.texture);
      gl.uniform1i(uniform(programs.posterizeDilateX, 'uSrc'), 0);
      gl.uniform2f(uniform(programs.posterizeDilateX, 'uTexelStep'), 1 / outputWidth, 0);
      gl.uniform1i(uniform(programs.posterizeDilateX, 'uRadius'), dilateRadius);
      gl.uniform1fv(uniform(programs.posterizeDilateX, 'uTable'), paddedTable);
      gl.uniform1i(uniform(programs.posterizeDilateX, 'uTableSize'), table.length);
    });

    // 5. dilate Y + multiply blend + sRGB encode → canvas
    drawPass(programs.dilateYBlend, null, () => {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, dilateX.texture);
      gl.uniform1i(uniform(programs.dilateYBlend, 'uDilated'), 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, blurA.texture);
      gl.uniform1i(uniform(programs.dilateYBlend, 'uBlurred'), 1);
      gl.activeTexture(gl.TEXTURE0);
      gl.uniform2f(uniform(programs.dilateYBlend, 'uTexelStep'), 0, 1 / outputHeight);
      gl.uniform1i(uniform(programs.dilateYBlend, 'uRadius'), dilateRadius);
    });
  };

  return {
    render,
    dispose(): void {
      if (disposed) return;
      disposed = true;
      outputCanvas.removeEventListener('webglcontextlost', handleContextLost);
      if (!gl.isContextLost()) {
        [blurA, blurB, dilateX].forEach((t) => {
          gl.deleteTexture(t.texture);
          gl.deleteFramebuffer(t.framebuffer);
        });
        gl.deleteTexture(srcTexture);
        Object.values(programs).forEach((p) => gl.deleteProgram(p));
      }
    },
    isContextLost: () => gl.isContextLost(),
  };
}
