import {
  ACESFilmicToneMapping,
  AdditiveBlending,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  CylinderGeometry,
  DirectionalLight,
  Group,
  IcosahedronGeometry,
  InstancedMesh,
  MathUtils,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Object3D,
  PerspectiveCamera,
  PMREMGenerator,
  PointLight,
  Points,
  PointsMaterial,
  Scene,
  SphereGeometry,
  Sprite,
  SpriteMaterial,
  Timer,
  TorusGeometry,
  WebGLRenderer,
} from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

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
    const a = (i / count) * Math.PI * 2;
    spot.position.set(Math.cos(a) * r, Math.sin(a) * r, 0);
    spot.rotation.z = a;
    spot.updateMatrix();
    mesh.setMatrixAt(i, spot.matrix);
  }
  return mesh;
}

/** Draws BolBhai's armillary sphere inside `host`. Throws without WebGL, or when only the slow software version is there. */
export function mountOrrery(host) {
  const renderer = new WebGLRenderer({ alpha: true, antialias: true, failIfMajorPerformanceCaveat: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
  renderer.toneMapping = ACESFilmicToneMapping;
  host.append(renderer.domElement);

  const scene = new Scene();
  const camera = new PerspectiveCamera(32, 1, 0.1, 50);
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

  const gold = new MeshStandardMaterial({ color: '#e0a545', metalness: 1, roughness: 0.24 });
  const bronze = new MeshStandardMaterial({ color: '#a8692c', metalness: 1, roughness: 0.36 });
  const silver = new MeshStandardMaterial({ color: '#cdd6e6', metalness: 1, roughness: 0.2 });

  const ring = (r, tube, material, flat = 1) => {
    const mesh = new Mesh(new TorusGeometry(r, tube, 14, 140), material);
    mesh.scale.z = flat;
    return mesh;
  };

  const rig = new Group();
  const meridian = new Group();
  meridian.add(ring(1.72, 0.04, gold, 2.4), marks(72, 1.66, [0.07, 0.012, 0.03], silver));
  const equator = new Group();
  equator.add(ring(1.46, 0.035, bronze, 3), marks(36, 1.46, [0.1, 0.022, 0.2], gold));
  equator.rotation.x = Math.PI / 2;
  const ecliptic = new Group();
  ecliptic.add(ring(1.24, 0.028, gold, 3.4), marks(12, 1.24, [0.12, 0.05, 0.22], silver));
  const inner = new Group();
  inner.add(ring(0.98, 0.02, silver));

  const axis = new Mesh(new CylinderGeometry(0.018, 0.018, 4.1, 12), silver);
  const knob = new SphereGeometry(0.07, 24, 16);
  for (const y of [-2.05, 2.05]) {
    const end = new Mesh(knob, gold);
    end.position.y = y;
    axis.add(end);
  }

  const coreMaterial = new MeshStandardMaterial({ color: '#2a1604', emissive: '#ffb347', emissiveIntensity: 1.6, roughness: 0.35, flatShading: true });
  const core = new Mesh(new IcosahedronGeometry(0.4, 1), coreMaterial);
  const cage = new Mesh(
    new IcosahedronGeometry(0.6, 1),
    new MeshBasicMaterial({ color: '#ffd98a', wireframe: true, transparent: true, opacity: 0.22 }),
  );
  const glow = new Sprite(new SpriteMaterial({ map: glowTexture(), color: '#ffb347', blending: AdditiveBlending, transparent: true, depthWrite: false }));

  const moons = ['#7cf5c4', '#7cc4ff', '#c9a3ff'].map((color, i) => {
    const arm = new Group();
    const moon = new Mesh(new SphereGeometry(0.075 - i * 0.01, 24, 16), new MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.5, roughness: 0.4 }));
    moon.position.x = 0.82 + i * 0.31;
    arm.add(moon);
    arm.rotation.set(0.5 - i * 0.55, i * 2.1, 0.3 * i);
    return arm;
  });

  const dust = new Float32Array(220 * 3);
  for (let i = 0; i < dust.length; i += 3) {
    const r = 2 + Math.random() * 1.3;
    const a = Math.random() * Math.PI * 2;
    const z = Math.random() * 2 - 1;
    const flat = Math.sqrt(1 - z * z);
    dust.set([Math.cos(a) * flat * r, z * r, Math.sin(a) * flat * r], i);
  }
  const stars = new Points(
    new BufferGeometry().setAttribute('position', new BufferAttribute(dust, 3)),
    new PointsMaterial({ color: '#ffe0a8', size: 0.028, transparent: true, opacity: 0.6, blending: AdditiveBlending, depthWrite: false }),
  );

  rig.add(meridian, equator, ecliptic, inner, axis, core, cage, ...moons);
  rig.rotation.z = MathUtils.degToRad(-23.4); // the tilt of the Earth's axis
  scene.add(rig, glow, stars);

  let mood = MOODS.idle;
  const now = { speed: mood.speed, glow: mood.glow, color: mood.color.clone() };
  const lean = { x: 0, y: 0 };
  let turn = 0;

  const draw = (dt) => {
    now.speed = MathUtils.damp(now.speed, mood.speed, 2.5, dt);
    now.glow = MathUtils.damp(now.glow, mood.glow, 3, dt);
    now.color.lerp(mood.color, 1 - Math.exp(-3 * dt));
    turn += dt * now.speed;

    meridian.rotation.y = turn * 0.5;
    ecliptic.rotation.set(1.16, turn * -0.7, 0);
    inner.rotation.set(turn * 0.9, turn * 0.6, 0);
    equator.rotation.z = turn * 0.4;
    core.rotation.set(turn * 0.6, turn * 0.9, 0);
    cage.rotation.set(turn * -0.4, turn * 0.5, 0);
    moons.forEach((arm, i) => {
      arm.rotation.y = i * 2.1 + turn * (1.5 - i * 0.35);
    });
    stars.rotation.y = turn * 0.08;
    rig.rotation.x = MathUtils.damp(rig.rotation.x, 0.22 + lean.y * 0.3, 4, dt);
    rig.rotation.y = MathUtils.damp(rig.rotation.y, lean.x * 0.45, 4, dt);

    const pulse = now.glow * (1 + Math.sin(turn * 3.4) * 0.07);
    coreMaterial.emissive.copy(now.color);
    coreMaterial.emissiveIntensity = 1.5 * pulse;
    glow.material.color.copy(now.color);
    glow.scale.setScalar(2.5 * pulse);
    lamp.color.copy(now.color);
    lamp.intensity = 9 * pulse;
    renderer.render(scene, camera);
  };

  const still = window.matchMedia('(prefers-reduced-motion: reduce)');
  const timer = new Timer();
  timer.connect(document);
  let visible = true;
  const run = () => {
    const moving = visible && !still.matches;
    renderer.setAnimationLoop(
      moving
        ? () => {
            timer.update();
            draw(MathUtils.clamp(timer.getDelta(), 0, 0.1));
          }
        : null,
    );
    if (!moving) draw(10); // a long step settles on the final pose and colour
  };

  const resize = new ResizeObserver(() => {
    const { clientWidth: w, clientHeight: h } = host;
    if (!w || !h) return;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
    if (still.matches) draw(0);
  });
  resize.observe(host);
  const onScreen = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    run();
  });
  onScreen.observe(host);
  const onPointer = (e) => {
    lean.x = (e.clientX / window.innerWidth) * 2 - 1;
    lean.y = (e.clientY / window.innerHeight) * 2 - 1;
  };
  window.addEventListener('pointermove', onPointer, { passive: true });
  still.addEventListener('change', run);

  return {
    setMood(name) {
      mood = MOODS[name] || MOODS.idle;
      if (still.matches) draw(10);
    },
    dispose() {
      renderer.setAnimationLoop(null);
      resize.disconnect();
      onScreen.disconnect();
      window.removeEventListener('pointermove', onPointer);
      still.removeEventListener('change', run);
      timer.dispose();
      scene.traverse((o) => {
        o.geometry?.dispose();
        o.material?.map?.dispose();
        o.material?.dispose();
        if (o.isInstancedMesh) o.dispose();
      });
      environment.dispose();
      renderer.dispose();
      renderer.forceContextLoss(); // browsers allow only a few live WebGL contexts
      renderer.domElement.remove();
    },
  };
}
