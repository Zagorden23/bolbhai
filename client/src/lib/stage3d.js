import { ACESFilmicToneMapping, MathUtils, PerspectiveCamera, Scene, Timer, WebGLRenderer } from 'three';

/**
 * A transparent 3D canvas that fills `host`. Shared by lib/orrery.js and lib/sky.js.
 * Throws without WebGL, or when only the slow software version is there.
 * It pauses off screen, and shows one still picture when the user prefers less motion or the device is too slow for it.
 */
export function openStage(host, { fov = 32, maxRatio = 1.5, fps = 120 } = {}) {
  const renderer = new WebGLRenderer({ alpha: true, antialias: true, failIfMajorPerformanceCaveat: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, maxRatio));
  renderer.toneMapping = ACESFilmicToneMapping;
  const canvas = renderer.domElement; // on the page only while it shows something: without it, the CSS draws a stand-in

  const scene = new Scene();
  const camera = new PerspectiveCamera(fov, 1, 0.1, 100);
  const lean = { x: 0, y: 0 }; // where the pointer is, from -1 to 1
  const still = window.matchMedia('(prefers-reduced-motion: reduce)');
  const slow = () => document.documentElement.classList.contains('is-slow'); // set by components/Sky.jsx
  const timer = new Timer();
  timer.connect(document);
  const gap = 1 / fps - 0.004;
  let draw = () => {};
  let visible = true;
  let gone = false;

  const run = () => {
    const moving = visible && !still.matches && !slow();
    let waited = 0;
    renderer.setAnimationLoop(
      moving
        ? () => {
            if (slow()) return void queueMicrotask(run); // not inside the frame: three.js would ask for the next one
            timer.update();
            waited += timer.getDelta();
            if (waited < gap) return;
            draw(MathUtils.clamp(waited, 0, 0.1));
            waited = 0;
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
    draw(0); // resizing clears the canvas
  });
  const onScreen = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    run();
  });
  // A phone may take the 3D away while BolBhai is in the background. three.js sets itself up again when it comes back.
  canvas.addEventListener('webglcontextlost', () => canvas.remove());
  canvas.addEventListener('webglcontextrestored', () => {
    host.append(canvas);
    run();
  });
  const onPointer = (e) => {
    lean.x = (e.clientX / window.innerWidth) * 2 - 1;
    lean.y = (e.clientY / window.innerHeight) * 2 - 1;
  };

  return {
    renderer,
    scene,
    camera,
    lean,
    /** `drawFrame(seconds)` moves the scene on and renders it. */
    start(drawFrame) {
      draw = drawFrame;
      // On a first visit the shaders take a second or more. Drawing before they are ready would freeze the whole page.
      renderer.compileAsync(scene, camera).then(() => {
        if (gone) return;
        host.append(canvas);
        resize.observe(host);
        onScreen.observe(host);
        window.addEventListener('pointermove', onPointer, { passive: true });
        still.addEventListener('change', run);
      });
    },
    /** Call after a change, so the still picture shows it too. */
    settle() {
      if (still.matches || slow()) draw(10);
    },
    dispose() {
      gone = true;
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
      renderer.dispose();
      renderer.forceContextLoss(); // browsers allow only a few live WebGL contexts
      canvas.remove();
    },
  };
}
