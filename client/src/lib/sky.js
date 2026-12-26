import {
  AdditiveBlending,
  AmbientLight,
  BufferGeometry,
  CanvasTexture,
  Color,
  DirectionalLight,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  Line,
  LineBasicMaterial,
  LineSegments,
  MathUtils,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  PMREMGenerator,
  Points,
  RingGeometry,
  ShaderMaterial,
  SphereGeometry,
  SRGBColorSpace,
  TorusGeometry,
  Vector3,
} from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { openStage } from './stage3d.js';

const TURN = Math.PI * 2;
const VIEW = TURN / 5;
// Which way the camera looks on each page. Five signed-in pages share the full circle; Insights looks the way Autopilot does.
const PLACES = { '/app': 0, '/karjak': VIEW, '/autopilot': VIEW * 2, '/library': VIEW * 3, '/insights': VIEW * 2, '/settings': VIEW * 4, '/login': VIEW * -0.5, '/signup': VIEW * -0.5 };
const FRONT_PAGE = VIEW / 2;

/** The point `far` away when you look `yaw` to the left and `pitch` up. */
const at = (yaw, pitch, far) => new Vector3(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)).multiplyScalar(far);

function picture(width, height, paint) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  paint(canvas.getContext('2d'));
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

/* Glossy molten planet: thick cocoa bands under a clearcoat shine. */
function planet({ yaw, pitch, far, r, colors, rings }) {
  const group = new Group();
  group.position.copy(at(yaw, pitch, far));
  const bands = picture(16, 256, (ctx) => {
    for (let y = 0; y < 256; y += 1) {
      const wave = Math.sin(y * 0.11) + Math.sin(y * 0.047 + 2) + Math.sin(y * 0.31) * 0.4 + Math.sin(y * 0.023 + 1.2) * 0.9;
      ctx.fillStyle = colors[Math.floor(MathUtils.mapLinear(wave, -3.2, 3.21, 0, colors.length))];
      ctx.fillRect(0, y, 16, 1);
      // Thin cream drizzle highlights along the bands.
      if (Math.sin(y * 0.19 + 1.7) > 0.68) {
        ctx.fillStyle = 'rgba(245, 237, 232, 0.22)';
        ctx.fillRect(0, y, 16, 1);
      }
    }
  });
  const ball = new Mesh(
    new SphereGeometry(r, 48, 32),
    new MeshPhysicalMaterial({
      map: bands,
      roughness: 0.24,
      metalness: 0.02,
      clearcoat: 1,
      clearcoatRoughness: 0.16,
      sheen: 0.5,
      sheenRoughness: 0.5,
      sheenColor: new Color('#e4cdbd'),
      envMapIntensity: 0.75,
    }),
  );
  group.add(ball);
  if (rings) {
    const dust = picture(256, 256, (ctx) => {
      ctx.lineWidth = 1.6;
      for (let p = 78; p < 127; p += 1.5) {
        ctx.strokeStyle = colors[Math.floor(p) % colors.length];
        ctx.globalAlpha = p > 104 && p < 109 ? 0.05 : 0.3 + Math.sin(p * 0.9) * 0.22;
        ctx.beginPath();
        ctx.arc(128, 128, p, 0, TURN);
        ctx.stroke();
      }
    });
    const disc = new Mesh(
      new RingGeometry(r * 1.4, r * 2.35, 96),
      new MeshBasicMaterial({ map: dust, transparent: true, side: DoubleSide, depthWrite: false, opacity: 0.9 }),
    );
    disc.rotation.x = Math.PI / 2;
    group.add(disc);
  }
  group.rotation.set(0.32, 0, -0.38);
  return group;
}

/* A piped dollop of whipped cream, made from a little mound of cream spheres. */
function dollop(cream, shadow, scale = 1) {
  const group = new Group();
  const puffs = [
    [0, 0, 0, 1.15],
    [0.52, 0.12, 0.16, 0.82],
    [-0.48, 0.1, -0.2, 0.86],
    [0.1, 0.26, 0.56, 0.72],
    [-0.12, 0.24, -0.56, 0.7],
    [0.08, 0.58, 0.04, 0.62],
    [-0.04, 0.88, 0.02, 0.42],
    [0.06, 1.12, 0, 0.24],
    [0.02, 1.28, 0, 0.1],
  ];
  const sphere = new SphereGeometry(1, 22, 16);
  for (const [x, y, z, s] of puffs) {
    const puff = new Mesh(sphere, y < 0.2 ? cream : shadow);
    puff.position.set(x * scale, y * scale, z * scale);
    puff.scale.setScalar(s * scale);
    group.add(puff);
  }
  return group;
}

