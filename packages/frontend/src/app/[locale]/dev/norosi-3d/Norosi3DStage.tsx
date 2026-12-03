'use client';

import dynamic from 'next/dynamic';
import { useEffect, useState } from 'react';
import { WaveSVG } from '@/components/features/WaveSVG';
import {
  RIBBON_TUNABLES,
  RIBBON_TUNABLE_KEYS,
  resolveTunables,
  type RibbonTunableKey,
  type RibbonTunables,
} from '@/components/features/norosiShaders';
import { WEATHER_TOKEN_COLORS } from '@/lib/weatherTokens';

// R3F / three need the DOM (same pattern as the production MintSuccessDialog)
const Norosi3DCanvas = dynamic(() => import('./Norosi3DCanvas').then((mod) => mod.Norosi3DCanvas), {
  ssr: false,
});

/** A real Polygon token (tree 489, "西崎"), so the WaveSVG reference is a real NFT. */
const DEFAULT_SEED = '244499820122934587';
const DEFAULT_COLOR = 1;
const DEFAULT_TEXT = 'NOROSI';

const BACKGROUNDS = {
  sky: 'linear-gradient(180deg, #87CEEB 0%, #B0E0E6 55%, #FFFFFF 100%)',
  night: 'linear-gradient(180deg, #0a0a2e 0%, #1a1a4e 55%, #2a2a5e 100%)',
  white: '#ffffff',
  blue: '#0000ff',
} as const;
type Background = keyof typeof BACKGROUNDS;

const LABELS: Record<RibbonTunableKey, string> = {
  bandPx: '模様の縮尺（煙の幅 = NFT の何 px か）',
  waveCount: 'リボンの本数',
  parentWaveCount: '下半分のリボンの本数（NFT の親の波）',
  ampScale: 'うねりの大きさ（倍）',
  freqScale: 'うねりの細かさ（倍）',
  blurSigma: 'ぼかし σ（NFT 9）',
  dilate: '膨らみ（NFT 3）',
  levels: '階調の段数（NFT 3）',
  alphaSteps: '透明度も段にする（案C）',
  density: '濃さ',
  topAlpha: '先端の不透明度（NFT の子なしは 0）',
  gradientStart: '下端の色に変わり始める位置（上から、NFT 0.7）',
  colorBlend: '色の切り替えのなめらかさ（0 = NFT どおりパキッと）',
  coreWidth: '芯の幅（煙の幅比、0 = なし）',
  dashGap: '縞の隙間 px（NFT 6）',
  dashStagger: '縞をリボンごとにずらす',
  flowSpeed: '縞の上昇速度（NFT 1）',
  swayAmplitude: '柱全体の揺れ',
  swayFrequency: '揺れの周期',
};

const COLOR_NAMES = Object.keys(WEATHER_TOKEN_COLORS);

export interface Norosi3DState {
  lod: 'low' | 'medium' | 'high';
  /** As typed; '' (while editing) means DEFAULT_SEED */
  seed: string;
  colorIndex: number;
  /** Gradient bottom colour; -1 = same as colorIndex */
  parentColorIndex: number;
  text: string;
  bg: Background;
  tunables: RibbonTunables;
}

function parseState(query: Record<string, string>): Norosi3DState {
  const num = (key: string): number | undefined => {
    const value = query[key];
    if (value === undefined || value === '') return undefined;
    const n = Number(value);
    return Number.isFinite(n) ? n : undefined;
  };
  const index = (n: number | undefined, fallback: number, min: number) =>
    n === undefined ? fallback : Math.min(COLOR_NAMES.length - 1, Math.max(min, Math.round(n)));
  const partial: Partial<RibbonTunables> = {};
  for (const key of RIBBON_TUNABLE_KEYS) {
    const n = num(key);
    if (n !== undefined) partial[key] = n;
  }
  return {
    lod: query.lod === 'low' || query.lod === 'medium' ? query.lod : 'high',
    seed: query.seed || DEFAULT_SEED,
    colorIndex: index(num('color'), DEFAULT_COLOR, 0),
    parentColorIndex: index(num('parent'), -1, -1),
    text: query.text ?? DEFAULT_TEXT,
    bg: query.bg && query.bg in BACKGROUNDS ? (query.bg as Background) : 'sky',
    tunables: resolveTunables(partial),
  };
}

/** Only what differs from the defaults, so the URL stays short. */
function toQuery(state: Norosi3DState): string {
  const params = new URLSearchParams();
  if (state.lod !== 'high') params.set('lod', state.lod);
  if (state.seed && state.seed !== DEFAULT_SEED) params.set('seed', state.seed);
  if (state.colorIndex !== DEFAULT_COLOR) params.set('color', String(state.colorIndex));
  if (state.parentColorIndex !== -1) params.set('parent', String(state.parentColorIndex));
  if (state.text !== DEFAULT_TEXT) params.set('text', state.text);
  if (state.bg !== 'sky') params.set('bg', state.bg);
  for (const key of RIBBON_TUNABLE_KEYS) {
    if (state.tunables[key] !== RIBBON_TUNABLES[key].default) {
      params.set(key, String(state.tunables[key]));
    }
  }
  return params.toString();
}

