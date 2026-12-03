import * as THREE from "three";
import { toScene } from "./frames";
import { palette, STACK_LOST_FADE_S } from "./style";

const DEFAULT_WIDTH_M = 1.9; // ego vehicle width fallback (design §5.2)
const TRAJ_Y = 0.03; // just above road surface
// See-through ribbon and its Stack lost ghost (design §6.5, mockups 01 and 03).
const OPACITY = 0.4;
const GHOST_OPACITY = 0.08;
// A message without points keeps the last ribbon this long, like the alert
// hold: a stack sends no points for a frame whose path fit is not good.
const HOLD_S = 0.5;
const EDGE_HALF_WIDTH_M = 0.15; // the lane departure line on the edge of the ribbon
// A path in the ego frame starts at the ego. A stack can send its path from the
// nearest point that it saw (VisionPilot: the first waypoint, about 9 m ahead).
// The page then draws the way from the car to that point. A first point that is
// farther than this is no path from the car, and the ribbon stays as sent.
const LEAD_IN_MAX_M = 20;

// The points from the car to the first point of the path, one per meter: a
// cubic that leaves the car straight ahead and meets the path with its heading.
export function leadIn(pts: [number, number][]): [number, number][] {
  const [x1, y1] = pts[0];
  if (x1 < 1 || x1 > LEAD_IN_MAX_M) return [];
  const slope = (pts[1][1] - y1) / (pts[1][0] - x1 || 1);
  const out: [number, number][] = [];
  for (let x = 0; x < x1 - 0.5; x++) {
    const t = x / x1;
    out.push([x, t * t * (3 - 2 * t) * y1 + t * t * (t - 1) * x1 * slope]);
  }
  return out;
}

