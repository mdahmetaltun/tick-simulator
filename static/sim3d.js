import * as THREE from './vendor/three.module.min.js';
import { OrbitControls } from './vendor/OrbitControls.js';
import { EffectComposer } from './vendor/EffectComposer.js';
import { RenderPass } from './vendor/RenderPass.js';
import { UnrealBloomPass } from './vendor/UnrealBloomPass.js';
import { OutputPass } from './vendor/OutputPass.js';
import {
  MAT_SIZE,
  MAT_HALF,
  HEAD_HEIGHT,
  getTerrainHeight,
  getMatHeight,
  createPhotorealisticEnvironment,
} from './meadow_scene.js';
import {
  createCreatureRig,
  registerPhotoModel,
  releasePhotoModel,
  initBehaviorState,
  stepCreatureBiology,
} from './creatures3d.js';
import { preloadTickModels } from './tick_model.js';
import { preloadInsectModels } from './insect_models.js';
import { createSpecimenViewer } from './specimen_viewer.js';
import { createPhotoModeler } from './photo_modeler.js';

// ============================================================================
// KeneLazer 3B Fotogerçekçi Optik Kamera & Gerçek PyTorch ResNet18 Simülatörü
// ============================================================================

const MAX_SOFT_DEG = 19.3;        // ±19.3° yazılım tarama sınırı

// ---- Uygulama Durumu ----
const state = {
  camMode: 'cm3',          // 'cm3' | 'orbit' | 'hq'
  surface: 'mat',          // 'mat' | 'grass' | 'brush'
  lighting: 'day',         // 'day' | 'cloudy' | 'dusk'
  grassDensity: 0.85,
  scaleBoost: 2.2,
  blurLevel: 0.0,
  co2On: true,
  randomFlow: true,
  spawnInterval: 4.5,
  tHigh: 0.74,
  laserPowerW: 2.0,
  simSpeed: 1.0,
  autoFire: true,
  showHud: true,
  paused: false,
  radarLockUntil: 0,
  simTime: 0,
  activeFilter: 'rgb',
  specFilterCat: 'all',
};

let catalog = [];
const enabledSpecIds = new Set();
const textureCache = new Map();
const entities = [];
let nextEntityId = 1;

// Hedef takip & 68 ms karar zinciri
let activeTarget = null;
let chainStage = 'idle'; // 'idle' | 'galvo' | 'capture' | 'infer' | 'confirm' | 'fire' | 'spared'
let stageTimer = 0;
let inferInFlight = false;
let currentAIResult = null;
let currentVisuals = null;
let pulseDone = 0;
let pulseTarget = 0;
let pulseAccum = 0;
let targetTempC = 25.0;

const galvo = { x: 0, z: 0, curX: 0, curZ: 0 };
const metrics = { tp: 0, fn: 0, tn: 0, fp: 0, pulses: 0 };
const eventLogs = [];
let spawnTimer = 0;

// ---- DOM Referansları ----
const modelDialog = document.getElementById('modelDialog');
const webglCanvas = document.getElementById('webglCanvas');
const hudCanvas = document.getElementById('hudCanvas');
const hudCtx = hudCanvas.getContext('2d');
const hqCanvas = document.getElementById('hqCanvas');
const hqCtx = hqCanvas.getContext('2d');
const hqFilterImg = document.getElementById('hqFilterImg');
const viewportWrap = document.getElementById('viewportWrap');

// ============================================================================
// 1. WEBGL2 RENDERER + POST-PROCESSING (UNREAL BLOOM) + 3 KAMERA
// ============================================================================

