import { describe, it, expect, beforeEach } from "vitest";
import * as THREE from "three";
import { TrajectoryRibbon } from "./trajectory";

function makeScene() {
  return new THREE.Scene();
}

function ribbonMesh(scene: THREE.Scene): THREE.Mesh | undefined {
  return scene.children.find((c) => c instanceof THREE.Mesh) as THREE.Mesh | undefined;
}

// ---------------------------------------------------------------------------
// Basic scene management
// ---------------------------------------------------------------------------

describe("TrajectoryRibbon — scene management", () => {
  let scene: THREE.Scene;
  let ribbon: TrajectoryRibbon;

  beforeEach(() => {
    scene = makeScene();
    ribbon = new TrajectoryRibbon(scene);
  });

  it("adds a mesh to the scene after first rebuild with enough points", () => {
    ribbon.setMsg(
      [
        [0, 0],
        [5, 0],
        [10, 0],
      ],
      2.3,
      "ego",
    );
    ribbon.rebuild(0, 0, 0);
    expect(ribbonMesh(scene)).toBeDefined();
  });

  it("mesh is invisible when fewer than 2 points are provided", () => {
    ribbon.setMsg([[0, 0]], undefined, "ego");
    ribbon.rebuild(0, 0, 0);
    const mesh = ribbonMesh(scene);
    // Either no mesh or not visible.
    expect(mesh === undefined || mesh.visible === false).toBe(true);
  });

  it("clear removes the mesh from the scene", () => {
    ribbon.setMsg(
      [
        [0, 0],
        [10, 0],
      ],
      2.0,
      "ego",
    );
    ribbon.rebuild(0, 0, 0);
    ribbon.clear();
    expect(ribbonMesh(scene)).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Vertex count
// ---------------------------------------------------------------------------

describe("TrajectoryRibbon — geometry", () => {
  it("creates 2*N vertices for N trajectory points", () => {
    const scene = makeScene();
    const ribbon = new TrajectoryRibbon(scene);
    const pts: [number, number][] = [
      [0, 0],
      [5, 0],
      [10, 0],
      [15, 0],
    ];
    ribbon.setMsg(pts, 2.0, "ego");
    ribbon.rebuild(0, 0, 0);
    const mesh = ribbonMesh(scene)!;
    const pos = mesh.geometry.attributes.position as THREE.BufferAttribute;
    expect(pos.count).toBe(pts.length * 2); // 2 edge vertices per point
  });

  it("ribbon is 2.3 m wide when width_m is specified", () => {
    const scene = makeScene();
    const ribbon = new TrajectoryRibbon(scene);
    // Straight path along ego-z (forward), so left edge x = +half_width.
    ribbon.setMsg(
      [
        [0, 0],
        [10, 0],
      ],
      2.3,
      "ego",
    );
    ribbon.rebuild(0, 0, 0); // ego at origin, yaw=0
    const mesh = ribbonMesh(scene)!;
    const pos = mesh.geometry.attributes.position as THREE.BufferAttribute;
    // Left vertex of first point: x should be ≈ +1.15 (half of 2.3)
    const lx = pos.getX(0);
    const rx = pos.getX(1);
    expect(Math.abs(lx - rx)).toBeCloseTo(2.3, 2);
  });

  it("falls back to 1.9 m width when width_m is absent", () => {
    const scene = makeScene();
    const ribbon = new TrajectoryRibbon(scene);
    ribbon.setMsg(
      [
        [0, 0],
        [10, 0],
      ],
      undefined,
      "ego",
    );
    ribbon.rebuild(0, 0, 0);
    const mesh = ribbonMesh(scene)!;
    const pos = mesh.geometry.attributes.position as THREE.BufferAttribute;
    const lx = pos.getX(0);
    const rx = pos.getX(1);
    expect(Math.abs(lx - rx)).toBeCloseTo(1.9, 2);
  });
});

// ---------------------------------------------------------------------------
// Ego-frame tracking
// ---------------------------------------------------------------------------

describe("TrajectoryRibbon — ego-frame tracking", () => {
  it("shifts ribbon when ego pose changes (tracks moving ego at 60 Hz)", () => {
    const scene = makeScene();
    const ribbon = new TrajectoryRibbon(scene);
    ribbon.setMsg(
      [
        [5, 0],
        [10, 0],
      ],
      2.0,
      "ego",
    );
    ribbon.rebuild(0, 0, 0); // ego at origin
    const mesh = ribbonMesh(scene)!;
    const pos = mesh.geometry.attributes.position as THREE.BufferAttribute;
    const z0 = pos.getZ(0);
    ribbon.rebuild(0, 3, 0); // ego moved 3 m forward
    expect(pos.getZ(0)).toBeCloseTo(z0 + 3, 3);
  });
});

// ---------------------------------------------------------------------------
// Alert coloring
// ---------------------------------------------------------------------------

describe("TrajectoryRibbon — stackLost", () => {
  it("stackLost fades the ribbon from 0.4 to 0.08 over 500 ms and stops following ego", () => {
    const scene = makeScene();
    const ribbon = new TrajectoryRibbon(scene);
    ribbon.setMsg(
      [
        [0, 0],
        [10, 0],
      ],
      2.0,
      "ego",
    );
    ribbon.rebuild(0, 0, 0);
    expect(ribbon.followsEgo).toBe(true);
    ribbon.stackLost();
    expect(ribbon.followsEgo).toBe(false);
    const mat = ribbonMesh(scene)!.material as THREE.MeshBasicMaterial;
    expect(mat.transparent).toBe(true);
    expect(mat.opacity).toBe(0.4); // no jump on the stackLost frame
    ribbon.tick(0.25);
    expect(mat.opacity).toBeCloseTo(0.24, 2);
    ribbon.tick(1.0);
    expect(mat.opacity).toBeCloseTo(0.08, 2);
    ribbon.setMsg([], undefined, "ego"); // the stack is back
    expect(mat.opacity).toBe(0.4);
  });

  it("a map-frame ribbon does not follow ego", () => {
    const ribbon = new TrajectoryRibbon(makeScene());
    ribbon.setMsg([], undefined, "map");
    expect(ribbon.followsEgo).toBe(false);
  });
});

describe("TrajectoryRibbon — alert", () => {
  it("changes material to red when setAlert(true) is called", () => {
    const scene = makeScene();
    const ribbon = new TrajectoryRibbon(scene);
    ribbon.setMsg(
      [
        [0, 0],
        [10, 0],
      ],
      2.0,
      "ego",
    );
    ribbon.rebuild(0, 0, 0);
    ribbon.setAlert(true);
    const mat = ribbonMesh(scene)!.material as THREE.MeshBasicMaterial;
    expect(mat.color.getHex()).toBe(0xb91c1c);
  });

  it("restores green when setAlert(false) is called", () => {
    const scene = makeScene();
    const ribbon = new TrajectoryRibbon(scene);
    ribbon.setMsg(
      [
        [0, 0],
        [10, 0],
      ],
      2.0,
      "ego",
    );
    ribbon.rebuild(0, 0, 0);
    ribbon.setAlert(true);
    ribbon.setAlert(false);
    const mat = ribbonMesh(scene)!.material as THREE.MeshBasicMaterial;
    expect(mat.color.getHex()).toBe(0x22c55e);
  });
});

describe("TrajectoryRibbon — a message without points", () => {
  const straight: [number, number][] = [
    [0, 0],
    [10, 0],
  ];

  it("keeps the last ribbon for 0.5 s, then lets go of it", () => {
    const scene = makeScene();
    const ribbon = new TrajectoryRibbon(scene);
    ribbon.setMsg(straight, 2.0, "ego");
    ribbon.rebuild(0, 0, 0);
    ribbon.setMsg([], 2.0, "ego");
    ribbon.rebuild(0, 0, 0);
    ribbon.tick(0.4);
    expect(ribbonMesh(scene)!.visible).toBe(true);
    ribbon.tick(0.2);
    expect(ribbonMesh(scene)!.visible).toBe(false);
  });

  it("keeps the ribbon when points come back within the hold", () => {
    const scene = makeScene();
    const ribbon = new TrajectoryRibbon(scene);
    ribbon.setMsg(straight, 2.0, "ego");
    ribbon.rebuild(0, 0, 0);
    for (let i = 0; i < 5; i++) {
      ribbon.setMsg([], 2.0, "ego"); // every other frame has no fit
      ribbon.tick(0.1);
      ribbon.setMsg(straight, 2.0, "ego");
      ribbon.rebuild(0, 0, 0);
      ribbon.tick(0.1);
    }
    ribbon.tick(0.45);
    expect(ribbonMesh(scene)!.visible).toBe(true);
  });
});

describe("TrajectoryRibbon — lane departure edge", () => {
  const meshes = (scene: THREE.Scene) =>
    scene.children.filter((c) => c instanceof THREE.Mesh) as THREE.Mesh[];
  const positions = (m: THREE.Mesh) =>
    (m.geometry.attributes.position as THREE.BufferAttribute).array as Float32Array;

  it("draws a red line 0.3 m wide on the named edge of the ribbon", () => {
    const scene = makeScene();
    const ribbon = new TrajectoryRibbon(scene);
    // Straight ahead and 2 m wide: the left edge is at ego y = +1 m, which is scene x = +1.
    ribbon.setMsg(
      [
        [0, 0],
        [10, 0],
        [20, 0],
      ],
      2.0,
      "ego",
    );
    for (const [side, x] of [
      ["left", 1],
      ["right", -1],
    ] as const) {
      ribbon.setEdgeAlert(side);
      ribbon.rebuild(0, 0, 0);
      const edge = meshes(scene)[1];
      expect(edge.visible).toBe(true);
      expect((edge.material as THREE.MeshBasicMaterial).color.getHex()).toBe(0xb91c1c);
      const e = positions(edge);
      for (let i = 0; i < 3; i++) {
        const xs = [e[i * 6], e[i * 6 + 3]].sort((a, b) => a - b);
        expect(xs[0]).toBeCloseTo(x - 0.15, 5);
        expect(xs[1]).toBeCloseTo(x + 0.15, 5);
        expect(e[i * 6 + 2]).toBeCloseTo(10 * i, 5); // scene z is ego x
      }
    }
  });

  it("hides the line without a lane departure", () => {
    const scene = makeScene();
    const ribbon = new TrajectoryRibbon(scene);
    ribbon.setMsg(
      [
        [0, 0],
        [10, 0],
      ],
      2.0,
      "ego",
    );
    ribbon.rebuild(0, 0, 0);
    expect(meshes(scene)[1].visible).toBe(false);
    ribbon.setEdgeAlert("left");
    ribbon.rebuild(0, 0, 0);
    ribbon.setEdgeAlert(null);
    expect(meshes(scene)[1].visible).toBe(false);
  });
});

describe("TrajectoryRibbon — a path in the ego frame starts at the ego", () => {
  const positions = (scene: THREE.Scene) =>
    (ribbonMesh(scene)!.geometry.attributes.position as THREE.BufferAttribute)
      .array as Float32Array;
  // Ribbon center at point i as [ego x, ego y]: scene z is ego x, scene x is ego y.
  const center = (scene: THREE.Scene, i: number) => {
    const a = positions(scene);
    return [(a[i * 6 + 2] + a[i * 6 + 5]) / 2, (a[i * 6] + a[i * 6 + 3]) / 2];
  };
  const build = (pts: [number, number][], frame: "ego" | "map" = "ego") => {
    const scene = makeScene();
    const ribbon = new TrajectoryRibbon(scene);
    ribbon.setMsg(pts, 2.0, frame);
    ribbon.rebuild(0, 0, 0);
    return scene;
  };
  // A path from the nearest waypoint at 9 m, 1.2 m to the left of the car, to 40 m.
  const ahead = Array.from({ length: 32 }, (_, i) => [i + 9, 1.2] as [number, number]);

  it("draws the way from the car to a path that starts ahead and beside it", () => {
    const scene = build(ahead);
    expect(positions(scene).length).toBe((9 + 32) * 6); // one point per meter from the car
    expect(center(scene, 0)[0]).toBeCloseTo(0, 5);
    expect(center(scene, 0)[1]).toBeCloseTo(0, 5); // starts on the car
    let last = 0;
    for (let i = 1; i < 9; i++) {
      const y = center(scene, i)[1];
      expect(y).toBeGreaterThan(last); // moves over to the path
      expect(y).toBeLessThan(1.2);
      last = y;
    }
    for (const i of [9, 20, 40]) {
      expect(center(scene, i)[0]).toBeCloseTo(i, 5);
      expect(center(scene, i)[1]).toBeCloseTo(1.2, 5); // the path as sent
    }
  });

  it("meets the path with the heading of the path", () => {
    // A path that runs 0.1 m to the left per meter: the last step of the way in does the same.
    const scene = build(
      Array.from({ length: 20 }, (_, i) => [i + 10, 0.1 * i] as [number, number]),
    );
    expect(center(scene, 10)[1] - center(scene, 9)[1]).toBeCloseTo(0.1, 1);
  });

  it("leaves a path that starts at the car as it is", () => {
    const scene = build(
      Array.from({ length: 40 }, (_, i) => [i, 0.001 * i * i] as [number, number]),
    );
    expect(positions(scene).length).toBe(40 * 6);
    for (const i of [0, 5, 30]) expect(center(scene, i)[1]).toBeCloseTo(0.001 * i * i, 5);
  });

  it("leaves a path that starts far ahead as it is", () => {
    const scene = build(Array.from({ length: 10 }, (_, i) => [i + 30, 1.2] as [number, number]));
    expect(positions(scene).length).toBe(10 * 6);
  });

  it("leaves a path in the map frame as it is", () => {
    const scene = build(ahead, "map");
    expect(positions(scene).length).toBe(32 * 6);
    expect(center(scene, 0)[1]).toBeCloseTo(1.2, 5);
  });
});
