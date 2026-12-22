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
  MeshStandardMaterial,
  Points,
  RingGeometry,
  ShaderMaterial,
  SphereGeometry,
  SRGBColorSpace,
  TorusGeometry,
  Vector3,
} from 'three';
import { openStage } from './stage3d.js';

const TURN = Math.PI * 2;
const VIEW = TURN / 5;
// Which way the camera looks on each page. The five signed-in pages share the full circle.
const PLACES = { '/app': 0, '/karjak': VIEW, '/autopilot': VIEW * 2, '/library': VIEW * 3, '/settings': VIEW * 4, '/login': VIEW * -0.5, '/signup': VIEW * -0.5 };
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

function planet({ yaw, pitch, far, r, colors, rings }) {
  const group = new Group();
  group.position.copy(at(yaw, pitch, far));
  const bands = picture(8, 256, (ctx) => {
    for (let y = 0; y < 256; y += 1) {
      const wave = Math.sin(y * 0.11) + Math.sin(y * 0.047 + 2) + Math.sin(y * 0.31) * 0.4;
      ctx.fillStyle = colors[Math.floor(MathUtils.mapLinear(wave, -2.4, 2.41, 0, colors.length))];
      ctx.fillRect(0, y, 8, 1);
    }
  });
  const ball = new Mesh(new SphereGeometry(r, 48, 32), new MeshStandardMaterial({ map: bands, roughness: 0.85 }));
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
      new RingGeometry(r * 1.4, r * 2.3, 96),
      new MeshBasicMaterial({ map: dust, transparent: true, side: DoubleSide, depthWrite: false }),
    );
    disc.rotation.x = Math.PI / 2;
    group.add(disc);
  }
  group.rotation.set(0.32, 0, -0.38);
  return group;
}

/** Stars that twinkle. `list` holds { place, size, color }. */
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
          shade = vec4(tint, 0.62 + 0.38 * sin(clock * (0.6 + fract(phase) * 1.4) + phase));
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

/** Fills `host` with a slowly turning night sky, seen from inside a giant armillary sphere. */
export function mountSky(host) {
  const { renderer, scene, camera, lean, start, settle, dispose } = openStage(host, { fov: 50, maxRatio: 1.25, fps: 30 });
  camera.rotation.order = 'YXZ';

  const sun = new DirectionalLight('#ffe6c0', 2.4);
  sun.position.set(-6, 9, 4);
  scene.add(sun, new AmbientLight('#7f86c8', 0.35));

  const planets = [
    { yaw: -0.36, pitch: 0.25, far: 27, r: 1.5, colors: ['#8a5a2b', '#c98a43', '#e6b36a', '#f3d3a0'], rings: true },
    { yaw: VIEW - 0.62, pitch: 0.27, far: 30, r: 1.5, colors: ['#14506b', '#1f7f97', '#5cc4d4'] },
    { yaw: VIEW * 2 - 0.68, pitch: -0.1, far: 28, r: 2.6, colors: ['#3b2a6b', '#5d46a0', '#8d6fd1', '#c1a3f0'] },
    { yaw: VIEW * 3 - 0.68, pitch: -0.16, far: 27, r: 1.6, colors: ['#1d5f54', '#37947f', '#83d9bd'], rings: true },
    { yaw: VIEW * 4 - 0.68, pitch: 0.06, far: 28, r: 2.4, colors: ['#5f2418', '#99432a', '#cf7445'] },
    { yaw: FRONT_PAGE - 0.6, pitch: -0.24, far: 24, r: 0.8, colors: ['#6b7488', '#9aa5bb', '#cdd6e6'] },
  ].map(planet);
  scene.add(...planets);

  const clock = { value: 0 };
  const colors = ['#ffffff', '#ffffff', '#cfe0ff', '#ffe2b0', '#d9c8ff', '#b8f3ff'];
  const anywhere = (near, far) => at(Math.random() * TURN, Math.asin(Math.random() * 2 - 1), MathUtils.randFloat(near, far));
  const stars = Array.from({ length: window.innerWidth < 760 ? 900 : 2200 }, () => ({
    place: anywhere(34, 60),
    size: 0.08 + Math.random() ** 6 * 0.32,
    color: colors[Math.floor(Math.random() * colors.length)],
  }));
  const joined = [];
  for (let page = 0; page < 5; page += 1) {
    const pattern = PATTERNS[page % PATTERNS.length].map(([left, up]) => at(page * VIEW + 0.3 + left, 0.3 + up, 34));
    pattern.forEach((place, i) => {
      stars.push({ place, size: 0.3, color: '#ffd98a' });
      if (i) joined.push(pattern[i - 1], place);
    });
  }
  const threads = new LineSegments(new BufferGeometry().setFromPoints(joined), new LineBasicMaterial({ color: '#ffb347', transparent: true, opacity: 0.12 }));
  // Golden dust close to the camera: it moves the most with the pointer, which gives the depth.
  const motes = starField(Array.from({ length: 170 }, () => ({ place: anywhere(4, 14), size: 0.03, color: '#ffc46b' })), clock);
  scene.add(starField(stars, clock), threads, motes);

  const brass = new MeshBasicMaterial({ color: '#d99a3e', transparent: true, opacity: 0.2 });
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
  comet.geometry.setAttribute('color', new Float32BufferAttribute([1, 0.95, 0.8, 0, 0, 0], 3));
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
      planets[5].visible = wanted === FRONT_PAGE; // the moon would sit behind the chat cards
      scrolled = 0;
      settle();
    },
    dispose() {
      document.removeEventListener('scroll', onScroll, { capture: true });
      dispose();
    },
  };
}