const renderer = new THREE.WebGLRenderer({
  canvas: webglCanvas,
  antialias: true,
  preserveDrawingBuffer: true,
  powerPreference: 'high-performance',
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.04;

// Koaksiyel HQ 50 mm kamera için yüksek çözünürlüklü 512×512 makro render hedefi
const HQ_RES = 512;
const hqRenderTarget = new THREE.WebGLRenderTarget(HQ_RES, HQ_RES, {
  minFilter: THREE.LinearFilter,
  magFilter: THREE.LinearFilter,
  format: THREE.RGBAFormat,
  colorSpace: THREE.SRGBColorSpace,
});
const hqPixelBuffer = new Uint8Array(HQ_RES * HQ_RES * 4);
const hqOffscreen = document.createElement('canvas');
hqOffscreen.width = HQ_RES;
hqOffscreen.height = HQ_RES;
const hqOffCtx = hqOffscreen.getContext('2d');

const scene = new THREE.Scene();

// ---- Üç Gerçek Kamera ----
// 1) CM3 Geniş Kamera (Optik kafa altından tam 0,70 m mat + etrafındaki canlı 3B çimenler)
const camCM3 = new THREE.PerspectiveCamera(50, 1, 0.05, 25);
camCM3.position.set(0, HEAD_HEIGHT, 0.0001);
camCM3.lookAt(0, 0, 0);

// 2) 3B Serbest Saha Kamerası (Güneş paneli + kazık + optik kafa + mat + ufuk gökyüzü)
const camOrbit = new THREE.PerspectiveCamera(44, 1, 0.03, 45);
camOrbit.position.set(1.42, 1.12, 1.66);

const orbitControls = new OrbitControls(camOrbit, webglCanvas);
orbitControls.enableDamping = true;
orbitControls.dampingFactor = 0.07;
orbitControls.target.set(-0.08, 0.52, 0);
orbitControls.minDistance = 0.24;
orbitControls.maxDistance = 4.6;
orbitControls.maxPolarAngle = Math.PI * 0.482;
orbitControls.enabled = false;

// 3) HQ + 50 mm Koaksiyel Yakın Kamera (14 mm FOV makro lens)
const camHQ = new THREE.PerspectiveCamera(2.4, 1, 0.05, 6);
camHQ.position.set(0, HEAD_HEIGHT - 0.05, 0);
camHQ.lookAt(0, 0, 0);

// ---- Fotogerçekçi Çayır + 2K HDRI + 2K PBR + 28.400 GPU Çimen + KeneLazer Cihazı ----
const env = createPhotorealisticEnvironment(scene, renderer);

// ---- Post-Processing (UnrealBloomPass: 445 nm lazer ve durum ışığına gerçekçi optik parlama) ----
const composer = new EffectComposer(renderer);
const renderPass = new RenderPass(scene, camCM3);
const bloomPass = new UnrealBloomPass(
  new THREE.Vector2(viewportWrap.clientWidth || 800, viewportWrap.clientHeight || 600),
  0.42,   // strength (lazer & plazma için keskin ama abartısız)
  0.35,   // radius
  0.94    // threshold (yalnızca HDR parlak lazer / güneş yansıması parlasın)
);
const outputPass = new OutputPass();
composer.addPass(renderPass);
composer.addPass(bloomPass);
composer.addPass(outputPass);

// ============================================================================
// 2. 445 nm VOLÜMETRİK LAZER IŞINI + PLAZMA + TERMAL BUHAR + CO₂ BULUTU
// ============================================================================

const laserGroup = new THREE.Group();
const laserOrigin = new THREE.Vector3(0, HEAD_HEIGHT - 0.08, 0);

const beamOuter = new THREE.Mesh(
  new THREE.CylinderGeometry(0.010, 0.0045, 1, 16, 1, true),
  new THREE.MeshBasicMaterial({
    color: new THREE.Color(1.4, 2.2, 4.5), // HDR 445 nm mavi-mor (Bloom tetikler!)
    transparent: true,
    opacity: 0.55,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  })
);
const beamCore = new THREE.Mesh(
  new THREE.CylinderGeometry(0.0024, 0.0014, 1, 12, 1, true),
  new THREE.MeshBasicMaterial({
    color: new THREE.Color(3.5, 4.2, 5.5),
    transparent: true,
    opacity: 0.98,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  })
);
const impactGlow = new THREE.Mesh(
  new THREE.CircleGeometry(0.032, 28),
  new THREE.MeshBasicMaterial({
    color: new THREE.Color(1.6, 2.6, 5.0),
    transparent: true,
    opacity: 0.85,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  })
);
impactGlow.rotation.x = -Math.PI / 2;

const impactCore = new THREE.Mesh(
  new THREE.CircleGeometry(0.010, 20),
  new THREE.MeshBasicMaterial({
    color: new THREE.Color(4.5, 4.8, 5.5),
    transparent: true,
    opacity: 0.98,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  })
);
impactCore.rotation.x = -Math.PI / 2;

const laserPointLight = new THREE.PointLight(0x6698ff, 0, 0.85);
laserGroup.add(beamOuter, beamCore, impactGlow, impactCore, laserPointLight);
laserGroup.visible = false;
scene.add(laserGroup);

// Duman / termal buhar parçacıkları
const smokeParticles = [];
const smokeGeo = new THREE.SphereGeometry(0.0055, 8, 8);
function spawnSmoke(x, z) {
  for (let i = 0; i < 6; i++) {
    const mat = new THREE.MeshBasicMaterial({
      color: 0xdde7f5,
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
    });
    const m = new THREE.Mesh(smokeGeo, mat);
    m.position.set(x + (Math.random() - 0.5) * 0.007, getSurfaceY(x, z) + 0.006, z + (Math.random() - 0.5) * 0.007);
    scene.add(m);
    smokeParticles.push({
      mesh: m,
      vx: (Math.random() - 0.5) * 0.022,
      vy: 0.038 + Math.random() * 0.048,
      vz: (Math.random() - 0.5) * 0.022,
      age: 0,
      maxAge: 0.75 + Math.random() * 0.5,
    });
  }
}

// CO₂ nefes bulutu halkaları
const co2Puffs = [];
const puffGeo = new THREE.RingGeometry(0.014, 0.042, 32);
puffGeo.rotateX(-Math.PI / 2);
let co2PuffTimer = 0;

function updateCo2Puffs(dt) {
  if (state.co2On) {
    co2PuffTimer += dt;
    if (co2PuffTimer > 1.5) {
      co2PuffTimer = 0;
      const mat = new THREE.MeshBasicMaterial({
        color: 0x19e3c8,
        transparent: true,
        opacity: 0.08,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const m = new THREE.Mesh(puffGeo, mat);
      m.position.set(0, 0.0065, 0);
      scene.add(m);
      co2Puffs.push({ mesh: m, age: 0, maxAge: 3.6 });
    }
  }
  for (let i = co2Puffs.length - 1; i >= 0; i--) {
    const p = co2Puffs[i];
    p.age += dt;
    const u = p.age / p.maxAge;
    const sc = 1 + u * 11;
    p.mesh.scale.set(sc, 1, sc);
    p.mesh.material.opacity = (1 - u) * 0.07;
    if (p.age >= p.maxAge) {
      scene.remove(p.mesh);
      p.mesh.material.dispose();
      co2Puffs.splice(i, 1);
    }
  }
}

// ============================================================================
// 3. 3B EKLEMLİ & GERÇEK DOKULU CANLI VARLIKLARI
// ============================================================================

function getSurfaceY(x, z) {
  const base = getTerrainHeight(x, z);
  if (state.surface === 'mat' && Math.abs(x) <= MAT_HALF && Math.abs(z) <= MAT_HALF) {
    return base + getMatHeight(x, z) + 0.0002;
  }
  return base + 0.0025;
}

function spawnSpecimen(spec, fromEdge = true) {
  if (!spec) return null;

  let x, z, ang;
  if (fromEdge) {
    const side = Math.floor(Math.random() * 4);
    const edge = 0.36 + Math.random() * 0.09;
    const along = (Math.random() * 2 - 1) * 0.28;
    if (side === 0) { x = -edge; z = along; }
    else if (side === 1) { x = edge; z = along; }
    else if (side === 2) { x = along; z = -edge; }
    else { x = along; z = edge; }
    const targetX = (Math.random() - 0.5) * 0.24;
    const targetZ = (Math.random() - 0.5) * 0.24;
    ang = Math.atan2(targetX - x, targetZ - z);
  } else {
    x = (Math.random() - 0.5) * 0.46;
    z = (Math.random() - 0.5) * 0.46;
    ang = Math.random() * Math.PI * 2;
  }

  const rig = createCreatureRig(spec);
  const entity = {
    id: nextEntityId++,
    spec,
    rig,
    group: rig.root,
    bodyMesh: rig.hitMesh,
    x,
    z,
    ang,
    sizeVar: 0.88 + Math.random() * 0.24,   // bireyler arası doğal boy farkı
    speedM: ((spec.speed_mm_s || 6.0) / 1000.0) * 3.8,
    state: 'new',
    aiResult: null,
    age: 0,
  };
  initBehaviorState(entity);

  updateEntityScale(entity);
  rig.root.position.set(x, getSurfaceY(x, z), z);
  rig.root.rotation.y = ang + Math.PI;
  scene.add(rig.root);
  entities.push(entity);

  if (entities.length > 22) {
    const oldIdx = entities.findIndex(e => e !== activeTarget && e.state !== 'new');
    if (oldIdx >= 0) {
      const [removed] = entities.splice(oldIdx, 1);
      scene.remove(removed.group);
      removed.rig.dispose?.();
    }
  }
  updateActiveCount();
  return entity;
}

function updateEntityScale(e) {
  const worldSize = (e.spec.size_mm / 1000.0) * state.scaleBoost * 2.45 * (e.sizeVar || 1);
  e.worldSize = worldSize;
  e.group.scale.set(worldSize, worldSize, worldSize);
}

function spawnWave(n = 4) {
  const pool = catalog.filter(s => enabledSpecIds.has(s.id));
  const usePool = pool.length > 0 ? pool : catalog;
  if (!usePool.length) return;
  for (let i = 0; i < n; i++) {
    const spec = usePool[Math.floor(Math.random() * usePool.length)];
    spawnSpecimen(spec, i > 1);
  }
  addLog(`+${n} yeni gerçek örnek sahaya bırakıldı`, 'skip');
}

// ============================================================================
// 4. GERÇEK KOAKSİYEL HQ 50 mm KAMERA YAKALAMA + PYTORCH RESNET18 ÇAĞRISI
// ============================================================================

function renderHQCameraForTarget(target) {
  if (!target) return null;

  const desiredSpan = Math.max(0.016, target.worldSize * 1.55);
  const dist = HEAD_HEIGHT - 0.06;
  const fovRad = 2 * Math.atan((desiredSpan / 2) / dist);
  camHQ.fov = THREE.MathUtils.clamp(THREE.MathUtils.radToDeg(fovRad), 0.85, 8.5);
  camHQ.aspect = 1.0;
  camHQ.updateProjectionMatrix();

  camHQ.position.set(target.x * 0.22, dist, target.z * 0.22);
  camHQ.lookAt(target.x, getSurfaceY(target.x, target.z) + 0.002, target.z);

  const prevCone = env.safetyCone.visible;
  const prevLaser = laserGroup.visible;
  const prevHw = env.hardwareGroup.visible;
  env.safetyCone.visible = false;
  env.hardwareGroup.visible = false;
  laserGroup.visible = false;

  renderer.setRenderTarget(hqRenderTarget);
  renderer.render(scene, camHQ);
  renderer.readRenderTargetPixels(hqRenderTarget, 0, 0, HQ_RES, HQ_RES, hqPixelBuffer);
  renderer.setRenderTarget(null);

  env.safetyCone.visible = prevCone;
  env.hardwareGroup.visible = prevHw;
  laserGroup.visible = prevLaser;

  const imgData = hqOffCtx.createImageData(HQ_RES, HQ_RES);
  for (let y = 0; y < HQ_RES; y++) {
    const srcRow = (HQ_RES - 1 - y) * HQ_RES * 4;
    const dstRow = y * HQ_RES * 4;
    imgData.data.set(hqPixelBuffer.subarray(srcRow, srcRow + HQ_RES * 4), dstRow);
  }
  hqOffCtx.putImageData(imgData, 0, 0);

  hqCtx.save();
  hqCtx.clearRect(0, 0, HQ_RES, HQ_RES);
  if (state.blurLevel > 0) {
    hqCtx.filter = `blur(${(state.blurLevel * 5.0).toFixed(1)}px)`;
  }
  hqCtx.drawImage(hqOffscreen, 0, 0);
  hqCtx.restore();

  if (state.blurLevel > 0.05) {
    const id = hqCtx.getImageData(0, 0, HQ_RES, HQ_RES);
    const d = id.data;
    const noiseAmp = state.blurLevel * 34;
    for (let i = 0; i < d.length; i += 4) {
      const n = (Math.random() - 0.5) * noiseAmp;
      d[i] = Math.min(255, Math.max(0, d[i] + n));
      d[i + 1] = Math.min(255, Math.max(0, d[i + 1] + n));
      d[i + 2] = Math.min(255, Math.max(0, d[i + 2] + n));
    }
    hqCtx.putImageData(id, 0, 0);
  }

  // Lazer atışı sırasında büyük HQ monitörde gerçekçi 445 nm plazma parlaması göster
  if (chainStage === 'fire' && activeTarget && activeTarget.id === target.id) {
    const g = hqCtx.createRadialGradient(HQ_RES / 2, HQ_RES / 2, 4, HQ_RES / 2, HQ_RES / 2, HQ_RES * 0.34);
    g.addColorStop(0, 'rgba(255, 255, 255, 0.85)');
    g.addColorStop(0.28, 'rgba(110, 165, 255, 0.52)');
    g.addColorStop(1, 'rgba(90, 110, 255, 0)');
    hqCtx.fillStyle = g;
    hqCtx.fillRect(0, 0, HQ_RES, HQ_RES);
  }

  return hqCanvas.toDataURL('image/jpeg', 0.90);
}

async function runRealAIInference(target) {
  if (inferInFlight || !target) return;
  inferInFlight = true;
  const dataUrl = renderHQCameraForTarget(target);

  try {
    const resp = await fetch('/api/analyze-crop', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        image_b64: dataUrl,
        t_high: state.tHigh,
        include_visuals: true,
      }),
    });
    const data = await resp.json();
    if (!activeTarget || activeTarget.id !== target.id) {
      inferInFlight = false;
      return;
    }

    if (data.status === 'success') {
      currentAIResult = data;
      currentVisuals = data.visualizations || null;
      target.aiResult = data;
      updateAIPanel(data, target);
      applyActiveFilterImage();

      const locked = isRadarLocked();
      if (data.should_fire) {
        if (locked) {
          addLog(`RADAR KİLİDİ! ${target.spec.name} doğrulandı ama ateş engellendi`, 'warn');
          releaseTarget('new');
        } else if (state.autoFire) {
          beginLaserFiring(target);
        } else {
          chainStage = 'confirm';
          showManualFireBar(target, data);
        }
      } else {
        finishNonFireTarget(target, data);
      }
    } else {
      addLog(`AI hatası: ${data.error || 'bilinmiyor'}`, 'warn');
      releaseTarget('spared');
    }
  } catch (err) {
    addLog(`Sunucu bağlantı hatası: ${err.message}`, 'warn');
    releaseTarget('new');
  } finally {
    inferInFlight = false;
  }
}

function beginLaserFiring(target) {
  chainStage = 'fire';
  stageTimer = 0;
  const basePulses = Math.max(1, target.spec.pulses_required || 4);
  const scaledPulses = Math.max(1, Math.round(basePulses * (2.0 / state.laserPowerW)));
  pulseTarget = Math.min(26, scaledPulses);
  pulseDone = 0;
  pulseAccum = 0;
  targetTempC = 25.0;
  hideManualFireBar();
}

function finishNonFireTarget(target, data) {
  chainStage = 'spared';
  stageTimer = 0;
  const isActuallyTick = target.spec.category === 'tick';
  const kenePct = data.diagnosis.class_probabilities.kene;
  if (isActuallyTick) {
    target.state = 'missed';
    metrics.fn++;
    addLog(`KAÇIRILDI (FN): ${target.spec.name} → AI: ${data.diagnosis.label} (kene %${kenePct})`, 'miss');
  } else {
    target.state = 'spared';
    metrics.tn++;
    addLog(`KORUNDU (TN): ${target.spec.name} → AI: ${data.diagnosis.label} (kene %${kenePct}) · Ateş yok`, 'skip');
  }
  updateKPIs();
}

function finishFiredTarget(target) {
  target.state = 'dead';
  target.deathCurl = 1.0;
  for (const m of target.rig.tintMaterials) {
    if (m.color) m.color.multiplyScalar(0.45);
    if (m.emissive) m.emissive.setHex(0x000000);
    if ('clearcoat' in m) m.clearcoat = 0.05;
  }
  spawnSmoke(target.x, target.z);

  const isActuallyTick = target.spec.category === 'tick';
  const kenePct = currentAIResult ? currentAIResult.diagnosis.class_probabilities.kene : 0;
  metrics.pulses += pulseTarget;
  if (isActuallyTick) {
    metrics.tp++;
    addLog(`VURULDU (TP): ${target.spec.name} · Kene %${kenePct} · ${pulseTarget} darbe (70°C)`, 'hit');
  } else {
    metrics.fp++;
    addLog(`YANLIŞ ATIŞ (FP): ${target.spec.name} · Kene %${kenePct} · ${pulseTarget} darbe!`, 'warn');
  }
  updateKPIs();
  laserGroup.visible = false;
  activeTarget = null;
  chainStage = 'idle';
  stageTimer = 0;
}

function releaseTarget(nextState) {
  if (activeTarget) activeTarget.state = nextState;
  activeTarget = null;
  chainStage = 'idle';
  stageTimer = 0;
  laserGroup.visible = false;
  hideManualFireBar();
}

// ============================================================================
// 5. LAZER IŞINI & SİMÜLASYON ADIMI
// ============================================================================

function isRadarLocked() {
  return performance.now() / 1000 < state.radarLockUntil;
}

function updateLaserVisual(target, intensity) {
  if (!target || intensity <= 0.01) {
    laserGroup.visible = false;
    return;
  }
  laserGroup.visible = true;
  const hitPos = new THREE.Vector3(target.x, getSurfaceY(target.x, target.z) + 0.002, target.z);
  const dir = new THREE.Vector3().subVectors(hitPos, laserOrigin);
  const len = dir.length();
  const mid = new THREE.Vector3().addVectors(laserOrigin, hitPos).multiplyScalar(0.5);
  const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());

  beamOuter.position.copy(mid);
  beamOuter.quaternion.copy(quat);
  beamOuter.scale.set(0.8 + intensity * 0.65, len, 0.8 + intensity * 0.65);
  beamOuter.material.opacity = 0.58 * intensity;

  beamCore.position.copy(mid);
  beamCore.quaternion.copy(quat);
  beamCore.scale.set(1, len, 1);
  beamCore.material.opacity = 0.98 * intensity;

  impactGlow.position.set(hitPos.x, hitPos.y + 0.002, hitPos.z);
  impactGlow.scale.setScalar(0.75 + intensity * 0.85);
  impactGlow.material.opacity = 0.88 * intensity;

  impactCore.position.set(hitPos.x, hitPos.y + 0.003, hitPos.z);
  impactCore.material.opacity = 0.98 * intensity;

  laserPointLight.position.set(hitPos.x, hitPos.y + 0.035, hitPos.z);
  laserPointLight.intensity = 4.2 * intensity;
}