/** Sugar dust that twinkles. `list` holds { place, size, color }. */
function starField(list, clock) {
  const geometry = new BufferGeometry();
  const tint = new Color();
  geometry.setAttribute('position', new Float32BufferAttribute(list.flatMap((s) => s.place.toArray()), 3));
  geometry.setAttribute('tint', new Float32BufferAttribute(list.flatMap((s) => tint.set(s.color).toArray()), 3));
  geometry.setAttribute('size', new Float32BufferAttribute(list.map((s) => s.size), 1));
  geometry.setAttribute('phase', new Float32BufferAttribute(list.map(() => Math.random() * TURN), 1));
  return new Points(
    geometry,
    new ShaderMaterial({
      uniforms: { clock },
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
      vertexShader: `
        attribute vec3 tint; attribute float size; attribute float phase;
        uniform float clock; varying vec4 shade;
        void main() {
          vec4 seen = modelViewMatrix * vec4(position, 1.0);
          shade = vec4(tint, 0.55 + 0.45 * sin(clock * (0.6 + fract(phase) * 1.4) + phase));
          gl_PointSize = max(1.5, size * 700.0 / -seen.z);
          gl_Position = projectionMatrix * seen;
        }`,
      fragmentShader: `
        varying vec4 shade;
        void main() {
          gl_FragColor = vec4(shade.rgb, shade.a * smoothstep(0.5, 0.06, length(gl_PointCoord - 0.5)));
          #include <colorspace_fragment>
        }`,
    }),
  );
}

// Star patterns as [left, up] steps in radians, joined in the order written.
const PATTERNS = [
  [[0.26, 0.05], [0.17, 0.08], [0.1, 0.04], [0.02, 0.01], [0, -0.08], [-0.12, -0.09], [-0.14, 0.02], [0.02, 0.01]], // the Plough
  [[0.18, 0.06], [0.09, -0.04], [0, 0.04], [-0.09, -0.05], [-0.18, 0.05]], // Cassiopeia
  [[0.1, 0.15], [0.03, 0.01], [0.09, -0.15], [-0.1, -0.14], [-0.03, -0.01], [-0.09, 0.14], [0.1, 0.15]], // Orion
];

