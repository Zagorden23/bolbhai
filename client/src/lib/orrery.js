import {
  AdditiveBlending,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  CylinderGeometry,
  DirectionalLight,
  EdgesGeometry,
  ExtrudeGeometry,
  Group,
  IcosahedronGeometry,
  InstancedMesh,
  LineBasicMaterial,
  LineSegments,
  MathUtils,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Object3D,
  Path,
  PlaneGeometry,
  PMREMGenerator,
  PointLight,
  Points,
  PointsMaterial,
  Shape,
  SphereGeometry,
  Sprite,
  SpriteMaterial,
  SRGBColorSpace,
  TorusGeometry,
} from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { openStage } from './stage3d.js';

const TURN = Math.PI * 2;
const MOODS = {
  idle: { speed: 0.35, glow: 1, color: new Color('#ffb347') },
  listening: { speed: 0.8, glow: 1.35, color: new Color('#5ce1ff') },
  working: { speed: 2.4, glow: 1.6, color: new Color('#ff8a3d') },
};

function glowTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, 'rgba(255,255,255,0.9)');
  g.addColorStop(0.25, 'rgba(255,255,255,0.32)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  return new CanvasTexture(canvas);
}

/** `count` small boxes spread around a ring of radius `r`, like the marks on a brass instrument. */
function marks(count, r, size, material) {
  const mesh = new InstancedMesh(new BoxGeometry(...size), material, count);
  const spot = new Object3D();
  for (let i = 0; i < count; i += 1) {
    const a = (i / count) * TURN;
    spot.position.set(Math.cos(a) * r, Math.sin(a) * r, 0);
    spot.rotation.z = a;
    spot.updateMatrix();
    mesh.setMatrixAt(i, spot.matrix);
  }
  return mesh;
}

function ring(r, tube, material, flat = 1) {
  const mesh = new Mesh(new TorusGeometry(r, tube, 14, 140), material);
  mesh.scale.z = flat;
  return mesh;
}

const wireCage = (r) =>
  new Mesh(new IcosahedronGeometry(r, 1), new MeshBasicMaterial({ color: '#ffd98a', wireframe: true, transparent: true, opacity: 0.22 }));

const bead = (r, color) =>
  new Mesh(new SphereGeometry(r, 24, 16), new MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.5, roughness: 0.4 }));

/* Each shape fills `rig` and returns spin(turn), which poses it for that moment. */

/** Chat, Karjak and the front page: an armillary sphere. */
function sphere({ rig, gold, bronze, silver, lit }) {
  const meridian = new Group();
  meridian.add(ring(1.72, 0.04, gold, 2.4), marks(72, 1.66, [0.07, 0.012, 0.03], silver));
  const equator = new Group();
  equator.add(ring(1.46, 0.035, bronze, 3), marks(36, 1.46, [0.1, 0.022, 0.2], gold));
  equator.rotation.x = Math.PI / 2;
  const ecliptic = new Group();
  ecliptic.add(ring(1.24, 0.028, gold, 3.4), marks(12, 1.24, [0.12, 0.05, 0.22], silver));
  const inner = ring(0.98, 0.02, silver);

  const axis = new Mesh(new CylinderGeometry(0.018, 0.018, 4.1, 12), silver);
  const knob = new SphereGeometry(0.07, 24, 16);
  for (const y of [-2.05, 2.05]) {
    const end = new Mesh(knob, gold);
    end.position.y = y;
    axis.add(end);
  }
  const core = new Mesh(new IcosahedronGeometry(0.4, 1), lit);
  const cage = wireCage(0.6);
  const moons = ['#7cf5c4', '#7cc4ff', '#c9a3ff'].map((color, i) => {
    const arm = new Group();
    const moon = bead(0.075 - i * 0.01, color);
    moon.position.x = 0.82 + i * 0.31;
    arm.add(moon);
    arm.rotation.set(0.5 - i * 0.55, i * 2.1, 0.3 * i);
    return arm;
  });
  rig.add(meridian, equator, ecliptic, inner, axis, core, cage, ...moons);
  rig.rotation.z = MathUtils.degToRad(-23.4); // the tilt of the Earth's axis

  return (turn) => {
    meridian.rotation.y = turn * 0.5;
    ecliptic.rotation.set(1.16, turn * -0.7, 0);
    inner.rotation.set(turn * 0.9, turn * 0.6, 0);
    equator.rotation.z = turn * 0.4;
    core.rotation.set(turn * 0.6, turn * 0.9, 0);
    cage.rotation.set(turn * -0.4, turn * 0.5, 0);
    moons.forEach((arm, i) => {
      arm.rotation.y = i * 2.1 + turn * (1.5 - i * 0.35);
    });
  };
}