function stepSimulation(rawDt) {
  const dt = rawDt * state.simSpeed;
  state.simTime += dt;
  const locked = isRadarLocked();

  if (state.randomFlow) {
    spawnTimer += dt;
    const aliveNew = entities.filter(e => e.state === 'new').length;
    if (spawnTimer >= state.spawnInterval && aliveNew < 7) {
      spawnTimer = 0;
      const pool = catalog.filter(s => enabledSpecIds.has(s.id));
      const usePool = pool.length ? pool : catalog;
      if (usePool.length) {
        const spec = usePool[Math.floor(Math.random() * usePool.length)];
        spawnSpecimen(spec, true);
      }
    }
  }

  for (const e of entities) {
    e.age += dt;
    const isAct = activeTarget && activeTarget.id === e.id;
    const isScanning = isAct && chainStage !== 'idle' && chainStage !== 'fire';
    const isFiring = isAct && chainStage === 'fire';
    stepCreatureBiology(e, dt, state.simTime, state.co2On, isScanning, isFiring, getSurfaceY);
  }

  for (let i = smokeParticles.length - 1; i >= 0; i--) {
    const s = smokeParticles[i];
    s.age += dt;
    s.mesh.position.x += s.vx * dt;
    s.mesh.position.y += s.vy * dt;
    s.mesh.position.z += s.vz * dt;
    const u = s.age / s.maxAge;
    s.mesh.scale.setScalar(1 + u * 2.8);
    s.mesh.material.opacity = (1 - u) * 0.42;
    if (s.age >= s.maxAge) {
      scene.remove(s.mesh);
      s.mesh.material.dispose();
      smokeParticles.splice(i, 1);
    }
  }

  updateCo2Puffs(dt);

  if (!activeTarget) {
    const cand = entities.find(
      e => e.state === 'new' && Math.abs(e.x) <= MAT_HALF - 0.015 && Math.abs(e.z) <= MAT_HALF - 0.015
    );
    if (cand) lockOntoTarget(cand);
  } else {
    if (Math.abs(activeTarget.x) > MAT_HALF + 0.04 || Math.abs(activeTarget.z) > MAT_HALF + 0.04) {
      releaseTarget('new');
    } else {
      galvo.x = activeTarget.x;
      galvo.z = activeTarget.z;
      stageTimer += dt;

      if (chainStage === 'galvo') {
        if (stageTimer >= 0.36) {
          chainStage = 'capture';
          stageTimer = 0;
        }
      } else if (chainStage === 'capture') {
        renderHQCameraForTarget(activeTarget);
        if (stageTimer >= 0.34) {
          chainStage = 'infer';
          stageTimer = 0;
          runRealAIInference(activeTarget);
        }
      } else if (chainStage === 'infer' || chainStage === 'confirm') {
        renderHQCameraForTarget(activeTarget);
      } else if (chainStage === 'fire') {
        if (locked) {
          addLog('24 GHz RADAR: Atış ortasında GP2 ENABLE kesildi!', 'warn');
          releaseTarget('new');
        } else {
          const visualPulseSec = Math.max(0.055, Math.min(0.14, 1.15 / Math.max(1, pulseTarget)));
          pulseAccum += dt;
          if (pulseAccum >= visualPulseSec) {
            pulseAccum -= visualPulseSec;
            pulseDone = Math.min(pulseTarget, pulseDone + 1);
            targetTempC = 25.0 + (pulseDone / pulseTarget) * 48.0;
            if (pulseDone % 3 === 1) spawnSmoke(activeTarget.x, activeTarget.z);
          }
          const pulseWave = Math.sin((pulseAccum / visualPulseSec) * Math.PI);
          updateLaserVisual(activeTarget, 0.48 + 0.52 * pulseWave);
          const heatRatio = Math.min(1, pulseDone / Math.max(1, pulseTarget));
          for (const m of activeTarget.rig.tintMaterials) {
            if (m.emissive) m.emissive.setRGB(heatRatio * 0.9, heatRatio * 0.24, heatRatio * 0.05);
          }
          renderHQCameraForTarget(activeTarget);

          if (pulseDone >= pulseTarget) {
            finishFiredTarget(activeTarget);
          }
        }
      } else if (chainStage === 'spared') {
        if (stageTimer >= 0.62) {
          activeTarget = null;
          chainStage = 'idle';
          stageTimer = 0;
        }
      }
    }
  }

  galvo.curX += (galvo.x - galvo.curX) * Math.min(1, dt * 16);
  galvo.curZ += (galvo.z - galvo.curZ) * Math.min(1, dt * 16);

  // Tepe durum ışığı HDR parlama rengi
  if (locked) {
    env.beaconMat.color.setHex(0xff4f6d);
    env.beaconMat.emissive.setHex(0xff3858);
    env.beaconMat.emissiveIntensity = 2.0 + Math.sin(performance.now() * 0.02) * 1.4;
  } else if (chainStage === 'fire') {
    env.beaconMat.color.setHex(0xff4f6d);
    env.beaconMat.emissive.setHex(0xff3858);
    env.beaconMat.emissiveIntensity = 3.2;
  } else if (activeTarget) {
    env.beaconMat.color.setHex(0xffb627);
    env.beaconMat.emissive.setHex(0xffa414);
    env.beaconMat.emissiveIntensity = 2.2;
  } else {
    env.beaconMat.color.setHex(0x19e3c8);
    env.beaconMat.emissive.setHex(0x19e3c8);
    env.beaconMat.emissiveIntensity = 1.4;
  }
}

