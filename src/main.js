import "@fontsource/space-grotesk/600.css";
import "@fontsource/space-grotesk/700.css";
import "./style.css";

import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";

import { LANGUAGES } from "./rose/data/languages";
import { createLanguageTextAtlas } from "./rose/graphics/textAtlas";
import { buildPhotoGeometryBuffers, PART_PORTRAIT } from "./rose/graphics/photoGeometry";
import { createRoseMaterial, createCoreMaterial } from "./rose/graphics/roseShaders";
import { evaluateTimeline, sampleCameraCurve } from "./rose/graphics/timeline";
import { updateUI, buildLog } from "./ui.js";

// ---------------------------------------------------------------- timeline
// 0 → 20s    bud, stem, bloom, macro and orbit
// 20 → 29.7  "read": the camera zooms onto real words on the petals, one language at a time
// 29.7 → 35  pull back to the full rose, quote, hold
// then (live page only) explore mode: orbit, zoom, search any language
const SPOT_LANGS = ["Tamil", "Hindi", "Korean", "Arabic", "French"];
const SPOT_START = 20.2;
const SPOT_DUR = 1.9;
const SPOT_END = SPOT_START + SPOT_LANGS.length * SPOT_DUR;
const ROSE_END = 20.0; // rose animation is fully settled by here
const DURATION = 35.0;

const QS = new URLSearchParams(location.search);
const RENDER_MODE = QS.has("render");
const FULL = !RENDER_MODE && !QS.has("reel");
if (RENDER_MODE) document.body.classList.add("render");
if (FULL) document.body.classList.add("full");

const clamp01 = (x) => Math.min(1, Math.max(0, x));
const smooth = (a, b, x) => { const k = clamp01((x - a) / (b - a)); return k * k * (3 - 2 * k); };
const fold = (s) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