/** A gear with `teeth` teeth. Its size follows the teeth, so any two gears fit together. */
const GEAR_SIZE = 1 / 24;
function gear(teeth, material) {
  const r = teeth * GEAR_SIZE;
  const shape = new Shape();
  for (let i = 0; i < teeth; i += 1) {
    [[-0.3, -0.085], [-0.15, 0.07], [0.15, 0.07], [0.3, -0.085]].forEach(([step, out], k) => {
      const a = ((i + step) / teeth) * TURN;
      shape[i || k ? 'lineTo' : 'moveTo'](Math.cos(a) * (r + out), Math.sin(a) * (r + out));
    });
  }
  shape.closePath();
  for (let i = 0; i < 5; i += 1) {
    const a = (i / 5) * TURN;
    shape.holes.push(new Path().absarc(Math.cos(a) * r * 0.55, Math.sin(a) * r * 0.55, r * 0.2, 0, TURN, true));
  }
  return new Mesh(new ExtrudeGeometry(shape, { depth: 0.12, bevelThickness: 0.02, bevelSize: 0.012, bevelSegments: 2, curveSegments: 20 }), material);
}

/** Autopilot: a clock driven by three gears that really mesh. */
function clock({ rig, gold, bronze, silver, lit }) {
  const works = new Group();
  works.rotation.y = -0.42;
  const main = gear(24, gold);
  main.position.set(-0.4, 0.15, 0);
  const driven = [[12, silver, 0.72], [16, bronze, -0.88]].map(([teeth, material, angle]) => {
    const mesh = gear(teeth, material);
    const away = (24 + teeth) * GEAR_SIZE;
    mesh.position.set(main.position.x + Math.cos(angle) * away, main.position.y + Math.sin(angle) * away, 0);
    return { mesh, teeth, angle };
  });

  const face = new Group();
  face.position.set(main.position.x, main.position.y, 0.24);
  const hub = new Mesh(new IcosahedronGeometry(0.15, 1), lit);
  const hand = (length, width) => {
    const arm = new Group();
    const blade = new Mesh(new BoxGeometry(width, length, 0.03), silver);
    blade.position.y = length / 2;
    arm.add(blade);
    return arm;
  };
  const minute = hand(1.12, 0.035);
  const hour = hand(0.72, 0.055);
  face.add(ring(1.24, 0.03, gold, 2), marks(12, 1.24, [0.16, 0.035, 0.09], silver), hub, minute, hour);
  works.add(main, face, ...driven.map((d) => d.mesh));
  rig.add(works);

  return (turn) => {
    main.rotation.z = turn * 0.5;
    for (const { mesh, teeth, angle } of driven) {
      // A tooth of this gear always meets a gap of the main one.
      mesh.rotation.z = angle + Math.PI + ((angle - main.rotation.z) * 24 - Math.PI) / teeth;
    }
    minute.rotation.z = turn * -1.2;
    hour.rotation.z = turn * -0.1 + 1;
    hub.rotation.set(turn, turn * 0.7, 0);
  };
}

