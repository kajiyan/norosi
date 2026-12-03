/**
 * Yaw-only billboard for the AR smoke: every frame the Norosi entity turns to face the
 * camera, `yaw = atan2(camX − worldX, camZ − worldZ)`, with no pitch so the tall smoke
 * column never flips. The smoke plane faces +Z, so this turn keeps its face toward the
 * user from ANY bearing. (Ported in Phase 5b from the former R3F /ar Norosi, whose
 * billboard has since been removed — this is the only one now.)
 *
 * The Norosi entity lives inside the north-aligned geo-wrapper (norosiPlacement), which
 * is rotated per frame, so a plain local `rotation.set(0, yaw, 0)` would be off by the
 * wrapper's turn. Instead this sets the entity's WORLD yaw via world matrices and
 * converts back to a LOCAL quaternion, cancelling the wrapper's rotation.
 *
 * Like norosiSmoke/norosiText, all THREE objects are built with `AFRAME.THREE` (8frame's
 * three), NOT the app's `three`, to dodge the dual-three trap.
 */

type ThreeNS = typeof import('three');
type AframeGlobal = {
  THREE: ThreeNS;
  components: Record<string, unknown>;
  registerComponent: (name: string, definition: Record<string, unknown>) => void;
};

type BillboardThis = {
  el: {
    sceneEl: { camera?: import('three').Camera } | null;
    object3D: import('three').Object3D;
  };
  _pos: import('three').Vector3;
  _cam: import('three').Vector3;
  _q: import('three').Quaternion;
  _e: import('three').Euler;
  _pq: import('three').Quaternion;
};

/** Registers the `norosi-billboard` A-Frame component once. Idempotent. */
export function registerNorosiBillboardComponent(): void {
  const aframe = (window as unknown as { AFRAME?: AframeGlobal }).AFRAME;
  if (!aframe || aframe.components['norosi-billboard']) return;
  const THREE = aframe.THREE;

  aframe.registerComponent('norosi-billboard', {
    init(this: BillboardThis) {
      this._pos = new THREE.Vector3();
      this._cam = new THREE.Vector3();
      this._q = new THREE.Quaternion();
      this._e = new THREE.Euler(0, 0, 0, 'YXZ');
      this._pq = new THREE.Quaternion();
    },

    tick(this: BillboardThis) {
      const cam = this.el.sceneEl?.camera;
      if (!cam) return;
      const obj = this.el.object3D;
      obj.getWorldPosition(this._pos);
      cam.getWorldPosition(this._cam);
      // Yaw-only: face the camera, no pitch.
      const yaw = Math.atan2(this._cam.x - this._pos.x, this._cam.z - this._pos.z);
      this._e.set(0, yaw, 0);
      this._q.setFromEuler(this._e);
      // Desired WORLD yaw → LOCAL quaternion (the geo-wrapper parent rotates per frame).
      const parent = obj.parent;
      if (parent) {
        parent.getWorldQuaternion(this._pq);
        this._pq.invert();
        this._q.premultiply(this._pq);
      }
      obj.quaternion.copy(this._q);
    },
  });
}