function lockOntoTarget(entity) {
  activeTarget = entity;
  entity.state = 'scanning';
  chainStage = 'galvo';
  stageTimer = 0;
  currentAIResult = null;
  pulseDone = 0;
  pulseTarget = Math.max(1, entity.spec.pulses_required || 0);
  targetTempC = 25.0;
  document.getElementById('verdictLabel').textContent = 'Galvo & HQ odaklanıyor…';
  document.getElementById('verdictLabel').style.color = '#8F84FF';
  document.getElementById('genusTxt').textContent = `Gerçek: ${entity.spec.name}`;
  document.getElementById('hqSpeciesOverlay').textContent = entity.spec.name;
  document.getElementById('hqGenusOverlay').textContent = 'Analiz ediliyor…';
  const badge = document.getElementById('hqBadgeOverlay');
  badge.className = 'hq-chip';
  badge.textContent = 'ODAKLANIYOR';
  const box = document.getElementById('hqFrameBox');
  box.className = 'hq-frame';
}

// ============================================================================
// 6. 2B OPTİK HUD OVERLAY
// ============================================================================

function getActiveCamera() {
  if (state.camMode === 'orbit') return camOrbit;
  if (state.camMode === 'hq') return camHQ;
  return camCM3;
}

function projectToScreen(vec3, cam, w, h) {
  const v = vec3.clone().project(cam);
  if (v.z > 1) return null;
  return {
    x: (v.x * 0.5 + 0.5) * w,
    y: (-v.y * 0.5 + 0.5) * h,
  };
}