/** Library: glowing pages that circle a crystal. */
function shelf({ rig, gold, silver, lit }) {
  const glass = new MeshStandardMaterial({ color: '#1b2438', metalness: 0.7, roughness: 0.22 });
  const page = new BoxGeometry(0.62, 0.84, 0.045);
  const edges = new EdgesGeometry(page);
  const line = new BoxGeometry(1, 0.04, 0.012);
  const pages = ['#ffb347', '#7cf5c4', '#7cc4ff', '#c9a3ff', '#ffd166', '#6fe3f5', '#ff8fc7'].map((color, i, all) => {
    const arm = new Group();
    const sheet = new Group();
    sheet.position.z = 1.42;
    sheet.add(new Mesh(page, glass), new LineSegments(edges, new LineBasicMaterial({ color })));
    const ink = new MeshBasicMaterial({ color });
    [0.4, 0.3, 0.36, 0.2].forEach((width, row) => {
      const text = new Mesh(line, ink);
      text.scale.x = width;
      text.position.set((width - 0.44) / 2, 0.24 - row * 0.14, 0.026);
      sheet.add(text);
    });
    arm.add(sheet);
    return { arm, sheet, start: (i / all.length) * TURN };
  });
  const core = new Mesh(new IcosahedronGeometry(0.42, 0), lit);
  const cage = wireCage(0.66);
  const track = ring(1.42, 0.018, gold, 2);
  const dial = marks(48, 1.42, [0.06, 0.012, 0.05], silver);
  for (const part of [track, dial]) {
    part.rotation.x = Math.PI / 2;
    part.position.y = -0.72;
  }
  rig.add(core, cage, track, dial, ...pages.map((p) => p.arm));

  return (turn) => {
    pages.forEach(({ arm, sheet, start }) => {
      arm.rotation.y = start + turn * 0.55;
      sheet.position.y = Math.sin(turn * 1.6 + start * 2) * 0.13;
      sheet.rotation.x = Math.sin(turn * 1.2 + start) * 0.1;
    });
    core.rotation.set(turn * 0.5, turn * 0.9, 0);
    cage.rotation.set(turn * -0.4, turn * 0.5, 0);
    dial.rotation.z = turn * -0.3;
  };
}

/** Settings: a gyroscope that stays balanced. */
function gyro({ rig, gold, bronze, silver, lit }) {
  const outer = new Group();
  const middle = new Group();
  const inner = new Group();
  const wheel = new Group();
  const disc = gear(20, gold);
  disc.position.z = -0.06;
  const shaft = new Mesh(new CylinderGeometry(0.03, 0.03, 2.2, 14), silver);
  shaft.rotation.x = Math.PI / 2;
  wheel.add(disc, new Mesh(new IcosahedronGeometry(0.24, 1), lit), shaft);
  inner.add(ring(1.12, 0.035, silver, 2), wheel);
  middle.add(ring(1.42, 0.045, bronze, 2.2), inner);
  outer.add(ring(1.74, 0.05, gold, 2.2), marks(60, 1.67, [0.07, 0.012, 0.04], silver), middle);
  rig.add(outer);

  return (turn) => {
    outer.rotation.y = -0.3 + Math.sin(turn * 0.5) * 0.3;
    middle.rotation.x = turn * 0.7;
    inner.rotation.y = turn * 0.9;
    wheel.rotation.z = turn * 3;
  };
}

