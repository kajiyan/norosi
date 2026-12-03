import { configureStore } from '@reduxjs/toolkit';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { Provider } from 'react-redux';
import { clientMessages } from '@/i18n/messages';

jest.mock('next/dynamic', () => ({ __esModule: true, default: () => () => null }));
jest.mock('../norosiPlacement', () => ({
  attachNorosiPlacement: () => ({ cleanup: () => {}, setNFTs: () => {} }),
}));

// ARView8 reads the engine flag at import, so it is imported inside the test.
process.env.NEXT_PUBLIC_AR_ENGINE = '8thwall';

afterAll(() => {
  delete process.env.NEXT_PUBLIC_AR_ENGINE;
  delete (window as { XR8?: unknown }).XR8;
});

const ENGINE_SCRIPT_COUNT = 4;
const engineScripts = () => document.querySelectorAll<HTMLScriptElement>('script[data-ar8-engine]');
const scenes = () => document.querySelectorAll('a-scene');
const host = () => document.querySelector<HTMLDivElement>('div[data-ar8-host]');
const html = () => document.documentElement.classList;

type SceneStub = HTMLElement & { pause: jest.Mock; play: jest.Mock; resize: jest.Mock };
type Lifecycle = {
  onSessionAttach?: () => void;
  onSessionDetach?: () => void;
  onCameraStatusChange?: (e: { status?: string }) => void;
};

// The engine API the component touches: the lifecycle observer it registers. Pause /
// resume go through the A-Frame scene (`xrconfig` component), stubbed on the scene.
const lifecycle: Lifecycle = {};
(window as { XR8?: unknown }).XR8 = {
  addCameraPipelineModule: (m: Lifecycle & { name: string }) => {
    lifecycle.onSessionAttach = m.onSessionAttach;
    lifecycle.onSessionDetach = m.onSessionDetach;
    lifecycle.onCameraStatusChange = m.onCameraStatusChange;
  },
};

async function renderView(locale: 'ja' = 'ja') {
  const { default: ARView8 } = await import('../ARView8');
  const messages = clientMessages(locale);
  const utils = render(
    <NextIntlClientProvider locale={locale} messages={messages}>
      <Provider store={configureStore({ reducer: () => ({}) })}>
        <ARView8 />
      </Provider>
    </NextIntlClientProvider>,
  );
  return { ...utils, messages };
}

/**
 * jsdom never fetches the engine scripts: "load" each injected tag in turn. A tag
 * that already loaded (a remount in the same document) is left alone — the
 * component resolves it from `data-ar8-loaded` without waiting for an event.
 */
async function loadEngineScripts(): Promise<void> {
  for (let n = 0; n < ENGINE_SCRIPT_COUNT; n++) {
    await waitFor(() => expect(engineScripts().length).toBeGreaterThan(n));
    const script = engineScripts()[n];
    if (script.dataset.ar8Loaded !== '1') fireEvent.load(script);
  }
}

it('boots in Japanese and hands the landing page its Japanese copy intact', async () => {
  const { messages } = await renderView();
  expect(screen.getByText('ARを起動中……')).toBeInTheDocument();

  await loadEngineScripts();
  await waitFor(() => expect(screen.queryByText('ARを起動中……')).toBeNull());

  // The scene lives in a body-level host, not in the React tree, and the lifecycle
  // observer was registered before it connected.
  expect(host()).not.toBeNull();
  expect(host()!.contains(document.querySelector('a-scene'))).toBe(true);
  expect(lifecycle.onSessionAttach).toBeDefined();

  // A-Frame's attribute parser: pairs split on ';', each at its first ':'.
  const attr = document.querySelector('a-scene')?.getAttribute('landing-page') ?? '';
  const parsed = Object.fromEntries(
    attr.split(';').map((pair) => {
      const at = pair.indexOf(':');
      return [pair.slice(0, at).trim(), pair.slice(at + 1).trim()];
    }),
  );
  expect(parsed).toMatchObject(messages.Ar.landing);
});