export class TrajectoryRibbon {
  private scene: THREE.Scene;
  private mesh: THREE.Mesh | null = null;
  private geom: THREE.BufferGeometry | null = null;
  private mat: THREE.MeshBasicMaterial;
  private rawPts: [number, number][] = [];
  private rawWidthM = DEFAULT_WIDTH_M;
  private frame: "ego" | "map" = "ego";
  private vertexCapacity = 0;
  private lost = false;
  private emptyS: number | null = null; // time without points, null while the stack sends some
  private edgeMesh: THREE.Mesh | null = null;
  private edgeMat: THREE.MeshBasicMaterial;
  private edgeSide: "left" | "right" | null = null;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.mat = new THREE.MeshBasicMaterial({
      color: palette.traj,
      side: THREE.DoubleSide,
      depthWrite: false,
      transparent: true,
      opacity: OPACITY,
    });
    this.edgeMat = new THREE.MeshBasicMaterial({ color: palette.alert, side: THREE.DoubleSide });
  }

  setMsg(pts: [number, number][], widthM: number | undefined, frame: "ego" | "map"): void {
    // Restore the opacity after a stackLost ghost.
    this.lost = false;
    this.mat.opacity = OPACITY;
    if (pts.length < 2 && this.rawPts.length >= 2) {
      this.emptyS ??= 0; // tick() lets go of the ribbon after HOLD_S
      return;
    }
    this.emptyS = null;
    this.rawPts = pts;
    this.rawWidthM = widthM ?? DEFAULT_WIDTH_M;
    this.frame = frame;
  }

  // An ego-frame ribbon moves with ego. A map-frame ribbon and a lost stack's ghost stay put.
  get followsEgo(): boolean {
    return this.frame === "ego" && !this.lost;
  }

  setAlert(isAlert: boolean): void {
    this.mat.color.setHex(isAlert ? palette.alert : palette.traj);
  }

  // Lane departure (design §6.3): a red line on that edge of the ribbon, which
  // stands for the lane line of a stack that sends no lanes. The next rebuild draws it.
  setEdgeAlert(side: "left" | "right" | null): void {
    this.edgeSide = side;
    this.edgeMat.color.setHex(palette.alert);
    if (!side && this.edgeMesh) this.edgeMesh.visible = false;
  }

  // Start the fade to ghost opacity (design §6.3 Stack lost). tick() runs it.
  stackLost(): void {
    this.lost = true;
  }

  tick(dt: number): void {
    if (this.emptyS !== null && (this.emptyS += dt) >= HOLD_S) {
      this.emptyS = null;
      this.rawPts = [];
      if (this.mesh) this.mesh.visible = false;
      if (this.edgeMesh) this.edgeMesh.visible = false;
    }
    if (this.lost && this.mat.opacity > GHOST_OPACITY) {
      const step = ((OPACITY - GHOST_OPACITY) * dt) / STACK_LOST_FADE_S;
      this.mat.opacity = Math.max(GHOST_OPACITY, this.mat.opacity - step);
    }
  }

  // Rebuild ribbon geometry with the current ego pose. main.ts calls it when a
  // message arrives, and on every ego move while followsEgo is true.
  rebuild(egoSceneX: number, egoSceneZ: number, egoYaw: number): void {
    const pts = this.rawPts;
    if (pts.length < 2) {
      if (this.mesh) this.mesh.visible = false;
      if (this.edgeMesh) this.edgeMesh.visible = false;
      return;
    }

    // Convert raw points to scene space.
    const sp = (this.frame === "ego" ? leadIn(pts).concat(pts) : pts).map(([lx, ly]) =>
      toScene(this.frame, lx, ly, egoSceneX, egoSceneZ, egoYaw),
    );

    const n = sp.length;
    const hw = this.rawWidthM / 2;
    // 2 vertices per point (left and right edge of ribbon).
    const vertCount = n * 2;

    if (!this.geom) {
      this.geom = new THREE.BufferGeometry();
      this.mesh = new THREE.Mesh(this.geom, this.mat);
      this.scene.add(this.mesh);
      // The edge line is a strip along the same points, so it shares the index.
      this.edgeMesh = new THREE.Mesh(new THREE.BufferGeometry(), this.edgeMat);
      this.edgeMesh.visible = false;
      this.scene.add(this.edgeMesh);
    }
    const edgeGeom = this.edgeMesh!.geometry;

    // Reallocate buffers only when ribbon length changes (avoids GPU realloc each frame).
    if (this.vertexCapacity !== n) {
      this.vertexCapacity = n;
      this.geom.setAttribute(
        "position",
        new THREE.BufferAttribute(new Float32Array(vertCount * 3), 3),
      );
      const idxCount = (n - 1) * 6;
      const idx = new Uint16Array(idxCount);
      for (let i = 0; i < n - 1; i++) {
        const li = i * 2;
        const ri = i * 2 + 1;
        const ln = (i + 1) * 2;
        const rn = (i + 1) * 2 + 1;
        const b = i * 6;
        idx[b] = li;
        idx[b + 1] = ri;
        idx[b + 2] = ln;
        idx[b + 3] = ri;
        idx[b + 4] = rn;
        idx[b + 5] = ln;
      }
      this.geom.setIndex(new THREE.BufferAttribute(idx, 1));
      edgeGeom.setAttribute(
        "position",
        new THREE.BufferAttribute(new Float32Array(vertCount * 3), 3),
      );
      edgeGeom.setIndex(this.geom.index);
    }

    const posAttr = this.geom.attributes.position as THREE.BufferAttribute;
    const arr = posAttr.array as Float32Array;
    const edgeAttr = edgeGeom.attributes.position as THREE.BufferAttribute;
    const edge = edgeAttr.array as Float32Array;
    // Offset of the edge line's two sides from the path along (px, pz), which
    // points to the right of the path: scene x is ego left (frames.ts).
    const side = this.edgeSide === "left" ? -1 : 1;
    const e0 = side * hw + EDGE_HALF_WIDTH_M;
    const e1 = side * hw - EDGE_HALF_WIDTH_M;

    for (let i = 0; i < n; i++) {
      // Direction at this point: centered difference for interior, forward/back for ends.
      let dx: number, dz: number;
      if (i === 0) {
        dx = sp[1].x - sp[0].x;
        dz = sp[1].z - sp[0].z;
      } else if (i === n - 1) {
        dx = sp[n - 1].x - sp[n - 2].x;
        dz = sp[n - 1].z - sp[n - 2].z;
      } else {
        dx = sp[i + 1].x - sp[i - 1].x;
        dz = sp[i + 1].z - sp[i - 1].z;
      }
      const len = Math.sqrt(dx * dx + dz * dz) || 1;
      dx /= len;
      dz /= len;
      // Perpendicular in the xz plane, to the right of the forward direction.
      const px = -dz;
      const pz = dx;

      const base = i * 6;
      // Right edge vertex.
      arr[base] = sp[i].x + hw * px;
      arr[base + 1] = TRAJ_Y;
      arr[base + 2] = sp[i].z + hw * pz;
      // Left edge vertex.
      arr[base + 3] = sp[i].x - hw * px;
      arr[base + 4] = TRAJ_Y;
      arr[base + 5] = sp[i].z - hw * pz;
      if (this.edgeSide) {
        edge[base] = sp[i].x + e0 * px;
        edge[base + 1] = TRAJ_Y + 0.01;
        edge[base + 2] = sp[i].z + e0 * pz;
        edge[base + 3] = sp[i].x + e1 * px;
        edge[base + 4] = TRAJ_Y + 0.01;
        edge[base + 5] = sp[i].z + e1 * pz;
      }
    }

    posAttr.needsUpdate = true;
    this.geom.computeBoundingSphere();
    this.mesh!.visible = true;
    this.edgeMesh!.visible = this.edgeSide !== null;
    if (this.edgeSide) {
      edgeAttr.needsUpdate = true;
      edgeGeom.computeBoundingSphere();
    }
  }

  clear(): void {
    if (this.mesh) {
      this.scene.remove(this.mesh, this.edgeMesh!);
      this.geom?.dispose();
      this.edgeMesh!.geometry.dispose();
      this.mesh = null;
      this.geom = null;
      this.edgeMesh = null;
    }
    this.vertexCapacity = 0;
    this.rawPts = [];
    this.emptyS = null;
  }
}