// ---------------------------------------------------------------- spotlight phrases
function phraseTexture(lang) {
  const fs = 150;
  const c = document.createElement("canvas");
  const ctx = c.getContext("2d");
  ctx.font = `500 ${fs}px ${lang.fontFamily}`;
  const textW = Math.ceil(ctx.measureText(lang.phrase).width);
  const padX = 260, H = Math.round(fs * 3.0);
  c.width = textW + padX * 2; c.height = H;
  // soft dark backing so the phrase reads over bright petals
  ctx.filter = "blur(46px)";
  ctx.fillStyle = "rgba(6, 1, 4, 0.9)";
  ctx.fillRect(padX * 0.55, H * 0.2, c.width - padX * 1.1, H * 0.6);
  ctx.filter = "none";
  ctx.font = `500 ${fs}px ${lang.fontFamily}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.direction = lang.rtl ? "rtl" : "ltr";
  ctx.shadowColor = "rgba(255, 70, 135, 1)";
  ctx.shadowBlur = 34;
  ctx.fillStyle = "#fff";
  ctx.fillText(lang.phrase, c.width / 2, H * 0.53);
  ctx.shadowBlur = 0;
  ctx.fillText(lang.phrase, c.width / 2, H * 0.53);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return { tex, aspect: c.width / H, textFrac: textW / c.width, textH: (fs * 1.25) / H };
}

// Builds a glowing phrase on a real word of `langIndex`, preferring front portrait instances near target Y `wantY`.
function makeSpot(metadata, roseGroup, langIndex, wantY) {
  const lang = LANGUAGES[langIndex];
  const pick = (strict) => {
    let best = null, bestScore = -Infinity;
    for (const m of metadata) {
      if (m.languageIndex !== langIndex) continue;
      if (strict && m.partType !== PART_PORTRAIT) continue;
      const p = m.bloomPos;
      if (strict && p.z < 0.08) continue;
      const dy = Math.abs(p.y - wantY);
      const score = p.z * 2.0 - dy * 0.9 - Math.abs(p.x) * 0.25;
      if (score > bestScore) { bestScore = score; best = p; }
    }
    return best;
  };
  const best = pick(true) || pick(false) || new THREE.Vector3(0, 1.0, 0.3);
  const normal = new THREE.Vector3(best.x * 0.22, 0.04, 1.0).normalize();
  const { tex, aspect, textFrac, textH } = phraseTexture(lang);
  // text spans 0.45 units wide, unless it is short and would get too tall
  let tw = 0.45;
  const th = (tw / textFrac / aspect) * textH;
  if (th > 0.14) tw *= 0.14 / th;
  const w = tw / textFrac, h = w / aspect;
  const frame = tw / 0.42;
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(w, h),
    new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false, toneMapped: false, color: new THREE.Color("#ffe3ec"), opacity: 0 }),
  );
  mesh.position.copy(best).addScaledVector(normal, 0.08);
  mesh.lookAt(mesh.position.clone().add(normal));
  mesh.renderOrder = 10;
  mesh.visible = false;
  roseGroup.add(mesh);
  return { lang, langIndex, mesh, normal, frame };
}

// ---------------------------------------------------------------- scene
async function init() {
  const vp = document.getElementById("viewport");
  const size = () => [vp.clientWidth, vp.clientHeight];
  let [W, H] = size();
  const canvas = document.getElementById("gl");

  const scene = new THREE.Scene();
  scene.background = new THREE.Color("#030305");
  const camera = new THREE.PerspectiveCamera(42, W / H, 0.02, 80);

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: RENDER_MODE, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2.5));
  renderer.setSize(W, H, false);
  renderer.setClearColor(new THREE.Color("#030305"), 1);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.14;

  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const bloomPass = new UnrealBloomPass(new THREE.Vector2(W, H), 0.14, 0.35, 0.78);
  composer.addPass(bloomPass);
  composer.addPass(new OutputPass());

  const roseGroup = new THREE.Group();
  scene.add(roseGroup);

  const atlas = await createLanguageTextAtlas(renderer);
  const data = await buildPhotoGeometryBuffers(atlas.entries, "/subject_hq.png", "/subject_depth.png", "/subject_back_hq.png");
  const plane = new THREE.PlaneGeometry(1, 1);
  const mkGeom = (buf) => {
    const g = new THREE.InstancedBufferGeometry();
    g.index = plane.index;
    g.setAttribute("position", plane.getAttribute("position"));
    g.setAttribute("uv", plane.getAttribute("uv"));
    g.instanceCount = buf.count;
    const set = (n, a, k) => g.setAttribute(n, new THREE.InstancedBufferAttribute(a, k));
    set("aUvRect", buf.uvRect, 4);
    set("aScatterPosScale", buf.scatterPosScale, 4);
    set("aBudPosAspect", buf.budPosAspect, 4);
    set("aBudRot", buf.budRot, 4);
    set("aBloomPosLayer", buf.bloomPosLayer, 4);
    set("aBloomRot", buf.bloomRot, 4);
    set("aColorPart", buf.colorPart, 4);
    set("aBudColorSeed", buf.budColorSeed, 4);
    set("aTiming", buf.timing, 2);
    return g;
  };
  const material = createRoseMaterial(atlas.texture, data.photoTexture, data.backPhotoTexture, data.worldWidth, data.worldHeight);
  const coreMaterial = createCoreMaterial(data.photoTexture, data.backPhotoTexture);
  const coreMesh = new THREE.Mesh(data.coreGeometry, coreMaterial);
  coreMesh.frustumCulled = false;
  coreMesh.renderOrder = -1;

  const baseMesh = new THREE.Mesh(mkGeom(data.base), material);
  const petalMesh = new THREE.Mesh(mkGeom(data.petals), material);
  baseMesh.frustumCulled = petalMesh.frustumCulled = false;
  baseMesh.renderOrder = 0;
  petalMesh.renderOrder = 1;
  roseGroup.add(coreMesh, baseMesh, petalMesh);

  const spotHeights = [2.4, 1.3, 0.2, -0.9, -2.1];
  const spots = SPOT_LANGS.map((name, i) => {
    const s = makeSpot(data.metadata, roseGroup, LANGUAGES.findIndex((l) => l.name === name), spotHeights[i % spotHeights.length]);
    s.start = SPOT_START + i * SPOT_DUR;
    return s;
  });
  buildLog(spots.map((s) => s.lang), SPOT_START, SPOT_DUR, SPOT_END + 0.3);

  const desiredPos = new THREE.Vector3(), desiredTarget = new THREE.Vector3();
  const lookAt = new THREE.Vector3();
  const wp = new THREE.Vector3(), wn = new THREE.Vector3();
  let lastT = null;

  const setFov = (fov) => { if (camera.fov !== fov) { camera.fov = fov; camera.updateProjectionMatrix(); } };
  const fovAt = (t) => 36 + 6 * smooth(6.0, 9.0, t) - 4 * smooth(SPOT_END, SPOT_END + 2.5, t) + (FULL ? 4 : 0);
  const roseRotAt = (t) => Math.sin(t * 0.28) * 0.14;

  function setUniforms(t, snap) {
    const u = material.uniforms;
    u.uTime.value = t;
    u.uGatherProgress.value = snap.gatherProgress;
    u.uStemProgress.value = snap.stemProgress;
    u.uBloomProgress.value = snap.bloomProgress;
    u.uMacroDim.value = snap.macroDim;
    coreMaterial.uniforms.uBloomProgress.value = snap.bloomProgress;
  }

  // ---- the scripted reel (also used frame by frame for the MP4 export)
  function renderAt(t) {
    const snap = evaluateTimeline(Math.min(t, ROSE_END));
    setUniforms(t, snap);
    roseGroup.rotation.y = roseRotAt(t);
    roseGroup.updateMatrixWorld(true);

    let follow = 5.8; // damping rate
    let spotInfo = null;
    if (t < ROSE_END) {
      sampleCameraCurve(t, desiredPos, desiredTarget);
    } else if (t < SPOT_END) {
      const i = Math.min(spots.length - 1, Math.floor((t - SPOT_START) / SPOT_DUR));
      const s = spots[Math.max(0, i)];
      const local = clamp01((t - s.start) / SPOT_DUR);
      s.mesh.getWorldPosition(wp);
      wn.copy(s.normal).transformDirection(roseGroup.matrixWorld);
      const dist = s.frame * (1.12 - 0.2 * smooth(0, 1, local));
      desiredPos.copy(wp).addScaledVector(wn, dist).add(new THREE.Vector3(0, 0.04, 0));
      desiredTarget.copy(wp);
      follow = 3.6;
    } else {
      sampleCameraCurve(25, desiredPos, desiredTarget);
      follow = 1.7;
    }

    for (const s of spots) {
      const a = smooth(s.start - 0.15, s.start + 0.45, t) * (1 - smooth(s.start + SPOT_DUR - 0.35, s.start + SPOT_DUR + 0.05, t));
      s.mesh.visible = a > 0.001;
      s.mesh.material.opacity = a;
      s.mesh.scale.setScalar(0.85 + 0.15 * a);
      if (a > 0.001 && (!spotInfo || a > spotInfo.alpha)) spotInfo = { ...s.lang, alpha: a };
    }

    const dt = lastT === null ? -1 : t - lastT;
    if (dt <= 0 || dt > 0.25) {
      camera.position.copy(desiredPos);
      lookAt.copy(desiredTarget);
    } else {
      const k = 1.0 - Math.exp(-dt * follow);
      camera.position.lerp(desiredPos, k);
      lookAt.lerp(desiredTarget, k);
    }
    lastT = t;
    setFov(fovAt(t));
    camera.lookAt(lookAt);

    composer.render();
    updateUI(t, snap, DURATION, { spot: spotInfo, quote: smooth(SPOT_END + 1.0, SPOT_END + 2.4, t) });
  }

  window.renderAt = renderAt;
  window.DURATION = DURATION;

  if (RENDER_MODE) {
    renderAt(0);
    window.__ready = true;
    return;
  }

  // ================================================================ live page
  const fit = () => {
    if (FULL) {
      [W, H] = size();
      camera.aspect = W / H;
      camera.updateProjectionMatrix();
      renderer.setSize(W, H, false);
      composer.setSize(W, H);
      bloomPass.setSize(W, H);
    } else {
      const s = Math.min(window.innerWidth / 720, window.innerHeight / 1280);
      document.getElementById("stage").style.transform = `scale(${s})`;
    }
  };
  fit();
  window.addEventListener("resize", fit);

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.06;
  controls.minDistance = 0.35;
  controls.maxDistance = 16;
  controls.enabled = false;

  let mode = "intro"; // intro | explore
  let start = performance.now();
  let quoteFade = 1;
  const settledSnap = evaluateTimeline(ROSE_END);
  let focus = null;        // spot currently focused in explore mode
  let flying = false;
  const flyPos = new THREE.Vector3(), flyTarget = new THREE.Vector3();
  const searchCache = new Map();

  const ui = {
    skip: document.getElementById("skip"),
    replay: document.getElementById("replay"),
    fs: document.getElementById("fs"),
    overview: document.getElementById("overview"),
    explore: document.getElementById("explore"),
    q: document.getElementById("q"),
    results: document.getElementById("results"),
  };

  function enterExplore() {
    if (mode === "explore") return;
    mode = "explore";
    // settle the scene in its final state, but glide the camera there instead of jumping
    const p0 = camera.position.clone(), l0 = lookAt.clone();
    renderAt(DURATION);
    for (const s of spots) s.mesh.visible = false;
    camera.position.copy(p0);
    controls.target.copy(l0);
    camera.lookAt(l0);
    sampleCameraCurve(25, desiredPos, desiredTarget);
    flyTo(desiredPos, desiredTarget);
    document.body.classList.add("exploring");
    ui.q.focus({ preventScroll: true });
  }

  function replay() {
    if (focus) { focus.mesh.visible = false; focus = null; }
    mode = "intro";
    flying = false;
    controls.enabled = false;
    document.body.classList.remove("exploring");
    start = performance.now();
    lastT = null;
    quoteFade = 1;
  }

  function flyTo(pos, target) {
    flyPos.copy(pos);
    flyTarget.copy(target);
    flying = true;
    controls.enabled = false;
  }

  function overview() {
    if (focus) focus.mesh.visible = false;
    focus = null;
    sampleCameraCurve(25, desiredPos, desiredTarget);
    flyTo(desiredPos, desiredTarget);
  }

  function focusLanguage(langIndex) {
    if (mode !== "explore") enterExplore();
    if (focus) focus.mesh.visible = false;
    // choose a word near the current camera height for a smooth flight
    const wantY = clamp01((controls.target.y + 3.6) / 7.2) * 5.0 - 2.2;
    const key = `${langIndex}:${Math.round(wantY * 2)}`;
    let s = searchCache.get(key);
    if (!s) { s = makeSpot(data.metadata, roseGroup, langIndex, wantY); searchCache.set(key, s); }
    focus = s;
    s.mesh.visible = true;
    s.mesh.material.opacity = 0;
    s.mesh.getWorldPosition(wp);
    wn.copy(s.normal).transformDirection(roseGroup.matrixWorld);
    flyTo(wp.clone().addScaledVector(wn, s.frame * 1.05).add(new THREE.Vector3(0, 0.04, 0)), wp.clone());
    ui.results.innerHTML = "";
    ui.q.value = s.lang.name;
    ui.q.blur();
  }

  // ---- search
  let active = 0;
  function renderResults() {
    const q = fold(ui.q.value.trim());
    if (!q) { ui.results.innerHTML = ""; return; }
    const hits = LANGUAGES.map((l, i) => ({ l, i }))
      .filter(({ l }) => fold(l.name).includes(q) || fold(l.phrase).includes(q))
      .sort((a, b) => fold(a.l.name).indexOf(q) - fold(b.l.name).indexOf(q))
      .slice(0, 7);
    active = Math.min(active, Math.max(0, hits.length - 1));
    ui.results.innerHTML = hits.length
      ? hits.map(({ l, i }, k) => `<button data-i="${i}" class="${k === active ? "act" : ""}"><span>${l.name}</span><em style="font-family:${l.fontFamily.replace(/"/g, "'")}" dir="${l.rtl ? "rtl" : "ltr"}">${l.phrase}</em></button>`).join("")
      : `<div class="none">no language found</div>`;
  }
  ui.q.addEventListener("input", () => { active = 0; renderResults(); });
  ui.q.addEventListener("focus", renderResults);
  ui.q.addEventListener("keydown", (e) => {
    const btns = [...ui.results.querySelectorAll("button")];
    if (e.key === "ArrowDown") { active = Math.min(btns.length - 1, active + 1); renderResults(); e.preventDefault(); }
    else if (e.key === "ArrowUp") { active = Math.max(0, active - 1); renderResults(); e.preventDefault(); }
    else if (e.key === "Enter" && btns[active]) focusLanguage(+btns[active].dataset.i);
    else if (e.key === "Escape") { ui.q.value = ""; ui.results.innerHTML = ""; ui.q.blur(); overview(); }
    e.stopPropagation();
  });
  ui.results.addEventListener("mousedown", (e) => {
    const b = e.target.closest("button");
    if (b) { e.preventDefault(); focusLanguage(+b.dataset.i); }
  });

  ui.skip.addEventListener("click", enterExplore);
  ui.replay.addEventListener("click", replay);
  ui.overview.addEventListener("click", overview);
  ui.fs.addEventListener("click", () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()));
  window.addEventListener("keydown", (e) => {
    if (e.target === ui.q) return;
    if (e.code === "Space") { e.preventDefault(); replay(); }
    else if (e.key === "f" || e.key === "F") ui.fs.click();
    else if (e.key === "Escape") overview();
    else if (e.key === "/" || (mode === "explore" && e.key.length === 1 && /\p{L}/u.test(e.key))) {
      if (mode !== "explore") enterExplore();
      ui.q.focus();
      if (e.key === "/") e.preventDefault();
    }
  });

  // ---- frame loop
  let prev = performance.now();
  const loop = (now) => {
    const dt = Math.min(0.05, (now - prev) / 1000);
    prev = now;
    if (mode === "intro") {
      const t = (now - start) / 1000;
      if (t >= DURATION) enterExplore();
      else renderAt(t);
    }
    if (mode === "explore") {
      const t = DURATION + (now - start) / 1000; // keeps the shader shimmer alive
      setUniforms(t, settledSnap);
      if (flying) {
        const k = 1 - Math.exp(-dt * 3.2);
        camera.position.lerp(flyPos, k);
        controls.target.lerp(flyTarget, k);
        camera.lookAt(controls.target);
        if (camera.position.distanceTo(flyPos) < 0.01 && controls.target.distanceTo(flyTarget) < 0.01) {
          flying = false;
          controls.enabled = true;
        }
      } else controls.update();

      if (focus) focus.mesh.material.opacity = Math.min(1, focus.mesh.material.opacity + dt * 2.5);
      quoteFade = Math.max(0, quoteFade - dt * 0.8);
      setFov(fovAt(DURATION));
      composer.render();
      updateUI(DURATION, settledSnap, DURATION, {
        spot: focus ? { ...focus.lang, alpha: focus.mesh.material.opacity } : null,
        quote: focus ? 0 : quoteFade,
      });
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}

init();