function drawHudOverlay() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = viewportWrap.clientWidth;
  const h = viewportWrap.clientHeight;
  if (hudCanvas.width !== Math.round(w * dpr) || hudCanvas.height !== Math.round(h * dpr)) {
    hudCanvas.width = Math.round(w * dpr);
    hudCanvas.height = Math.round(h * dpr);
  }
  hudCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  hudCtx.clearRect(0, 0, w, h);

  const cam = getActiveCamera();
  const locked = isRadarLocked();

  if (state.showHud && state.camMode === 'cm3') {
    const corners = [
      new THREE.Vector3(-MAT_HALF, 0.008, -MAT_HALF),
      new THREE.Vector3(MAT_HALF, 0.008, -MAT_HALF),
      new THREE.Vector3(MAT_HALF, 0.008, MAT_HALF),
      new THREE.Vector3(-MAT_HALF, 0.008, MAT_HALF),
    ].map(c => projectToScreen(c, cam, w, h));

    if (corners.every(Boolean)) {
      hudCtx.save();
      hudCtx.strokeStyle = locked ? 'rgba(255,79,109,0.9)' : 'rgba(25,227,200,0.68)';
      hudCtx.lineWidth = locked ? 2.5 : 1.5;
      hudCtx.setLineDash([7, 6]);
      hudCtx.beginPath();
      hudCtx.moveTo(corners[0].x, corners[0].y);
      for (let i = 1; i < 4; i++) hudCtx.lineTo(corners[i].x, corners[i].y);
      hudCtx.closePath();
      hudCtx.stroke();
      hudCtx.setLineDash([]);

      hudCtx.font = "600 10.5px 'IBM Plex Mono', monospace";
      hudCtx.fillStyle = 'rgba(10, 16, 36, 0.72)';
      hudCtx.fillRect(corners[0].x + 2, corners[0].y - 19, 274, 15);
      hudCtx.fillStyle = '#19E3C8';
      hudCtx.fillText('±19,3° AKTİF LAZER BÖLGESİ (700 × 700 mm)', corners[0].x + 7, corners[0].y - 8);

      const center = projectToScreen(new THREE.Vector3(0, 0.008, 0), cam, w, h);
      if (center) {
        hudCtx.strokeStyle = 'rgba(143,132,255,0.52)';
        hudCtx.lineWidth = 1.2;
        hudCtx.beginPath();
        hudCtx.moveTo(center.x - 14, center.y); hudCtx.lineTo(center.x + 14, center.y);
        hudCtx.moveTo(center.x, center.y - 14); hudCtx.lineTo(center.x, center.y + 14);
        hudCtx.stroke();
      }
      hudCtx.restore();
    }
  }

  if (state.showHud && state.camMode !== 'hq') {
    for (const e of entities) {
      const p = projectToScreen(new THREE.Vector3(e.x, getSurfaceY(e.x, e.z) + 0.006, e.z), cam, w, h);
      if (!p || p.x < -40 || p.x > w + 40 || p.y < -40 || p.y > h + 40) continue;

      const isAct = activeTarget && activeTarget.id === e.id;
      const boxR = Math.max(15, Math.min(34, e.worldSize * 500));

      let col = 'rgba(143, 132, 255, 0.75)';
      let tag = `#${e.id} ADAY`;
      if (e.state === 'dead') {
        col = '#FF4F6D';
        tag = 'VURULDU';
      } else if (e.state === 'spared') {
        col = '#19E3C8';
        tag = 'ATEŞ YOK';
      } else if (e.state === 'missed') {
        col = '#FFB627';
        tag = 'KAÇIRILDI';
      } else if (isAct) {
        col = chainStage === 'fire' ? '#FF4F6D' : '#8F84FF';
        tag = chainStage === 'fire' ? `ATIŞ ${pulseDone}/${pulseTarget}` : `#${e.id} ANALİZ`;
      }

      hudCtx.save();
      hudCtx.strokeStyle = col;
      hudCtx.lineWidth = isAct ? 2.2 : 1.4;
      const cLen = 7;
      hudCtx.beginPath();
      hudCtx.moveTo(p.x - boxR, p.y - boxR + cLen); hudCtx.lineTo(p.x - boxR, p.y - boxR); hudCtx.lineTo(p.x - boxR + cLen, p.y - boxR);
      hudCtx.moveTo(p.x + boxR - cLen, p.y - boxR); hudCtx.lineTo(p.x + boxR, p.y - boxR); hudCtx.lineTo(p.x + boxR, p.y - boxR + cLen);
      hudCtx.moveTo(p.x - boxR, p.y + boxR - cLen); hudCtx.lineTo(p.x - boxR, p.y + boxR); hudCtx.lineTo(p.x - boxR + cLen, p.y + boxR);
      hudCtx.moveTo(p.x + boxR - cLen, p.y + boxR); hudCtx.lineTo(p.x + boxR, p.y + boxR); hudCtx.lineTo(p.x + boxR, p.y + boxR - cLen);
      hudCtx.stroke();

      if (isAct) {
        hudCtx.strokeStyle = chainStage === 'fire' ? 'rgba(255,79,109,0.6)' : 'rgba(143,132,255,0.5)';
        hudCtx.setLineDash([4, 4]);
        hudCtx.beginPath();
        hudCtx.arc(p.x, p.y, boxR + 7, 0, Math.PI * 2);
        hudCtx.stroke();
        hudCtx.setLineDash([]);
      }

      hudCtx.font = "600 10px 'IBM Plex Mono', monospace";
      const tw = hudCtx.measureText(tag).width + 10;
      hudCtx.fillStyle = e.state === 'dead'
        ? 'rgba(255, 79, 109, 0.92)'
        : isAct
          ? 'rgba(106, 92, 255, 0.92)'
          : 'rgba(9, 14, 34, 0.86)';
      hudCtx.fillRect(p.x - tw / 2, p.y - boxR - 17, tw, 14);
      hudCtx.fillStyle = '#fff';
      hudCtx.textAlign = 'center';
      hudCtx.fillText(tag, p.x, p.y - boxR - 7);
      hudCtx.restore();
    }
  }

  if (state.camMode === 'hq') {
    hudCtx.save();
    hudCtx.strokeStyle = chainStage === 'fire' ? 'rgba(255,79,109,0.85)' : 'rgba(25,227,200,0.7)';
    hudCtx.lineWidth = 1.6;
    hudCtx.beginPath();
    hudCtx.arc(w / 2, h / 2, Math.min(w, h) * 0.24, 0, Math.PI * 2);
    hudCtx.stroke();
    hudCtx.beginPath();
    hudCtx.moveTo(w / 2 - 42, h / 2); hudCtx.lineTo(w / 2 + 42, h / 2);
    hudCtx.moveTo(w / 2, h / 2 - 42); hudCtx.lineTo(w / 2, h / 2 + 42);
    hudCtx.stroke();
    hudCtx.restore();
  }

  if (locked) {
    const rem = Math.max(0, state.radarLockUntil - performance.now() / 1000).toFixed(1);
    hudCtx.save();
    hudCtx.fillStyle = 'rgba(255, 79, 109, 0.16)';
    hudCtx.fillRect(0, 0, w, h);
    hudCtx.strokeStyle = '#FF4F6D';
    hudCtx.lineWidth = 4;
    hudCtx.strokeRect(2, 2, w - 4, h - 4);

    const bw = 420, bh = 58;
    hudCtx.fillStyle = 'rgba(10, 14, 34, 0.94)';
    hudCtx.fillRect(w / 2 - bw / 2, h / 2 - bh / 2, bw, bh);
    hudCtx.strokeStyle = '#FF4F6D';
    hudCtx.lineWidth = 2;
    hudCtx.strokeRect(w / 2 - bw / 2, h / 2 - bh / 2, bw, bh);
    hudCtx.fillStyle = '#FF7A92';
    hudCtx.font = "700 14px 'IBM Plex Mono', monospace";
    hudCtx.textAlign = 'center';
    hudCtx.fillText(`24 GHz RADAR · CANLI ALGILANDI (${rem} s)`, w / 2, h / 2 - 2);
    hudCtx.fillStyle = '#DCE2FF';
    hudCtx.font = "500 11px 'IBM Plex Mono', monospace";
    hudCtx.fillText('RP2040 GP2 ENABLE = LOW · LAZER BESLEMESİ FİZİKSEL OLARAK KESİK', w / 2, h / 2 + 16);
    hudCtx.restore();
  }
}

// ============================================================================
// 7. ARAYÜZ TELEMETRİ GÜNCELLEMELERİ & OLAY DİNLEYİCİLERİ
// ============================================================================

