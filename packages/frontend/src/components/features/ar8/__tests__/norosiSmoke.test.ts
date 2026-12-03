/**
 * norosi-smoke の単体テスト — /ar パリティの tap hitbox をピン留めする。
 * /ar（Norosi.tsx）は「論理サイズの 0.85w×0.95h の不可視プレーン」だけを
 * raycast 対象にしており、sway padding（1.6×）で広がった視覚メッシュは
 * タップできない。/ar8 の norosi-smoke も同じ2枚目メッシュを持ち、
 * norosiPlacement の tap ハンドラが NOROSI_TAP_HITBOX_FLAG で選別する。
 */
import * as THREE from 'three';

import { NOROSI_TAP_HITBOX_FLAG, registerNorosiSmokeComponent } from '../norosiSmoke';

type ComponentDef = {
  schema: Record<string, { default?: unknown }>;
  init: (this: FakeInstance) => void;
  remove: (this: FakeInstance) => void;
};

type FakeInstance = {
  el: {
    setObject3D: (name: string, obj: THREE.Object3D) => void;
    removeObject3D: (name: string) => void;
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

describe('norosi-smoke tap hitbox (/ar parity)', () => {
  it('creates an invisible hitbox plane at 0.85w×0.95h beside the visual mesh', () => {
    const { instance, objects } = makeInstance(DATA);
    registeredComponents['norosi-smoke'].init.call(instance);

    const hitbox = objects.hitbox as THREE.Mesh;
    expect(hitbox).toBeDefined();
    const geo = hitbox.geometry as THREE.PlaneGeometry;
    expect(geo.parameters.width).toBeCloseTo(3 * 0.85);
    expect(geo.parameters.height).toBeCloseTo(25 * 0.95);
    expect(hitbox.position.y).toBeCloseTo(25 / 2);
    expect(hitbox.userData[NOROSI_TAP_HITBOX_FLAG]).toBe(true);
    // Norosi.tsx と同じ「描画されないが raycast には見える」マテリアル
    const mat = hitbox.material as THREE.MeshBasicMaterial;
    expect(hitbox.visible).toBe(true);
    expect(mat.opacity).toBe(0);
    expect(mat.transparent).toBe(true);
    expect(mat.colorWrite).toBe(false);
    expect(mat.depthWrite).toBe(false);
    expect(mat.depthTest).toBe(false);

    // 視覚メッシュは sway padding 幅で、タップ対象フラグを持たない
    const visual = objects.mesh as THREE.Mesh;
    expect((visual.geometry as THREE.PlaneGeometry).parameters.width).toBeCloseTo(3 * 1.6);
    expect(visual.userData[NOROSI_TAP_HITBOX_FLAG]).toBeUndefined();

    registeredComponents['norosi-smoke'].remove.call(instance);
  });

  it('raycast: the sway-padded visual edge does NOT select, the hitbox does', () => {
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

    // x=2.0: 視覚メッシュ内（半幅 2.4）だが hitbox 外（半幅 1.275）→ /ar では miss
    expect(castAt(2.0)).toHaveLength(0);
    // x=1.0: hitbox 内 → 選択ヒット
    expect(castAt(1.0).length).toBeGreaterThan(0);

    registeredComponents['norosi-smoke'].remove.call(instance);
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
