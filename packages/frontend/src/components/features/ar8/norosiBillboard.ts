/**
 * Phase 5b — port the PRODUCTION Norosi yaw-only billboard into the 8th Wall A-Frame
 * sky scene. /ar's Norosi billboards toward the camera every frame (Norosi.tsx
 * useFrame): `yaw = atan2(camX − worldX, camZ − worldZ); group.rotation.set(0, yaw, 0)`
 * — yaw-only (no pitch) so the tall smoke column never flips. The smoke plane faces +Z,
 * so this turn keeps its face toward the user from ANY bearing.
 *
 * Adaptation (engine-forced, result identical to /ar): the Norosi entity lives inside
 * the north-aligned geo-wrapper (norosiPlacement), which is rotated per frame. /ar's
 * `group.rotation.set(0, yaw, 0)` assumes an unrotated parent; here we instead set the
 * entity's WORLD yaw to face the camera via world matrices and convert back to a LOCAL
 * quaternion, so the wrapper's rotation is cancelled out and the smoke faces the camera
 * in world space exactly as in /ar.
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
      // Production yaw-only billboard (Norosi.tsx): face the camera, no pitch.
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