function updateAIPanel(data, target) {
  const diag = data.diagnosis;
  const probs = diag.class_probabilities;

  document.getElementById('inferMsTxt').textContent = `${data.inference_ms.toFixed(1)} ms · ${data.device.toUpperCase()}`;
  const mx = Math.round(target.x * 1000);
  const mz = Math.round(target.z * 1000);
  document.getElementById('targetMetaTxt').textContent = `HEDEF #${target.id} · X:${mx}mm Z:${mz}mm`;

  const vEl = document.getElementById('verdictLabel');
  vEl.textContent = data.should_fire
    ? `KENE DOĞRULANDI (%${probs.kene})`
    : `${diag.label} (%${diag.confidence})`;
  vEl.style.color = data.should_fire
    ? '#FF4F6D'
    : diag.badge_color === 'warning'
      ? '#FFB627'
      : '#19E3C8';

  const gStr = diag.genus ? `${diag.genus} (%${diag.genus_confidence})` : '—';
  document.getElementById('genusTxt').textContent = `Gerçek: ${target.spec.name}`;

  // Büyük HQ Monitör üstü canlı rozet ve tür bilgisi
  document.getElementById('hqSpeciesOverlay').textContent = target.spec.name;
  document.getElementById('hqGenusOverlay').textContent = diag.genus
    ? `AI Cins: ${gStr}`
    : `${target.spec.size_mm} mm · ${data.should_fire ? `${pulseTarget} darbe` : 'ATEŞ YOK'}`;

  const badge = document.getElementById('hqBadgeOverlay');
  const box = document.getElementById('hqFrameBox');
  if (data.should_fire) {
    badge.className = 'hq-chip danger';
    badge.textContent = `KENE %${probs.kene} · ATEŞ`;
    box.className = 'hq-frame is-tick';
  } else if (diag.badge_color === 'warning') {
    badge.className = 'hq-chip warn';
    badge.textContent = `${diag.label} · KORUNDU`;
    box.className = 'hq-frame is-warn';
  } else {
    badge.className = 'hq-chip safe';
    badge.textContent = `${diag.label} · ATEŞ YOK`;
    box.className = 'hq-frame is-safe';
  }

  document.getElementById('barKene').style.width = `${probs.kene}%`;
  document.getElementById('valKene').textContent = `${probs.kene}%`;
  document.getElementById('barMite').style.width = `${probs.mite}%`;
  document.getElementById('valMite').textContent = `${probs.mite}%`;
  document.getElementById('barBug').style.width = `${probs.diger_bocek}%`;
  document.getElementById('valBug').textContent = `${probs.diger_bocek}%`;
  document.getElementById('barUnrel').style.width = `${probs.alakasiz}%`;
  document.getElementById('valUnrel').textContent = `${probs.alakasiz}%`;

  if (data.morphology) {
    document.getElementById('mContours').textContent = data.morphology.contour_count;
    document.getElementById('mAspect').textContent = data.morphology.aspect_ratio;
    document.getElementById('mCirc').textContent = data.morphology.circularity;
  }
}

function applyActiveFilterImage() {
  if (state.activeFilter === 'rgb' || !currentVisuals) {
    hqFilterImg.style.display = 'none';
    return;
  }
  const map = {
    hog: currentVisuals.hog_b64,
    edges: currentVisuals.edges_b64,
    contour: currentVisuals.contour_b64,
    gray: currentVisuals.grayscale_b64,
  };
  if (map[state.activeFilter]) {
    hqFilterImg.src = map[state.activeFilter];
    hqFilterImg.style.display = 'block';
  }
}

function updateLiveHUDText() {
  const locked = isRadarLocked();
  const statusPill = document.getElementById('hudStatusPill');
  const statusTxt = document.getElementById('hudStatusText');
  const radarBtn = document.getElementById('btnRadar');

  statusPill.classList.toggle('lock', locked);
  radarBtn.classList.toggle('on', locked);

  if (locked) {
    statusTxt.textContent = '24 GHz RADAR KİLİDİ AKTİF · LAZER BESLEMESİ KESİK';
  } else if (state.camMode === 'cm3') {
    statusTxt.textContent = `CM3 GENİŞ KAMERA · 1,0 m · 30 FPS · ${state.surface === 'mat' ? '0,70 × 0,70 m MAT' : 'DOĞAL ZEMİN'}`;
  } else if (state.camMode === 'orbit') {
    statusTxt.textContent = '3B SAHA GÖRÜNÜMÜ (2K HDRI + PBR) · SÜRÜKLE: DÖNDÜR · TEKERLEK: YAKINLAŞ';
  } else {
    statusTxt.textContent = 'HQ + 50 mm KOAKSİYEL YAKIN KAMERA · 14 mm FOV · 0,031 mm/px';
  }

  const degX = THREE.MathUtils.radToDeg(Math.atan(galvo.curX / HEAD_HEIGHT));
  const degZ = THREE.MathUtils.radToDeg(Math.atan(galvo.curZ / HEAD_HEIGHT));
  document.getElementById('hudGalvoPill').textContent =
    `GALVO X: ${degX >= 0 ? '+' : ''}${degX.toFixed(1)}° · Y: ${degZ >= 0 ? '+' : ''}${degZ.toFixed(1)}° · ±${MAX_SOFT_DEG}°`;

  const stageIdx = chainStage === 'idle' ? 0
    : chainStage === 'galvo' ? 1
    : chainStage === 'capture' ? 2
    : (chainStage === 'infer' || chainStage === 'confirm') ? 3
    : 4;

  for (let i = 0; i < 5; i++) {
    const el = document.getElementById('st' + i);
    el.className = 'pill';
    if (i === stageIdx && activeTarget) {
      if (i === 4 && chainStage === 'fire') el.classList.add('fire');
      else if (i === 4 && chainStage === 'spared') el.classList.add('safe');
      else el.classList.add('on');
    }
  }

  const heatPct = Math.min(100, Math.max(0, ((targetTempC - 25.0) / 48.0) * 100));
  document.getElementById('thermalFill').style.width = `${heatPct}%`;
  document.getElementById('thermalTxt').textContent =
    `${targetTempC.toFixed(1).replace('.', ',')} °C · ${pulseDone} / ${pulseTarget} darbe`;
  document.getElementById('pulseMetaTxt').textContent =
    `${(state.laserPowerW * 0.05).toFixed(2).replace('.', ',')} J / darbe (50 ms)`;
}

function updateKPIs() {
  document.getElementById('kpiTP').textContent = metrics.tp;
  document.getElementById('kpiFN').textContent = metrics.fn;
  document.getElementById('kpiTN').textContent = metrics.tn;
  document.getElementById('kpiFP').textContent = metrics.fp;
  document.getElementById('totalPulsesTxt').textContent = `${metrics.pulses} darbe`;

  const total = metrics.tp + metrics.fn + metrics.tn + metrics.fp;
  if (total > 0) {
    const acc = (((metrics.tp + metrics.tn) / total) * 100).toFixed(1);
    document.getElementById('accPctTxt').textContent = `Doğruluk: %${acc}`;
  } else {
    document.getElementById('accPctTxt').textContent = 'Doğruluk: —';
  }
}

function updateActiveCount() {
  const alive = entities.filter(e => e.state !== 'dead').length;
  document.getElementById('activeCountTxt').textContent = `${alive} canlı sahada`;
}

function addLog(text, cls = 'skip') {
  eventLogs.unshift({ t: `${state.simTime.toFixed(1)}s`, text, cls });
  if (eventLogs.length > 30) eventLogs.pop();
  document.getElementById('logList').innerHTML = eventLogs
    .map(l => `<div class="log-item ${l.cls}"><span>${l.t}</span><span>${l.text}</span></div>`)
    .join('');
}

function showManualFireBar(target, data) {
  const bar = document.getElementById('manualFireBar');
  document.getElementById('manualFireTxt').textContent =
    `KENE (%${data.diagnosis.class_probabilities.kene}) · ${target.spec.name} · ATEŞ ONAYI?`;
  bar.classList.add('show');
}
function hideManualFireBar() {
  document.getElementById('manualFireBar').classList.remove('show');
}