// Map ⇄ AR is a client-side navigation (Issue #386), so the engine view is unmounted
// and remounted within ONE document. The engine cannot survive a scene re-creation
// (a new `xrweb` component throws once XR8 has run) and cannot be re-run after
// `XR8.stop()` (the binding nulls its runConfig and strands its render gate), so the
// one scene is PARKED with scene.pause() and RE-ACTIVATED with scene.play(), driven by
// the engine's session lifecycle. These tests run in order on that one scene.
describe('remount in the same document (one parked scene)', () => {
  let scene: SceneStub;
  const runxr = jest.fn();

  beforeAll(() => {
    scene = scenes()[0] as SceneStub;
    scene.pause = jest.fn();
    scene.play = jest.fn();
    scene.resize = jest.fn();
    scene.addEventListener('runxr', runxr);
  });

  it('startup failed before any session (camera denied): nothing to pause, the run is retried on return; leaving during that startup parks right after the session attaches', async () => {
    // The boot above left a start pending; the camera then fails — after the boot
    // test's auto-unmount, i.e. under the Map, which is why the engine's pipeline
    // reports it (document lifetime), not a per-visit DOM listener.
    lifecycle.onCameraStatusChange!({ status: 'failed' });
    // (that auto-unmount already parked: nothing attached → nothing paused)
    expect(scene.pause).not.toHaveBeenCalled();
    expect(host()!.hidden).toBe(true);
    expect(html().contains('ar8-parked')).toBe(true);

    const retry = await renderView();
    await waitFor(() => expect(runxr).toHaveBeenCalledTimes(1)); // retried, not re-created
    expect(scenes()).toHaveLength(1);
    expect(engineScripts()).toHaveLength(ENGINE_SCRIPT_COUNT);
    expect(host()!.hidden).toBe(false);
    expect(html().contains('ar8-parked')).toBe(false);
    expect(html().contains('a-fullscreen')).toBe(true);

    retry.unmount(); // left while the retried start is still in flight
    expect(scene.pause).not.toHaveBeenCalled(); // the engine would ignore it anyway
    expect(host()!.hidden).toBe(true);

    lifecycle.onSessionAttach!(); // …the camera comes up under the Map
    await waitFor(() => expect(scene.pause).toHaveBeenCalledTimes(1)); // → parked at once
  });

  it('a parked scene is played on return and parked again on exit, never re-run', async () => {
    document.documentElement.classList.remove('a-fullscreen');
    const second = await renderView();
    await waitFor(() => expect(scene.play).toHaveBeenCalledTimes(1));
    expect(scenes()).toHaveLength(1);
    expect(engineScripts()).toHaveLength(ENGINE_SCRIPT_COUNT);
    expect(host()!.hidden).toBe(false);
    expect(html().contains('ar8-parked')).toBe(false);
    expect(html().contains('a-fullscreen')).toBe(true);
    expect(scene.resize).toHaveBeenCalled();
    expect(runxr).toHaveBeenCalledTimes(1); // still only the earlier retry
    expect(screen.queryByText('ARを起動中……')).toBeNull();

    second.unmount(); // attached and playing → parked immediately
    expect(scene.pause).toHaveBeenCalledTimes(2);
    expect(host()!.hidden).toBe(true);
    expect(html().contains('ar8-parked')).toBe(true);
    expect(html().contains('a-fullscreen')).toBe(false);
  });

  it('a session the engine itself tore down (runtime error → XR8.stop) cannot be re-run: the init error shows instead', async () => {
    lifecycle.onSessionDetach!();
    scene.play.mockClear();

    const { messages, unmount } = await renderView();
    await waitFor(() =>
      expect(screen.getByText(messages.Ar.engine.error.init)).toBeInTheDocument(),
    );
    expect(scene.play).not.toHaveBeenCalled();
    expect(runxr).toHaveBeenCalledTimes(1);
    unmount();
  });

  it('leaving the FIRST visit before the scene exists leaves no stale parking behind the next boot (Codex P1)', async () => {
    const { __resetAr8ForTests } = await import('../ARView8');
    __resetAr8ForTests(); // a fresh document as far as the engine state is concerned
    // Hold the script chain: one tag is "still downloading", so no scene can be built.
    const held = engineScripts()[ENGINE_SCRIPT_COUNT - 1];
    held.dataset.ar8Loaded = '';

    const first = await renderView();
    first.unmount(); // left during the script load: nothing to park, intent recorded
    expect(scenes()).toHaveLength(0);
    expect(html().contains('ar8-parked')).toBe(true);

    const second = await renderView();
    // The script chain reaches the held tag a few microtasks after mount.
    await new Promise((r) => setTimeout(r, 0));
    fireEvent.load(held); // the engine becomes ready during THIS, active visit
    await waitFor(() => expect(scenes()).toHaveLength(1));
    expect(html().contains('ar8-parked')).toBe(false);
    const fresh = scenes()[0] as SceneStub;
    fresh.pause = jest.fn();
    fresh.play = jest.fn();

    lifecycle.onSessionAttach!(); // the camera comes up while the user is IN AR
    await new Promise((r) => setTimeout(r, 10));
    expect(fresh.pause).not.toHaveBeenCalled(); // no stale park

    second.unmount(); // a real exit parks it
    expect(fresh.pause).toHaveBeenCalledTimes(1);
    expect(html().contains('ar8-parked')).toBe(true);
  });
});