export function Norosi3DStage({ initialQuery }: { initialQuery: Record<string, string> }) {
  const [state, setState] = useState(() => parseState(initialQuery));
  const [copied, setCopied] = useState(false);

  // Keep the URL in step so a reload or a shared link shows the same look.
  // history.state is passed through: a null state makes Next drop its own entry.
  useEffect(() => {
    const qs = toQuery(state);
    window.history.replaceState(
      window.history.state,
      '',
      `${window.location.pathname}${qs ? `?${qs}` : ''}`,
    );
  }, [state]);

  const set = (patch: Partial<Norosi3DState>) => setState((s) => ({ ...s, ...patch }));
  const setTunable = (key: RibbonTunableKey, value: number) =>
    setState((s) => ({ ...s, tunables: { ...s.tunables, [key]: value } }));

  const copyUrl = () => {
    void navigator.clipboard.writeText(window.location.href).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  const seed = state.seed || DEFAULT_SEED;
  // WaveSVG hashes the id as a uint256; a non-numeric dev seed gets a stand-in
  const referenceTokenId = /^\d+$/.test(seed) ? seed : '0';
  const parentIndex = state.parentColorIndex < 0 ? state.colorIndex : state.parentColorIndex;
  const colorOptions = COLOR_NAMES.map((name, i) => (
    <option key={name} value={i}>
      {i} {name}
    </option>
  ));

  return (
    // Padding keeps the stage clear of the app's fixed header and bottom Bar
    <main className="flex flex-wrap items-start gap-6 bg-white px-6 pt-[88px] pb-[120px] text-[13px] text-stone-800">
      <div
        data-testid="norosi-3d-stage"
        className="relative shrink-0"
        style={{ width: 420, height: 640, background: BACKGROUNDS[state.bg] }}
      >
        <Norosi3DCanvas state={{ ...state, seed }} />
      </div>

      <div className="flex w-[300px] shrink-0 flex-col gap-2">
        <div data-testid="norosi-3d-reference" style={{ width: 300, height: 300 }}>
          <WaveSVG
            tokenId={referenceTokenId}
            colorIndex={state.colorIndex}
            referenceColorIndex={parentIndex}
            refCount={0}
            hasParent={state.tunables.topAlpha >= 0.5}
          />
        </div>
        <p className="text-stone-500">
          参考: 同じ tokenId・色の NFT（WaveSVG）。波の形は 3D とは別の乱数
        </p>
      </div>

      <form
        className="flex w-[360px] shrink-0 flex-col gap-3"
        onSubmit={(e) => e.preventDefault()}
        aria-label="煙の見た目の調整"
      >
        <div className="grid grid-cols-2 gap-2">
          <label className="flex flex-col gap-1">
            色
            <select
              value={state.colorIndex}
              onChange={(e) => set({ colorIndex: Number(e.target.value) })}
              className="border border-stone-400 px-1 py-0.5"
            >
              {colorOptions}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            下端の色（親）
            <select
              value={state.parentColorIndex}
              onChange={(e) => set({ parentColorIndex: Number(e.target.value) })}
              className="border border-stone-400 px-1 py-0.5"
            >
              <option value={-1}>同じ色</option>
              {colorOptions}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            背景
            <select
              value={state.bg}
              onChange={(e) => set({ bg: e.target.value as Background })}
              className="border border-stone-400 px-1 py-0.5"
            >
              {Object.keys(BACKGROUNDS).map((key) => (
                <option key={key} value={key}>
                  {key}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            LOD
            <select
              value={state.lod}
              onChange={(e) => set({ lod: e.target.value as Norosi3DState['lod'] })}
              className="border border-stone-400 px-1 py-0.5"
            >
              <option value="high">high</option>
              <option value="medium">medium（膨らみなし）</option>
              <option value="low">low（段なし）</option>
            </select>
          </label>
          <label className="col-span-2 flex flex-col gap-1">
            流れる文字
            <input
              value={state.text}
              onChange={(e) => set({ text: e.target.value })}
              className="border border-stone-400 px-1 py-0.5"
            />
          </label>
          <label className="col-span-2 flex flex-col gap-1">
            seed（tokenId）
            <input
              value={state.seed}
              onChange={(e) => set({ seed: e.target.value })}
              className="border border-stone-400 px-1 py-0.5 font-mono"
            />
          </label>
        </div>

        {RIBBON_TUNABLE_KEYS.map((key) => {
          const spec = RIBBON_TUNABLES[key];
          const value = state.tunables[key];
          const changed = value !== spec.default;
          if (key === 'alphaSteps') {
            return (
              <label key={key} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={value === 1}
                  onChange={(e) => setTunable(key, e.target.checked ? 1 : 0)}
                />
                <span className={changed ? 'font-bold' : undefined}>{LABELS[key]}</span>
              </label>
            );
          }
          return (
            <label key={key} className="flex flex-col gap-0.5">
              <span className="flex justify-between">
                <span className={changed ? 'font-bold' : undefined}>{LABELS[key]}</span>
                <span className="font-mono tabular-nums">
                  {value}
                  {changed && <span className="text-stone-400">（既定 {spec.default}）</span>}
                </span>
              </span>
              <input
                type="range"
                min={spec.min}
                max={spec.max}
                step={spec.step}
                value={value}
                onChange={(e) => setTunable(key, Number(e.target.value))}
              />
            </label>
          );
        })}

        <div className="flex gap-2">
          <button
            type="button"
            className="flex-1 border border-stone-600 px-2 py-1"
            onClick={() => set({ tunables: resolveTunables() })}
          >
            既定に戻す
          </button>
          <button
            type="button"
            className="flex-1 border border-stone-600 bg-stone-600 px-2 py-1 text-white"
            onClick={copyUrl}
          >
            {copied ? 'コピーしました' : 'URL をコピー'}
          </button>
        </div>
      </form>
    </main>
  );
}
