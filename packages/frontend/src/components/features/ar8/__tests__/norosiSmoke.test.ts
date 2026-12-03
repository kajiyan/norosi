/**
 * norosi-smoke の単体テスト — tap hitbox と LOD をピン留めする。
 * tap は「描かれるリボンの幅（ribbonHitboxWidth）× 0.95h の不可視プレーン」だけを
 * raycast 対象にし、ぼかし分の余白（ribbonPadding）で広がった視覚メッシュの外縁は
 * タップできない。norosiPlacement の tap ハンドラが NOROSI_TAP_HITBOX_FLAG で選別する。
 */
import * as THREE from 'three';

import { NOROSI_TAP_HITBOX_FLAG, registerNorosiSmokeComponent } from '../norosiSmoke';
import { resolveTunables, ribbonHitboxWidth, ribbonPadding } from '../../norosiShaders';

/** Visual plane width / logical width with the default look. */
const PADDING = ribbonPadding(resolveTunables());
/** Tap hitbox width / logical width with the default look (narrower than PADDING). */
const HITBOX = ribbonHitboxWidth(resolveTunables());

type ComponentDef = {
  schema: Record<string, { default?: unknown }>;
  init: (this: FakeInstance) => void;
  tick: (this: FakeInstance, time: number, deltaMs: number) => void;
  remove: (this: FakeInstance) => void;
};

type FakeInstance = {
  el: {
    setObject3D: (name: string, obj: THREE.Object3D) => void;
    removeObject3D: (name: string) => void;
    sceneEl?: { camera: THREE.Camera; canvas: { clientWidth: number } };
    object3D?: THREE.Object3D;
  };
  data: Record<string, unknown>;
  [key: string]: unknown;
};

const registeredComponents: Record<string, ComponentDef> = {};

const makeInstance = (data: Record<string, unknown>) => {
  const objects: Record<string, THREE.Object3D> = {};
  const instance: FakeInstance = {
    el: {
      setObject3D: (name, obj) => {
        objects[name] = obj;
      },
      removeObject3D: (name) => {
        delete objects[name];
      },
    },
    data,
  };
  return { instance, objects };
};

const DATA = { width: 3, height: 25, topColor: '#F3A0B6', bottomColor: '#D3FFE2', opacity: 1 };

beforeAll(() => {
  (window as unknown as { AFRAME: unknown }).AFRAME = {
    THREE,
    components: registeredComponents,
    registerComponent: (name: string, def: unknown) => {
      registeredComponents[name] = def as ComponentDef;
    },
  };
  registerNorosiSmokeComponent();
});

afterAll(() => {
  delete (window as unknown as { AFRAME?: unknown }).AFRAME;
});