/** Fills `host` with a slowly turning chocolate-and-cream dream, seen from inside a warm candy cosmos. */
export function mountSky(host) {
  const { renderer, scene, camera, lean, start, settle, dispose } = openStage(host, { fov: 50, maxRatio: 1.25, fps: 30 });
  camera.rotation.order = 'YXZ';

  // Warm studio reflections make the chocolate look glossy and wet.
  const pmrem = new PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  const envTarget = pmrem.fromScene(room, 0.04);
  room.dispose();
  scene.environment = envTarget.texture;
  scene.environmentIntensity = 0.55;
  pmrem.dispose();

  const key = new DirectionalLight('#e8d5c8', 2.5);
  key.position.set(-6, 9, 5);
  const rim = new DirectionalLight('#c3977c', 1.3);
  rim.position.set(5, 3, -6);
  scene.add(key, rim, new AmbientLight('#664c3c', 0.55));

  const planets = [
    // /app: dark chocolate truffle with cream marbling
    { yaw: -0.36, pitch: 0.25, far: 27, r: 1.6, colors: ['#2c1a12', '#563223', '#74503a', '#b88666', '#f3e9e2'], rings: true },
    // /karjak: milk chocolate & caramel swirl
    { yaw: VIEW - 0.62, pitch: 0.27, far: 30, r: 1.5, colors: ['#45281c', '#724c34', '#a5704e', '#e4cdbd'] },
    // /autopilot: strawberry cream truffle
    { yaw: VIEW * 2 - 0.68, pitch: -0.1, far: 28, r: 2.5, colors: ['#3a1618', '#7c3234', '#d17870', '#e7d1c4', '#f7efea'] },
    // /library: pistachio cream & white chocolate
    { yaw: VIEW * 3 - 0.68, pitch: -0.16, far: 27, r: 1.6, colors: ['#33422a', '#6f8a52', '#b7cf8c', '#e9d8cd', '#f8f2ed'], rings: true },
    // /settings: golden caramel toffee
    { yaw: VIEW * 4 - 0.68, pitch: 0.06, far: 28, r: 2.4, colors: ['#533122', '#7e543a', '#b78362', '#e4cdbd'] },
    // front page: whipped cream moon
    { yaw: FRONT_PAGE - 0.6, pitch: -0.24, far: 24, r: 0.85, colors: ['#a98872', '#ccac97', '#edddd3', '#faf6f3'] },
  ].map(planet);
  scene.add(...planets);

  // Floating chocolate truffles and whipped cream dollops around the whole tour.
  // They land anywhere, also behind words, so they stay faint enough to read over.
  renderer.setTransparentSort((a, b) => a.z - b.z); // nearest first, or a faint shape shows its own insides
  const truffleMat = new MeshPhysicalMaterial({
    transparent: true,
    opacity: 0.28,
    color: '#573323',
    roughness: 0.2,
    clearcoat: 1,
    clearcoatRoughness: 0.12,
    envMapIntensity: 0.85,
  });
  const caramelMat = new MeshPhysicalMaterial({
    transparent: true,
    opacity: 0.2,
    color: '#ad734f',
    roughness: 0.22,
    clearcoat: 1,
    clearcoatRoughness: 0.15,
    envMapIntensity: 0.9,
  });
  const creamMat = new MeshPhysicalMaterial({
    transparent: true,
    opacity: 0.11,
    color: '#f8f1ed',
    roughness: 0.38,
    clearcoat: 0.55,
    clearcoatRoughness: 0.3,
    sheen: 0.4,
    sheenColor: new Color('#e4cdbd'),
    envMapIntensity: 0.55,
  });
  const creamShadeMat = new MeshPhysicalMaterial({
    transparent: true,
    opacity: 0.11,
    color: '#e6d2c5',
    roughness: 0.45,
    clearcoat: 0.4,
    clearcoatRoughness: 0.35,
    envMapIntensity: 0.45,
  });

  const floats = [];
  for (let i = 0; i < 16; i += 1) {
    const yaw = (i / 16) * TURN + (i % 3) * 0.11;
    const pitch = MathUtils.randFloatSpread(0.9) - 0.1 + (i % 4 === 0 ? 0.35 : 0);
    const far = MathUtils.randFloat(16, 25);
    const item = new Group();
    item.position.copy(at(yaw, pitch, far));
    if (i % 5 === 4) {
      const swirl = new Mesh(new TorusGeometry(0.72, 0.24, 18, 46), caramelMat);
      swirl.rotation.set(0.9 + (i % 3) * 0.17, i * 0.4, 0.35);
      item.add(swirl);
      const ring = new Mesh(new TorusGeometry(1.02, 0.085, 12, 48), creamMat);
      ring.rotation.set(1.3, i * 0.2, -0.4);
      item.add(ring);
    } else if (i % 5 === 1) {
      const puff = dollop(creamMat, creamShadeMat, MathUtils.randFloat(0.7, 1.05));
      puff.rotation.set(0.15 * (i % 3), i * 0.7, -0.2 + (i % 2) * 0.4);
      item.add(puff);
    } else if (i % 5 === 3) {
      const truffle = new Mesh(new SphereGeometry(0.86, 26, 18), truffleMat);
      truffle.scale.set(1.08, 0.9, 1.02);
      item.add(truffle);
      const drizzle = new Mesh(new TorusGeometry(0.7, 0.1, 10, 34), creamMat);
      drizzle.rotation.set(1.15, i * 0.5, 0.3);
      item.add(drizzle);
    } else {
      const sphere = new Mesh(new SphereGeometry(MathUtils.randFloat(0.6, 1.15), 24, 16), i % 2 ? caramelMat : truffleMat);
      item.add(sphere);
      if (i % 4 === 0) {
        const dollopTop = dollop(creamMat, creamShadeMat, 0.42);
        dollopTop.position.y = sphere.geometry.parameters.radius * 0.78;
        item.add(dollopTop);
      }
    }
    item.rotation.set(MathUtils.randFloatSpread(0.6), MathUtils.randFloat(0, TURN), MathUtils.randFloatSpread(0.6));
    item.userData.baseY = item.position.y;
    item.userData.phase = Math.random() * TURN;
    item.userData.spin = MathUtils.randFloat(0.02, 0.08) * (i % 2 ? 1 : -1);
    floats.push(item);
  }
  scene.add(...floats);

  const clock = { value: 0 };
  const colors = ['#faf6f3', '#f3e9e2', '#e4cdbd', '#d1b09a', '#bf9274', '#decbbe'];
  const anywhere = (near, far) => at(Math.random() * TURN, Math.asin(Math.random() * 2 - 1), MathUtils.randFloat(near, far));
  const stars = Array.from({ length: window.innerWidth < 760 ? 700 : 1700 }, () => ({
    place: anywhere(34, 60),
    size: 0.07 + Math.random() ** 6 * 0.3,
    color: colors[Math.floor(Math.random() * colors.length)],
  }));
  const joined = [];
  for (let page = 0; page < 5; page += 1) {
    const pattern = PATTERNS[page % PATTERNS.length].map(([left, up]) => at(page * VIEW + 0.3 + left, 0.3 + up, 34));
    pattern.forEach((place, i) => {
      stars.push({ place, size: 0.28, color: '#e4cdbd' });
      if (i) joined.push(pattern[i - 1], place);
    });
  }
  const threads = new LineSegments(new BufferGeometry().setFromPoints(joined), new LineBasicMaterial({ color: '#bf9274', transparent: true, opacity: 0.14 }));
  // Caramel dust close to the camera: it moves the most with the pointer, which gives the depth.
  const motes = starField(Array.from({ length: 150 }, () => ({ place: anywhere(4, 14), size: 0.03, color: '#d1b09a' })), clock);
  scene.add(starField(stars, clock), threads, motes);

  const brass = new MeshBasicMaterial({ color: '#bb8b6c', transparent: true, opacity: 0.2 });
  const hoops = [[31, 0.35, 0.2], [32, 1.15, -0.5], [33, 1.9, 0.75]].map(([r, x, z]) => {
    const hoop = new Mesh(new TorusGeometry(r, 0.022, 6, 220), brass);
    hoop.rotation.set(x, 0, z);
    return hoop;
  });
  scene.add(...hoops);

  const comet = new Line(
    new BufferGeometry().setFromPoints([new Vector3(), new Vector3(-4.5, 1.5, 0)]),
    new LineBasicMaterial({ vertexColors: true, transparent: true, blending: AdditiveBlending }),
  );
  comet.geometry.setAttribute('color', new Float32BufferAttribute([1, 0.92, 0.8, 0.85, 0.45, 0.15], 3));
  comet.visible = false;
  scene.add(comet);
  let nextComet = 4;

  let yaw = FRONT_PAGE;
  let goal = FRONT_PAGE;
  let first = true;
  let scrolled = 0;
  let drop = 0;
  const onScroll = ({ target }) => {
    const box = target === document ? document.documentElement : target;
    if (box.clientHeight > window.innerHeight / 2) scrolled = Math.min(box.scrollTop / 3000, 1);
  };
  document.addEventListener('scroll', onScroll, { capture: true, passive: true });

  start((dt) => {
    clock.value += dt;
    const t = clock.value;
    yaw = MathUtils.damp(yaw, goal, 1.9, dt);
    drop = MathUtils.damp(drop, scrolled, 3, dt);
    camera.rotation.y = yaw + Math.sin(t * 0.05) * 0.04 - lean.x * 0.025;
    camera.rotation.x = MathUtils.damp(camera.rotation.x, -drop * 0.35 - lean.y * 0.02, 3, dt);
    camera.position.x = MathUtils.damp(camera.position.x, Math.cos(yaw) * lean.x * 0.7, 2, dt);
    camera.position.z = MathUtils.damp(camera.position.z, Math.sin(yaw) * lean.x * -0.7, 2, dt);
    camera.position.y = MathUtils.damp(camera.position.y, lean.y * -0.5, 2, dt);

    planets.forEach((p, i) => {
      p.children[0].rotation.y = t * 0.06;
      p.rotation.z = -0.38 + Math.sin(t * 0.12 + i) * 0.05;
    });
    floats.forEach((item) => {
      item.rotation.y += dt * item.userData.spin;
      item.position.y = item.userData.baseY + Math.sin(t * 0.35 + item.userData.phase) * 0.45;
      item.rotation.x += Math.sin(t * 0.2 + item.userData.phase) * dt * 0.04;
    });
    hoops.forEach((hoop, i) => {
      hoop.rotation.y = t * (0.012 + i * 0.006);
    });
    motes.rotation.y = t * 0.015;

    nextComet -= dt;
    if (nextComet < 0) {
      nextComet = MathUtils.randFloat(7, 16);
      comet.position.copy(at(yaw + MathUtils.randFloat(-0.2, 0.5), MathUtils.randFloat(0.2, 0.4), 30));
      comet.rotation.y = yaw;
      comet.userData.age = 0;
      comet.visible = dt < 1;
    } else if (comet.visible) {
      comet.userData.age += dt;
      comet.translateX(dt * 21).translateY(dt * -7);
      comet.material.opacity = Math.sin(Math.min(comet.userData.age / 0.9, 1) * Math.PI);
      if (comet.userData.age > 0.9) comet.visible = false;
    }
    renderer.render(scene, camera);
  });

  return {
    set(pathname) {
      const wanted = PLACES[`/${pathname.split('/')[1]}`] ?? FRONT_PAGE;
      goal = yaw + MathUtils.euclideanModulo(wanted - yaw + Math.PI, TURN) - Math.PI; // the short way round
      if (first) yaw = goal;
      first = false;
      planets[5].visible = wanted === FRONT_PAGE; // the cream moon would sit behind the chat cards
      scrolled = 0;
      settle();
    },
    dispose() {
      document.removeEventListener('scroll', onScroll, { capture: true });
      scene.environment = null;
      envTarget.dispose();
      dispose();
    },
  };
}