function screenPicture() {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 320;
  const ctx = canvas.getContext('2d');
  const backdrop = ctx.createLinearGradient(0, 0, 512, 320);
  backdrop.addColorStop(0, '#12203a');
  backdrop.addColorStop(1, '#2a1636');
  ctx.fillStyle = backdrop;
  ctx.fillRect(0, 0, 512, 320);
  ctx.fillStyle = 'rgba(8,11,17,0.88)';
  ctx.fillRect(56, 44, 330, 214);
  ['#ff6b7a', '#ffd166', '#7cf5c4'].forEach((dot, i) => {
    ctx.fillStyle = dot;
    ctx.beginPath();
    ctx.arc(80 + i * 20, 66, 6, 0, TURN);
    ctx.fill();
  });
  [['#ffb347', 150], ['#8b97ad', 250], ['#8b97ad', 210], ['#6fe3f5', 180], ['#8b97ad', 120]].forEach(([color, width], i) => {
    ctx.fillStyle = color;
    ctx.fillRect(80, 96 + i * 30, width, 10);
  });
  ctx.fillStyle = '#ffb347'; // the pointer BolBhai moves
  ctx.beginPath();
  [[330, 176], [330, 250], [349, 233], [361, 260], [375, 254], [363, 228], [388, 226]].forEach(([x, y]) => ctx.lineTo(x, y));
  ctx.fill();
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

/** Karjak's My Computer: a laptop with a beacon circling it. */
function computer({ rig, gold, silver, lit, lamp, glow }) {
  const shell = new MeshStandardMaterial({ color: '#59647a', metalness: 0.9, roughness: 0.32 });
  const laptop = new Group();
  const keys = new InstancedMesh(new BoxGeometry(0.135, 0.03, 0.12), new MeshStandardMaterial({ color: '#141a26', roughness: 0.6 }), 60);
  const spot = new Object3D();
  for (let i = 0; i < 60; i += 1) {
    spot.position.set(-0.91 + (i % 12) * 0.165, 0.055, -0.5 + Math.floor(i / 12) * 0.155);
    spot.updateMatrix();
    keys.setMatrixAt(i, spot.matrix);
  }
  const lid = new Group();
  lid.position.set(0, 0.04, -0.72);
  lid.rotation.x = -0.24;
  const back = new Mesh(new BoxGeometry(2.3, 1.48, 0.06), shell);
  back.position.y = 0.76;
  const display = new Mesh(new PlaneGeometry(2.16, 1.34), new MeshBasicMaterial({ map: screenPicture(), toneMapped: false }));
  display.position.set(0, 0.76, 0.032);
  lid.add(back, display);
  laptop.add(new Mesh(new BoxGeometry(2.3, 0.09, 1.45), shell), keys, lid);

  const halo = new Group();
  const beacon = new Mesh(new IcosahedronGeometry(0.1, 1), lit);
  halo.add(ring(1.86, 0.018, gold, 2), marks(48, 1.86, [0.07, 0.012, 0.05], silver), beacon);
  halo.rotation.x = 1.36;
  rig.add(laptop, halo);
  lamp.position.set(0, 0.5, -1.8); // the light comes from behind the screen
  glow.position.copy(lamp.position);

  return (turn) => {
    laptop.rotation.y = -0.35 + Math.sin(turn * 0.9) * 0.3;
    laptop.position.y = -0.62 + Math.sin(turn * 1.7) * 0.05;
    halo.rotation.z = turn * 0.2;
    beacon.position.set(Math.cos(turn * 1.6) * 1.86, Math.sin(turn * 1.6) * 1.86, 0);
  };
}

/** Insights: the 24 hours of a day as a ring of bars that rise and fall. */
function day({ rig, gold, silver, lit }) {
  const dial = new Group();
  dial.rotation.x = 0.5;
  const post = new BoxGeometry(0.16, 1, 0.16).translate(0, 0.5, 0); // grows from its foot
  const bars = Array.from({ length: 24 }, (_, i) => {
    const bar = new Mesh(post, i % 6 ? gold : lit);
    const a = (i / 24) * TURN;
    bar.position.set(Math.cos(a) * 1.42, -0.5, Math.sin(a) * 1.42);
    bar.rotation.y = -a;
    return bar;
  });
  const floor = new Group();
  floor.add(ring(1.72, 0.03, gold, 2), marks(24, 1.6, [0.1, 0.02, 0.05], silver));
  floor.rotation.x = Math.PI / 2;
  floor.position.y = -0.5;
  const core = new Mesh(new IcosahedronGeometry(0.34, 1), lit);
  dial.add(floor, core, wireCage(0.56), ...bars);
  rig.add(dial);

  return (turn) => {
    dial.rotation.y = turn * 0.35;
    core.rotation.set(turn * 0.6, turn * 0.8, 0);
    bars.forEach((bar, i) => {
      bar.scale.y = 0.5 + Math.sin(turn * 1.3 + i * 0.52) * 0.24 + Math.sin(turn * 0.7 + i * 1.31) * 0.16;
    });
  };
}

const SHAPES = { sphere, clock, shelf, gyro, computer, day };

/** Draws one of BolBhai's emblems inside `host`. */
export function mountOrrery(host, shape = 'sphere') {
  const { renderer, scene, camera, lean, start, settle, dispose } = openStage(host);
  camera.position.set(0, 0.5, 7.4);
  camera.lookAt(0, 0, 0);

  // Soft studio reflections, so the metal looks like metal.
  const pmrem = new PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  const environment = pmrem.fromScene(room, 0.04);
  scene.environment = environment.texture;
  scene.environmentIntensity = 0.55;
  room.dispose();
  pmrem.dispose();

  const key = new DirectionalLight('#ffe2b0', 2.2);
  key.position.set(3, 4, 5);
  const rim = new PointLight('#a98bff', 26);
  rim.position.set(-3.2, -1.6, -2.4);
  const lamp = new PointLight('#ffb347', 9);
  scene.add(key, rim, lamp);

  const lit = new MeshStandardMaterial({ color: '#2a1604', emissive: '#ffb347', emissiveIntensity: 1.6, roughness: 0.35, flatShading: true });
  const glow = new Sprite(new SpriteMaterial({ map: glowTexture(), color: '#ffb347', blending: AdditiveBlending, transparent: true, depthWrite: false }));
  const rig = new Group();
  const spin = SHAPES[shape]({
    rig,
    lit,
    lamp,
    glow,
    gold: new MeshStandardMaterial({ color: '#e0a545', metalness: 1, roughness: 0.24 }),
    bronze: new MeshStandardMaterial({ color: '#a8692c', metalness: 1, roughness: 0.36 }),
    silver: new MeshStandardMaterial({ color: '#cdd6e6', metalness: 1, roughness: 0.2 }),
  });

  const dust = new Float32Array(220 * 3);
  for (let i = 0; i < dust.length; i += 3) {
    const r = 2 + Math.random() * 1.3;
    const a = Math.random() * TURN;
    const z = Math.random() * 2 - 1;
    const flat = Math.sqrt(1 - z * z);
    dust.set([Math.cos(a) * flat * r, z * r, Math.sin(a) * flat * r], i);
  }
  const stars = new Points(
    new BufferGeometry().setAttribute('position', new BufferAttribute(dust, 3)),
    new PointsMaterial({ color: '#ffe0a8', size: 0.028, transparent: true, opacity: 0.6, blending: AdditiveBlending, depthWrite: false }),
  );
  scene.add(rig, glow, stars);

  let mood = MOODS.idle;
  const now = { speed: mood.speed, glow: mood.glow, color: mood.color.clone() };
  let turn = 0;

  start((dt) => {
    now.speed = MathUtils.damp(now.speed, mood.speed, 2.5, dt);
    now.glow = MathUtils.damp(now.glow, mood.glow, 3, dt);
    now.color.lerp(mood.color, 1 - Math.exp(-3 * dt));
    turn += dt * now.speed;

    spin(turn);
    stars.rotation.y = turn * 0.08;
    rig.rotation.x = MathUtils.damp(rig.rotation.x, 0.22 + lean.y * 0.3, 4, dt);
    rig.rotation.y = MathUtils.damp(rig.rotation.y, lean.x * 0.45, 4, dt);

    const pulse = now.glow * (1 + Math.sin(turn * 3.4) * 0.07);
    lit.emissive.copy(now.color);
    lit.emissiveIntensity = 1.5 * pulse;
    glow.material.color.copy(now.color);
    glow.scale.setScalar(2.5 * pulse);
    lamp.color.copy(now.color);
    lamp.intensity = 9 * pulse;
    renderer.render(scene, camera);
  });

  return {
    set(name) {
      mood = MOODS[name] || MOODS.idle;
      settle();
    },
    dispose() {
      environment.dispose();
      dispose();
    },
  };
}