describe('norosi-smoke tap hitbox', () => {
  it('creates an invisible hitbox plane, ribbon-wide × 0.95h, beside the visual mesh', () => {
    const { instance, objects } = makeInstance(DATA);
    registeredComponents['norosi-smoke'].init.call(instance);

    const hitbox = objects.hitbox as THREE.Mesh;
    expect(hitbox).toBeDefined();
    const geo = hitbox.geometry as THREE.PlaneGeometry;
    expect(geo.parameters.width).toBeCloseTo(3 * HITBOX);
    expect(geo.parameters.height).toBeCloseTo(25 * 0.95);
    expect(hitbox.position.y).toBeCloseTo(25 / 2);
    expect(hitbox.userData[NOROSI_TAP_HITBOX_FLAG]).toBe(true);
    // 「描画されないが raycast には見える」マテリアル
    const mat = hitbox.material as THREE.MeshBasicMaterial;
    expect(hitbox.visible).toBe(true);
    expect(mat.opacity).toBe(0);
    expect(mat.transparent).toBe(true);
    expect(mat.colorWrite).toBe(false);
    expect(mat.depthWrite).toBe(false);
    expect(mat.depthTest).toBe(false);

    // 視覚メッシュは padding 幅で、タップ対象フラグを持たない
    const visual = objects.mesh as THREE.Mesh;
    expect((visual.geometry as THREE.PlaneGeometry).parameters.width).toBeCloseTo(3 * PADDING);
    expect(visual.userData[NOROSI_TAP_HITBOX_FLAG]).toBeUndefined();

    registeredComponents['norosi-smoke'].remove.call(instance);
  });

  it('raycast: the outer ribbons select, the padded visual edge does not', () => {
    const { instance, objects } = makeInstance(DATA);
    registeredComponents['norosi-smoke'].init.call(instance);
    const group = new THREE.Group();
    group.add(objects.mesh, objects.hitbox);
    group.updateMatrixWorld(true);

    const raycaster = new THREE.Raycaster();
    const castAt = (x: number) => {
      raycaster.set(new THREE.Vector3(x, 25 / 2, 10), new THREE.Vector3(0, 0, -1));
      return raycaster
        .intersectObjects([group], true)
        .filter((h) => h.object.userData?.[NOROSI_TAP_HITBOX_FLAG]);
    };

    // 視覚メッシュの外縁（hitbox と視覚メッシュの半幅の中間）→ miss
    const edge = (1.5 * HITBOX + 1.5 * PADDING) / 2;
    expect(castAt(edge)).toHaveLength(0);
    // 旧 hitbox（0.85w、半幅 1.275）の外で描かれる外側のリボン → 選択ヒット
    expect(1.5 * HITBOX).toBeGreaterThan(1.6);
    expect(castAt(1.6).length).toBeGreaterThan(0);
    // 中心 → 選択ヒット
    expect(castAt(0.5).length).toBeGreaterThan(0);

    registeredComponents['norosi-smoke'].remove.call(instance);
  });

  it('seeds the ribbon shapes from `seed` (schema default "" → built-in seed)', () => {
    const def = registeredComponents['norosi-smoke'];
    expect(def.schema.seed.default).toBe('');
    const a = makeInstance({ ...DATA, seed: '244499820122934587' });
    const b = makeInstance({ ...DATA, seed: '244499820122934587' });
    const c = makeInstance({ ...DATA, seed: '1' });
    const d = makeInstance(DATA); // no seed in data → DEFAULT_SEED, must not throw
    for (const { instance } of [a, b, c, d]) def.init.call(instance);
    const amps = (i: FakeInstance) =>
      (i._uniforms as { uWave: { value: THREE.Vector3[] } }).uWave.value.map((w) => w.toArray());
    expect(amps(a.instance)).toEqual(amps(b.instance));
    expect(amps(a.instance)).not.toEqual(amps(c.instance));
    expect(amps(d.instance)).toHaveLength(16);
    for (const { instance } of [a, b, c, d]) def.remove.call(instance);
  });

  it('tick advances uTime and leaves the LOD alone while the engine camera is absent', () => {
    const { instance } = makeInstance(DATA);
    const def = registeredComponents['norosi-smoke'];
    def.init.call(instance);
    const u = instance._uniforms as { uTime: { value: number }; uLod: { value: number } };
    for (let i = 0; i < 25; i++) def.tick.call(instance, i * 16, 16);
    expect(u.uTime.value).toBeCloseTo(0.4);
    expect(u.uLod.value).toBe(2);
    def.remove.call(instance);
  });

  it('tick measures the on-screen width and steps the LOD down and back up', () => {
    const { instance } = makeInstance(DATA);
    const def = registeredComponents['norosi-smoke'];
    def.init.call(instance);
    // Orthographic ±10 world units across the canvas: the 3-wide body spans 15 % of it
    const camera = new THREE.OrthographicCamera(-10, 10, 10, -10, 0.1, 100);
    camera.position.z = 10;
    camera.updateMatrixWorld();
    const canvas = { clientWidth: 2000 };
    instance.el.sceneEl = { camera, canvas };
    instance.el.object3D = new THREE.Object3D();
    const u = instance._uniforms as { uWidthPx: { value: number }; uLod: { value: number } };
    const measure = () => {
      for (let i = 0; i < 10; i++) def.tick.call(instance, i * 16, 16);
    };

    measure();
    expect(u.uWidthPx.value).toBeCloseTo(300); // 0.15 × 2000
    expect(u.uLod.value).toBe(2);
    canvas.clientWidth = 400; // 60 px
    measure();
    expect(u.uWidthPx.value).toBeCloseTo(60);
    expect(u.uLod.value).toBe(0);
    canvas.clientWidth = 800; // 120 px: up to medium, not high
    measure();
    expect(u.uLod.value).toBe(1);
    def.remove.call(instance);
  });

  it('remove() detaches and disposes both meshes', () => {
    const { instance, objects } = makeInstance(DATA);
    registeredComponents['norosi-smoke'].init.call(instance);
    const hitbox = objects.hitbox as THREE.Mesh;
    const geoDispose = jest.spyOn(hitbox.geometry, 'dispose');
    const matDispose = jest.spyOn(hitbox.material as THREE.Material, 'dispose');

    registeredComponents['norosi-smoke'].remove.call(instance);

    expect(objects.hitbox).toBeUndefined();
    expect(objects.mesh).toBeUndefined();
    expect(geoDispose).toHaveBeenCalled();
    expect(matDispose).toHaveBeenCalled();
  });
});