function renderSpecimenList() {
  const wrap = document.getElementById('specimenList');
  const filtered = catalog.filter(item => {
    if (state.specFilterCat === 'all') return true;
    if (state.specFilterCat === 'tick') return item.category === 'tick';
    return item.category !== 'tick';
  });

  wrap.innerHTML = '';
  for (const item of filtered) {
    const row = document.createElement('div');
    row.className = `spec-row ${item.category}`;

    const chk = document.createElement('input');
    chk.type = 'checkbox';
    chk.checked = enabledSpecIds.has(item.id);
    chk.title = 'Rastgele akış havuzuna dahil et';
    chk.addEventListener('change', () => {
      if (chk.checked) enabledSpecIds.add(item.id);
      else enabledSpecIds.delete(item.id);
    });

    const img = document.createElement('img');
    img.className = 'spec-thumb';
    img.src = item.sprite_url;
    img.alt = item.name;
    const thumb = document.createElement('button');
    thumb.type = 'button';
    thumb.className = 'spec-thumb-btn';
    thumb.title = `${item.name}: 3B incele`;
    thumb.appendChild(img);
    thumb.addEventListener('click', () => viewer.open(item.id));

    const meta = document.createElement('div');
    meta.className = 'spec-meta';
    const pulseBadge = item.pulses_required > 0 ? `${item.pulses_required} darbe` : 'ATEŞ YOK';
    meta.innerHTML = `<div class="spec-name">${item.name}</div><div class="spec-sub">${item.size_mm} mm · ${pulseBadge}</div>`;

    const btn = document.createElement('button');
    btn.className = 'spec-spawn-btn';
    btn.textContent = '+ Gönder';
    btn.addEventListener('click', () => {
      const e = spawnSpecimen(item, false);
      if (e) addLog(`Manuel eklendi: ${item.name} (${item.size_mm} mm)`, 'skip');
    });

    row.append(chk, thumb, meta, btn);
    wrap.appendChild(row);
  }
}

// ---- 3B Örnek İnceleme Bölümü (açıkken saha simülasyonu bekler) ----
const viewer = createSpecimenViewer({
  getCatalog: () => catalog,
  onSpawn: (spec) => {
    if (spawnSpecimen(spec, false)) addLog(`Manuel eklendi: ${spec.name} (${spec.size_mm} mm)`, 'skip');
  },
  onDelete: async (spec) => {
    const r = await fetch(`/api/custom-specimen/${spec.id}`, { method: 'DELETE' });
    if (!r.ok) throw new Error('Örnek silinemedi. Yeniden dene.');
    for (let i = entities.length - 1; i >= 0; i--) {
      if (entities[i].spec.id !== spec.id) continue;
      if (entities[i] === activeTarget) releaseTarget('new');
      scene.remove(entities[i].group);
      entities[i].rig.dispose?.();
      entities.splice(i, 1);
    }
    catalog = catalog.filter(s => s.id !== spec.id);
    enabledSpecIds.delete(spec.id);
    releasePhotoModel(spec.id);
    renderSpecimenList();
    updateActiveCount();
    addLog(`Silindi: ${spec.name}`, 'skip');
  },
  onToggle: (isOpen) => {
    document.querySelectorAll('#camSwitcher .cam-btn').forEach(b => {
      b.classList.toggle('active', isOpen ? b.id === 'btnViewer' : b.dataset.cam === state.camMode);
    });
  },
});
// ---- Fotoğraftan 3B canlı ----
const modeler = createPhotoModeler({
  onCreated: (spec) => {
    catalog.unshift(spec);
    enabledSpecIds.add(spec.id);
    renderSpecimenList();
    spawnSpecimen(spec, false);
    addLog(`Fotoğraftan 3B yapıldı ve sahaya bırakıldı: ${spec.name}`, 'skip');
  },
});
document.getElementById('btnViewer').addEventListener('click', () => viewer.open());

// ---- Sahneye Tıklayarak Canlıya Kilitlenme ----
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
webglCanvas.addEventListener('pointerdown', (ev) => {
  if (state.camMode === 'orbit' && ev.button !== 0) return;
  const rect = webglCanvas.getBoundingClientRect();
  pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
  pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(pointer, getActiveCamera());

  const clickable = entities.filter(e => e.state !== 'dead').map(e => e.bodyMesh);
  const hits = raycaster.intersectObjects(clickable, false);
  if (hits.length > 0) {
    const hitMesh = hits[0].object;
    const found = entities.find(e => e.bodyMesh === hitMesh);
    if (found) {
      if (activeTarget && activeTarget !== found) activeTarget.state = 'new';
      lockOntoTarget(found);
      addLog(`Hedef #${found.id} (${found.spec.name}) manuel kilitlendi`, 'skip');
    }
  }
});

function bindControls() {
  document.querySelectorAll('#camSwitcher [data-cam]').forEach(btn => {
    btn.addEventListener('click', () => {
      viewer.close();
      state.camMode = btn.dataset.cam;
      document.querySelectorAll('#camSwitcher .cam-btn').forEach(b => b.classList.toggle('active', b === btn));
      orbitControls.enabled = state.camMode === 'orbit';
      env.updateEnvironment(state);
    });
  });

  document.getElementById('btnSwarm').addEventListener('click', () => spawnWave(5));
  document.getElementById('btnRadar').addEventListener('click', () => {
    const now = performance.now() / 1000;
    if (state.radarLockUntil > now) {
      state.radarLockUntil = 0;
      addLog('24 GHz Radar emniyet kilidi kaldırıldı', 'skip');
    } else {
      state.radarLockUntil = now + 5.5;
      addLog('24 GHz RADAR: Canlı yaklaştı · GP2 ENABLE kesildi!', 'warn');
    }
  });
  document.getElementById('btnPause').addEventListener('click', (e) => {
    state.paused = !state.paused;
    e.target.textContent = state.paused ? '▶ Devam Et' : '⏸ Duraklat';
  });
  document.getElementById('btnReset').addEventListener('click', () => {
    for (const e of entities) {
      scene.remove(e.group);
      e.rig.dispose?.();
    }
    entities.length = 0;
    activeTarget = null;
    chainStage = 'idle';
    laserGroup.visible = false;
    metrics.tp = metrics.fn = metrics.tn = metrics.fp = metrics.pulses = 0;
    state.simTime = 0;
    eventLogs.length = 0;
    updateKPIs();
    updateActiveCount();
    spawnWave(4);
    addLog('Simülasyon sıfırlandı · yeni gerçek örnekler sahada', 'skip');
  });

  document.querySelectorAll('#specFilterPills .fpill').forEach(btn => {
    btn.addEventListener('click', () => {
      state.specFilterCat = btn.dataset.cat;
      document.querySelectorAll('#specFilterPills .fpill').forEach(b => b.classList.toggle('active', b === btn));
      renderSpecimenList();
    });
  });

  document.getElementById('chkRandomFlow').addEventListener('change', e => { state.randomFlow = e.target.checked; });
  document.getElementById('rngSpawnRate').addEventListener('input', e => {
    state.spawnInterval = parseFloat(e.target.value);
    document.getElementById('valSpawnRate').textContent = `Her ${state.spawnInterval.toFixed(1).replace('.', ',')} s`;
  });

  document.querySelectorAll('#surfaceBtns .seg-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      state.surface = btn.dataset.surface;
      document.querySelectorAll('#surfaceBtns .seg-btn').forEach(b => b.classList.toggle('active', b === btn));
      document.getElementById('surfaceTag').textContent =
        state.surface === 'mat' ? 'Mat + Çimen' : state.surface === 'grass' ? 'Saf Çimen' : 'Çalılık / Yaprak';
      env.updateEnvironment(state);
      addLog(`Zemin değiştirildi: ${document.getElementById('surfaceTag').textContent}`, 'skip');
    });
  });

  document.querySelectorAll('#lightBtns .seg-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      state.lighting = btn.dataset.light;
      document.querySelectorAll('#lightBtns .seg-btn').forEach(b => b.classList.toggle('active', b === btn));
      env.updateEnvironment(state);
    });
  });

  document.getElementById('rngGrass').addEventListener('input', e => {
    state.grassDensity = parseInt(e.target.value, 10) / 100;
    document.getElementById('valGrass').textContent = `${e.target.value}%`;
    env.updateEnvironment(state);
  });

  document.getElementById('rngScale').addEventListener('input', e => {
    state.scaleBoost = parseFloat(e.target.value);
    document.getElementById('valScale').textContent = `${state.scaleBoost.toFixed(1).replace('.', ',')}×`;
    entities.forEach(updateEntityScale);
  });

  document.getElementById('rngBlur').addEventListener('input', e => {
    state.blurLevel = parseInt(e.target.value, 10) / 100;
    document.getElementById('valBlur').textContent = `${e.target.value}%`;
  });

  document.getElementById('chkCo2').addEventListener('change', e => {
    state.co2On = e.target.checked;
    env.updateEnvironment(state);
  });

  document.getElementById('rngThresh').addEventListener('input', e => {
    const pct = parseInt(e.target.value, 10);
    state.tHigh = pct / 100;
    document.getElementById('valThresh').textContent = `%${pct}`;
    document.getElementById('threshTick').style.left = `${pct}%`;
  });

  document.getElementById('rngPower').addEventListener('input', e => {
    state.laserPowerW = parseFloat(e.target.value);
    document.getElementById('valPower').textContent = `${state.laserPowerW.toFixed(1).replace('.', ',')} W`;
  });

  document.getElementById('rngSpeed').addEventListener('input', e => {
    state.simSpeed = parseFloat(e.target.value);
    document.getElementById('valSpeed').textContent = `${state.simSpeed.toFixed(2).replace('.', ',')}×`;
  });

  document.getElementById('chkAutoFire').addEventListener('change', e => { state.autoFire = e.target.checked; });
  document.getElementById('chkHud').addEventListener('change', e => { state.showHud = e.target.checked; });

  document.getElementById('btnManualFire').addEventListener('click', () => {
    if (activeTarget && chainStage === 'confirm') beginLaserFiring(activeTarget);
  });
  document.getElementById('btnManualSkip').addEventListener('click', () => {
    if (activeTarget && chainStage === 'confirm') {
      hideManualFireBar();
      finishNonFireTarget(activeTarget, currentAIResult);
    }
  });

  document.querySelectorAll('#hqFilterTabs .hft').forEach(btn => {
    btn.addEventListener('click', () => {
      state.activeFilter = btn.dataset.f;
      document.querySelectorAll('#hqFilterTabs .hft').forEach(b => b.classList.toggle('active', b === btn));
      applyActiveFilterImage();
    });
  });

  const fileInput = document.getElementById('customFile');
  document.getElementById('btnUploadCustom').addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', async () => {
    if (!fileInput.files.length) return;
    const f = fileInput.files[0];
    const kind = document.getElementById('customCat').value;
    if (kind !== 'debris') {
      const name = document.getElementById('customName').value.trim() || f.name.replace(/\.[^.]+$/, '');
      try {
        await modeler.open(f, { name, kind });
      } catch (err) {
        addLog(err.message, 'warn');
      }
      fileInput.value = '';
      return;
    }
    const fd = new FormData();
    fd.append('file', f);
    fd.append('name', document.getElementById('customName').value || f.name.replace(/\.[^.]+$/, ''));
    fd.append('category', document.getElementById('customCat').value);
    fd.append('size_mm', '4.8');

    const btn = document.getElementById('btnUploadCustom');
    btn.textContent = '⏳ Arka plan temizleniyor…';
    btn.disabled = true;
    try {
      const resp = await fetch('/api/upload-specimen', { method: 'POST', body: fd });
      const data = await resp.json();
      if (data.status === 'success' && data.specimen) {
        catalog.unshift(data.specimen);
        enabledSpecIds.add(data.specimen.id);
        renderSpecimenList();
        const spawned = spawnSpecimen(data.specimen, false);
        if (spawned) lockOntoTarget(spawned);
        addLog(`Özel görsel eklendi & kilitlendi: ${data.specimen.name}`, 'skip');
      } else {
        addLog(`Yükleme hatası: ${data.error}`, 'warn');
      }
    } catch (err) {
      addLog(`Yükleme hatası: ${err.message}`, 'warn');
    } finally {
      btn.textContent = '📷 Görsel Seç ve Sahaya Bırak';
      btn.disabled = false;
      fileInput.value = '';
    }
  });
}

