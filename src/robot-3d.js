// Source for assets/robot-3d.js (which is loaded by index.html).
// Build it with three 0.169.0 and esbuild:
//   npx esbuild src/robot-3d.js --bundle --minify --format=esm --target=es2020 --outfile=assets/robot-3d.js
// The robot's official CAD, taken apart: staged explode, pinned labels, orbit.
// Loaded only when the section nears the viewport (see index.html).
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { Exploder, Labels } from './explode.js';

const WHEEL = /^(wheel|coupler|bearing|pin|oring)/i;
const FASTENER = /hex|screw|nut/i;
const PI = /raspberry/i;
const PART = /^(part|combine)/i;

const clamp01 = (v) => Math.min(1, Math.max(0, v));
const smoothstep = (a, b, v) => {
  const k = clamp01((v - a) / (b - a));
  return k * k * (3 - 2 * k);
};
const easeOut = (v) => 1 - (1 - v) ** 3;

export async function mount(stage) {
  const canvas = stage.querySelector('[data-robot-canvas]');
  const labelBox = stage.querySelector('[data-robot-labels]');
  const panel = stage.closest('.robot-panel');
  const slider = panel?.querySelector('[data-robot-explode]');
  const output = panel?.querySelector('[data-robot-output]');
  if (!canvas || !labelBox) return;

  const reduced = matchMedia('(prefers-reduced-motion: reduce)');

  const status = stage.querySelector('[data-robot-status]');
  const fail = () => {
    stage.classList.add('is-fallback');
    if (status) status.textContent = "La vue 3D n'est pas disponible sur ce navigateur.";
  };

  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
  } catch {
    fail();
    return;
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = false;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(30, 1.5, 0.01, 8);
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.42;

  const key = new THREE.DirectionalLight(0xffffff, 1.8);
  key.position.set(0.45, 0.95, 0.55);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.camera.near = 0.1;
  key.shadow.camera.far = 3;
  key.shadow.camera.left = -0.32;
  key.shadow.camera.right = 0.32;
  key.shadow.camera.top = 0.36;
  key.shadow.camera.bottom = -0.32;
  key.shadow.bias = -0.0004;
  key.shadow.normalBias = 0.0015;
  key.shadow.radius = 2;
  scene.add(key);
  const rim = new THREE.DirectionalLight(0xffc9b4, 0.7);
  rim.position.set(-0.7, 0.4, -0.6);
  scene.add(rim);
  const lift = new THREE.DirectionalLight(0xd8f2ee, 0.5);
  lift.position.set(-0.4, -0.5, 0.6);
  scene.add(lift);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x1a1a1a, 0.45));

  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  let gltf;
  try {
    gltf = await loader.loadAsync('assets/team/robot.glb');
  } catch {
    fail();
    return;
  }

  // CAD is Z-up: stand it on the bench, then let every mesh keep its own transform.
  const assembly = new THREE.Group();
  gltf.scene.rotation.x = -Math.PI / 2;
  assembly.add(gltf.scene);
  assembly.updateMatrixWorld(true);

  const meshes = [];
  assembly.traverse((o) => {
    if (!o.isMesh) return;
    if (!o.geometry.attributes.normal) o.geometry.computeVertexNormals();
    for (const m of [].concat(o.material)) m.envMapIntensity = 0.75;
    const box = new THREE.Box3().setFromObject(o);
    meshes.push({
      o,
      c: box.getCenter(new THREE.Vector3()),
      s: box.getSize(new THREE.Vector3()),
      name: o.name || ''
    });
  });

  // the four wheel centres come from the wheel halves and couplers themselves
  const centres = [];
  for (const m of meshes) {
    if (!/^(wheel|coupler)/i.test(m.name)) continue;
    const found = centres.find((c) => Math.hypot(c.x - m.c.x, c.z - m.c.z) < 0.03);
    if (found) {
      found.x = (found.x * found.n + m.c.x) / (found.n + 1);
      found.y = (found.y * found.n + m.c.y) / (found.n + 1);
      found.z = (found.z * found.n + m.c.z) / (found.n + 1);
      found.n += 1;
    } else {
      centres.push({ x: m.c.x, y: m.c.y, z: m.c.z, n: 1 });
    }
  }
  const nearestWheel = (c) => centres.reduce((best, w) =>
    (Math.hypot(w.x - c.x, w.z - c.z) < Math.hypot(best.x - c.x, best.z - c.z) ? w : best), centres[0]);

  const groups = {
    base: new THREE.Group(),
    arch: new THREE.Group(),
    tray: new THREE.Group(),
    pi: new THREE.Group(),
    wheels: centres.map(() => new THREE.Group())
  };
  for (const g of [groups.base, groups.arch, groups.tray, groups.pi, ...groups.wheels]) assembly.add(g);

  for (const m of meshes) {
    let target = groups.base;
    if (PI.test(m.name)) target = groups.pi;
    else if (PART.test(m.name) && m.s.y > 0.12) target = groups.arch;
    else if (PART.test(m.name) && m.c.y > 0.12 && m.s.y < 0.02) target = groups.tray;
    else if (WHEEL.test(m.name)) target = groups.wheels[centres.indexOf(nearestWheel(m.c))];
    else if (FASTENER.test(m.name)) {
      const w = nearestWheel(m.c);
      const near = Math.hypot(w.x - m.c.x, w.z - m.c.z) < 0.05 && Math.abs(w.y - m.c.y) < 0.05;
      target = near ? groups.wheels[centres.indexOf(w)] : groups.base;
    }
    target.attach(m.o);
  }
  assembly.remove(gltf.scene);

  const paint = (group, color, roughness = 0.5, metalness = 0.12) => {
    const mat = new THREE.MeshStandardMaterial({ color, roughness, metalness, envMapIntensity: 0.8 });
    group.traverse((o) => { if (o.isMesh) o.material = mat; });
  };
  paint(groups.base, 0x12998c);
  paint(groups.arch, 0x12998c);
  paint(groups.tray, 0x12998c);
  paint(groups.pi, 0x2d6046, 0.74, 0.03);

  // the wheels keep their CAD greys, pulled down so the rollers read as rollers
  const wheelMats = new Map();
  for (const g of groups.wheels) {
    g.traverse((o) => {
      if (!o.isMesh) return;
      if (wheelMats.has(o.material)) { o.material = wheelMats.get(o.material); return; }
      const c = o.material.color || new THREE.Color(0xffffff);
      const l = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
      const hex = l > 0.8 ? 0xa9a49a : l > 0.55 ? 0x827e77 : l > 0.35 ? 0x64615b : 0x3c3a36;
      const mat = new THREE.MeshStandardMaterial({ color: hex, roughness: 0.55, metalness: 0.45, envMapIntensity: 0.9 });
      wheelMats.set(o.material, mat);
      o.material = mat;
    });
  }

  // 347 CAD parts, one draw call per material per group: the shadow pass stays cheap too
  const merge = (group, extra) => {
    const parts = [];
    group.traverse((o) => { if (o.isMesh) parts.push(o); });
    const buckets = new Map();
    for (const o of parts) {
      o.updateMatrix();
      let g = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone();
      for (const name of Object.keys(g.attributes)) {
        if (name !== 'position' && name !== 'normal') g.deleteAttribute(name);
      }
      g.applyMatrix4(o.matrix);
      if (o.userData.extra) g.applyMatrix4(o.userData.extra);
      if (extra) g.applyMatrix4(extra);
      const key = o.material.uuid;
      if (!buckets.has(key)) buckets.set(key, { mat: o.material, geos: [] });
      buckets.get(key).geos.push(g);
      group.remove(o);
      o.geometry.dispose();
    }
    for (const { mat, geos } of buckets.values()) {
      const merged = geos.length === 1 ? geos[0] : mergeGeometries(geos, false);
      if (!merged) continue;
      const mesh = new THREE.Mesh(merged, mat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      group.add(mesh);
    }
  };
  // The CAD has every wheel parallel to one side. On the real robot each wheel faces
  // out along the diagonal it sits on, so each wheel is yawed about its own axle centre.
  const yawAbout = (cx, cz) => new THREE.Matrix4()
    .makeTranslation(cx, 0, cz)
    .multiply(new THREE.Matrix4().makeRotationY(Math.atan2(cx, cz)))
    .multiply(new THREE.Matrix4().makeTranslation(-cx, 0, -cz));
  // The CAD also leaves the gearmotors on the two chassis axes; each one is turned
  // in place so its shaft points at the wheel it drives, without leaving the chassis.
  for (const m of meshes) {
    if (!/^combine1/i.test(m.name)) continue;
    const w = nearestWheel(m.c);
    const phi = Math.atan2(w.x - m.c.x, w.z - m.c.z);
    const beta = m.s.x > m.s.z ? Math.PI / 2 : 0;
    m.o.userData.extra = new THREE.Matrix4()
      .makeTranslation(m.c.x, 0, m.c.z)
      .multiply(new THREE.Matrix4().makeRotationY(phi - beta))
      .multiply(new THREE.Matrix4().makeTranslation(-m.c.x, 0, -m.c.z));
  }

  merge(groups.base);
  merge(groups.arch);
  merge(groups.tray);
  merge(groups.pi);
  groups.wheels.forEach((g, i) => merge(g, yawAbout(centres[i].x, centres[i].z)));


  // The CAD leaves the Pi tilted on its bracket. Lay the board flat, about its own centre,
  // then hand back a point on its top face for the label.
  const flatten = (group) => {
    group.updateMatrixWorld(true);
    const inv = new THREE.Matrix4().copy(group.parent.matrixWorld).invert();
    const m = new THREE.Matrix4();
    const v = new THREE.Vector3();
    const pts = [];
    const c = new THREE.Vector3();
    let n = 0;
    group.traverse((o) => {
      if (!o.isMesh) return;
      m.multiplyMatrices(inv, o.matrixWorld);
      const pos = o.geometry.attributes.position;
      for (let i = 0; i < pos.count; i += 1) {
        const q = v.fromBufferAttribute(pos, i).applyMatrix4(m);
        pts.push(q.x, q.y, q.z);
        c.add(q);
        n += 1;
      }
    });
    if (!n) return [0, 0, 0];
    c.multiplyScalar(1 / n);

    let xx = 0, yy = 0, zz = 0, xy = 0, xz = 0, yz = 0;
    for (let i = 0; i < pts.length; i += 3) {
      const x = pts[i] - c.x, y = pts[i + 1] - c.y, z = pts[i + 2] - c.z;
      xx += x * x; yy += y * y; zz += z * z; xy += x * y; xz += x * z; yz += y * z;
    }

    // symmetric 3x3 eigenproblem, Jacobi rotations
    const A = [xx, xy, xz, xy, yy, yz, xz, yz, zz];
    const V = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    for (let sweep = 0; sweep < 16; sweep += 1) {
      if (Math.abs(A[1]) + Math.abs(A[2]) + Math.abs(A[5]) < 1e-14) break;
      for (let p = 0; p < 2; p += 1) {
        for (let q = p + 1; q < 3; q += 1) {
          const apq = A[p * 3 + q];
          if (Math.abs(apq) < 1e-16) continue;
          const t = (A[q * 3 + q] - A[p * 3 + p]) / (2 * apq);
          const k = (t < 0 ? -1 : 1) / (Math.abs(t) + Math.sqrt(t * t + 1));
          const cs = 1 / Math.sqrt(k * k + 1), sn = k * cs;
          for (let r = 0; r < 3; r += 1) {
            const arp = A[r * 3 + p], arq = A[r * 3 + q];
            A[r * 3 + p] = cs * arp - sn * arq;
            A[r * 3 + q] = sn * arp + cs * arq;
          }
          for (let r = 0; r < 3; r += 1) {
            const apr = A[p * 3 + r], aqr = A[q * 3 + r];
            A[p * 3 + r] = cs * apr - sn * aqr;
            A[q * 3 + r] = sn * apr + cs * aqr;
          }
          for (let r = 0; r < 3; r += 1) {
            const vrp = V[r * 3 + p], vrq = V[r * 3 + q];
            V[r * 3 + p] = cs * vrp - sn * vrq;
            V[r * 3 + q] = sn * vrp + cs * vrq;
          }
        }
      }
    }

    const axes = [0, 1, 2].map((i) => ({
      val: A[i * 3 + i],
      v: new THREE.Vector3(V[i], V[3 + i], V[6 + i]).normalize()
    })).sort((a, b) => b.val - a.val);

    const normal = axes[2].v.clone().multiplyScalar(axes[2].v.y < 0 ? -1 : 1);
    const x = axes[0].v.clone().sub(normal.clone().multiplyScalar(axes[0].v.dot(normal))).normalize();
    const z = new THREE.Vector3().crossVectors(x, normal);
    // the basis maps the board's own axes out into its parent; the wrap needs the inverse,
    // so the board's normal (not the world's) ends up pointing at +Y
    const rot = new THREE.Matrix4().makeBasis(x, normal, z).invert();
    const q = new THREE.Quaternion().setFromRotationMatrix(rot);

    const wrap = new THREE.Group();
    wrap.quaternion.copy(q);
    wrap.position.copy(c).sub(c.clone().applyQuaternion(q));
    while (group.children.length) wrap.add(group.children[0]);
    group.add(wrap);
    group.updateMatrixWorld(true);

    const thickness = Math.sqrt(Math.max(axes[2].val, 0) / n) * 3.4;    return [c.x, c.y + thickness / 2 + 0.004, c.z];
  };

  // offsets in metres, in the bench's own axes (Y up)
  groups.base.userData.explode = [0, 0, 0];
  groups.arch.userData.explode = [0, 0.1, 0];
  groups.tray.userData.explode = [0, 0.1, 0];
  groups.pi.userData.explode = [0.075, 0.115, 0.035];
  groups.base.userData.stage = 0;
  groups.arch.userData.stage = 1;
  groups.tray.userData.stage = 1;
  groups.pi.userData.stage = 2;
  groups.wheels.forEach((g, i) => {
    const c = centres[i];
    const d = new THREE.Vector3(c.x, 0, c.z).normalize().multiplyScalar(0.066);
    g.userData.explode = [d.x, 0.004, d.z];
    g.userData.stage = 0;
  });

  scene.add(assembly);
  assembly.updateMatrixWorld(true);

  const piAnchor = flatten(groups.pi);


  const ex = new Exploder(assembly, { parts: [groups.base, groups.arch, groups.tray, groups.pi, ...groups.wheels] });

  const controls = new OrbitControls(camera, canvas);
  controls.enablePan = false;
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.rotateSpeed = 0.6;
  controls.zoomSpeed = 0.55;
  controls.minPolarAngle = 0.22;
  controls.maxPolarAngle = 1.5;

  const _fwd = new THREE.Vector3();
  const _right = new THREE.Vector3();
  const _up = new THREE.Vector3();
  const _corner = new THREE.Vector3();
  const _box = new THREE.Box3();

  // the exact camera distance that puts every corner of the box inside the frame
  const fitFor = (box, dir) => {
    const c = box.getCenter(new THREE.Vector3());
    _fwd.copy(dir).negate();
    _right.crossVectors(camera.up, _fwd).normalize();
    _up.crossVectors(_fwd, _right).normalize();
    const tanV = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
    const tanH = tanV * camera.aspect;
    let d = 0;
    for (let i = 0; i < 8; i++) {
      _corner.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).sub(c);
      const x = _corner.dot(_right);
      const y = _corner.dot(_up);
      const z = _corner.dot(_fwd);
      d = Math.max(d, Math.abs(y) / tanV - z, Math.abs(x) / tanH - z);
    }
    const pad = stage.clientWidth < 640 ? 0.92 : 1.04;
    return { c, d: d * pad };
  };

  const setSize = () => {
    const w = stage.clientWidth;
    const h = stage.clientHeight;
    if (!w || !h) return false;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    return true;
  };

  const applyFit = (v) => {
    ex.set(v);
    assembly.updateMatrixWorld(true);
    _box.setFromObject(assembly);
    const dir = camera.position.clone().sub(controls.target);
    if (dir.lengthSq() < 1e-6) dir.set(0.52, 0.36, 0.78);
    dir.normalize();
    const fit = fitFor(_box, dir);
    controls.target.copy(fit.c);
    camera.position.copy(fit.c).addScaledVector(dir, fit.d);
    controls.minDistance = fit.d * 0.55;
    controls.maxDistance = fit.d * 2.4;
    controls.update();
  };

  const az = THREE.MathUtils.degToRad(32);
  const el = THREE.MathUtils.degToRad(30);
  camera.position.set(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el));
  camera.lookAt(0, 0.1, 0);
  controls.target.set(0, 0.1, 0);

  setSize();
  applyFit(0);

  const labels = new Labels(labelBox, camera, canvas, { margin: 46, gap: 6 });
  labels.add(groups.arch, 'Arceau', { anchor: [-0.09, 0.2, 0] });
  labels.add(groups.base, 'Châssis', { anchor: [-0.012, 0.014, 0.082] });
  labels.add(groups.tray, 'Plateau', { anchor: [0.062, 0.157, 0.004] });
  labels.add(groups.pi, 'Raspberry Pi 4', { anchor: piAnchor });
  labels.add(groups.wheels[0], 'Roue omni', { anchor: [centres[0].x, centres[0].y + 0.016, centres[0].z] });

  let t = 0;
  let targetT = 0;
  let intro = 0;
  let introFrom = 0;
  let introAt = 0;
  let introStarted = false;
  let fitting = false;
  let labelOpacity = -1;
  let onScreen = false;
  let running = false;
  let raf = 0;

  const syncTools = () => {
    const pct = Math.round(t * 100);
    if (slider && slider.value !== String(pct)) slider.value = String(pct);
    if (output) output.textContent = `${pct} %`;
  };

  const frame = (now) => {
    raf = 0;
    if (!running) return;
    if (intro) {
      const k = clamp01((now - introFrom) / 2300);
      t = introAt + (0.86 - introAt) * easeOut(k);
      targetT = t;
      syncTools();
      fitting = true;
      if (k >= 1) intro = 0;
    } else if (t !== targetT) {
      t += (targetT - t) * 0.16;
      if (Math.abs(targetT - t) < 0.001) t = targetT;
      syncTools();
      fitting = true;
    }
    ex.set(t);
    renderer.shadowMap.needsUpdate = true;
    if (fitting) {
      applyFit(t);
      if (!intro && t === targetT) fitting = false;
    }
    const op = smoothstep(0.28, 0.6, t);
    if (op !== labelOpacity) {
      labelBox.style.opacity = String(op);
      labelOpacity = op;
    }
    controls.update();
    renderer.render(scene, camera);
    labels.update();
    raf = requestAnimationFrame(frame);
  };

  const play = () => {
    if (running) return;
    running = true;
    raf = requestAnimationFrame(frame);
  };
  const stop = () => {
    running = false;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  };

  const startIntro = () => {
    if (introStarted) return;
    introStarted = true;
    introAt = t;
    if (reduced.matches) {
      t = 0.86;
      targetT = t;
      ex.set(t);
      applyFit(t);
      syncTools();
      labelBox.style.opacity = '1';
      labelOpacity = 1;
      renderer.render(scene, camera);
      labels.update();
      return;
    }
    introFrom = performance.now();
    intro = 1;
    play();
  };

  if (slider) {
    slider.addEventListener('input', () => {
      intro = 0;
      introStarted = true;
      targetT = clamp01(+slider.value / 100);
      fitting = true;
      syncTools();
      play();
    });
  }

  controls.addEventListener('start', () => {
    intro = 0;
    introStarted = true;
    targetT = t;
    fitting = false;
  });

  new ResizeObserver(() => {
    if (!setSize()) return;
    applyFit(t);
    renderer.render(scene, camera);
    labels.update();
  }).observe(stage);

  const params = new URLSearchParams(location.search);
  if (params.has('still')) {
    t = params.has('t') ? clamp01(+params.get('t')) : 0.86;
    targetT = t;
    ex.set(t);
    applyFit(t);
    syncTools();
    labelBox.style.opacity = '1';
    labelOpacity = 1;
    renderer.render(scene, camera);
    labels.update();
    stage.classList.add('is-live');
    return;
  }

  const io = new IntersectionObserver((entries) => {
    for (const e of entries) {
      onScreen = e.isIntersecting;
      if (onScreen && !document.hidden) play();
      else if (!onScreen) stop();
    }
  }, { rootMargin: '60px' });
  io.observe(stage);

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stop();
    else if (onScreen) play();
  });

  const introIO = new IntersectionObserver((entries) => {
    if (!entries.some((e) => e.isIntersecting)) return;
    introIO.disconnect();
    startIntro();
  }, { threshold: 0.55 });
  introIO.observe(stage);

  // first paint, assembled, then reveal
  ex.set(0);
  renderer.render(scene, camera);
  labels.update();
  stage.classList.add('is-live');
  stage.classList.remove('is-fallback');
}