// ============================================================================
// 8. BOYUTLANDIRMA, BAŞLATMA VE RENDER DÖNGÜSÜ
// ============================================================================

function handleResize() {
  const w = viewportWrap.clientWidth || 800;
  const h = viewportWrap.clientHeight || 600;
  renderer.setSize(w, h, false);
  composer.setSize(w, h);
  bloomPass.setSize(w, h);

  camCM3.aspect = w / h;
  camCM3.updateProjectionMatrix();

  camOrbit.aspect = w / h;
  camOrbit.updateProjectionMatrix();
}
window.addEventListener('resize', handleResize);

async function init() {
  handleResize();
  bindControls();
  env.updateEnvironment(state);

  try {
    const mResp = await fetch('/api/model-info');
    const info = await mResp.json();
    const badgeTxt = document.getElementById('modelBadgeTxt');
    if (info.tick_model_loaded) {
      badgeTxt.textContent = `ResNet18 AKTİF · ${info.device.toUpperCase()} · t=${Math.round(info.t_high * 100)}%`;
      state.tHigh = info.t_high;
      const pct = Math.round(info.t_high * 100);
      document.getElementById('rngThresh').value = pct;
      document.getElementById('valThresh').textContent = `%${pct}`;
      document.getElementById('threshTick').style.left = `${pct}%`;
    } else {
      badgeTxt.textContent = 'Model Bulunamadı!';
    }
  } catch (e) {
    document.getElementById('modelBadgeTxt').textContent = 'API Hatası';
  }

  try {
    const sResp = await fetch('/api/specimens');
    const sData = await sResp.json();
    catalog = sData.specimens || [];
    for (const s of catalog) {
      if (s.default_enabled !== false) enabledSpecIds.add(s.id);
    }
    renderSpecimenList();

    const ticks = catalog.filter(s => s.category === 'tick');
    const others = catalog.filter(s => s.category !== 'tick');
    await preloadTickModels(ticks.map(s => s.id).filter(id => !id.startsWith('custom_')));
    await preloadInsectModels();
    for (const s of catalog.filter(s => s.model)) {
      await registerPhotoModel(s).catch(() => addLog(`3B modeli açılamadı: ${s.name}`, 'warn'));
    }
    if (ticks[0]) spawnSpecimen(ticks[0], false);
    if (others[0]) spawnSpecimen(others[0], false);
    if (ticks[2]) spawnSpecimen(ticks[2], true);
    if (others[2]) spawnSpecimen(others[2], true);
    addLog(`2K HDRI + PBR çayır & ResNet18 hazır · ${catalog.length} örnek`, 'skip');
  } catch (e) {
    addLog(`Örnek kataloğu yüklenemedi: ${e.message}`, 'warn');
  }

  let lastMs = performance.now();
  function animate(nowMs) {
    requestAnimationFrame(animate);
    const dt = Math.min(0.05, (nowMs - lastMs) / 1000);
    lastMs = nowMs;
    if (viewer.isOpen() || modelDialog.open) return;

    if (!state.paused) {
      stepSimulation(dt);
      env.updateWind(state.simTime);
    }

    const activeCam = getActiveCamera();
    if (state.camMode === 'orbit') {
      orbitControls.update();
    } else if (state.camMode === 'hq' && activeTarget) {
      const desiredSpan = Math.max(0.018, activeTarget.worldSize * 1.8);
      const dist = HEAD_HEIGHT - 0.06;
      camHQ.fov = THREE.MathUtils.clamp(THREE.MathUtils.radToDeg(2 * Math.atan((desiredSpan / 2) / dist)), 1.0, 9.0);
      camHQ.aspect = (viewportWrap.clientWidth || 1) / (viewportWrap.clientHeight || 1);
      camHQ.updateProjectionMatrix();
      camHQ.position.set(activeTarget.x * 0.22, dist, activeTarget.z * 0.22);
      camHQ.lookAt(activeTarget.x, getSurfaceY(activeTarget.x, activeTarget.z) + 0.002, activeTarget.z);
    }

    renderPass.camera = activeCam;
    composer.render();
    drawHudOverlay();
    updateLiveHUDText();
  }
  requestAnimationFrame(animate);
}

init();