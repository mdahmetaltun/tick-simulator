import * as THREE from './vendor/three.module.min.js';
import { createTickModel, registerPhotoTick, releasePhotoTick } from './tick_model.js';
import { createInsectModel, createLeafModel, hasInsectModel, registerPhotoInsect, releasePhotoInsect } from './insect_models.js';

// ============================================================================
// Fotogerçekçi 3B Eklemli Kene, Akar ve Böcek Motoru (creatures3d.js)
// - Keneler: fotoğraf dokulu anatomik model (tick_model.js)
// - Örümcek, karınca, uğur böceği, akar, yaprak (insect_models.js)
// - 3 eklemli (Coxa → Femur → Tibia/Tarsus) 8 veya 6 adet gerçek 3B bacak
// - Sıfır kaymalı mesafe-bağımlı Tetrapod (8 bacak) / Tripod (6 bacak) yürüyüşü
// - Türe özgü biyolojik davranış: dur-kalk, Haller organı ön bacak yoklama
//   (CO₂/ısı questing), kurt örümceği ani sıçraması, karınca anten taraması
// - 445 nm lazer isabetinde gerçekçi termal bacak büzülmesi (death-curl)
// ============================================================================

const texLoader = new THREE.TextureLoader();
const texCache = new Map();

function loadTex(url, isColor = true) {
  const key = `${url}|${isColor}`;
  if (texCache.has(key)) return texCache.get(key);
  const t = texLoader.load(url);
  if (isColor) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  texCache.set(key, t);
  return t;
}

// ---- Yumuşak Temas Gölgesi (Bacaklar ve gövde altında gerçekçi AO) ----
function createContactShadowTex() {
  const c = document.createElement('canvas');
  c.width = 128; c.height = 128;
  const x = c.getContext('2d');
  const g = x.createRadialGradient(64, 64, 8, 64, 64, 62);
  g.addColorStop(0, 'rgba(0, 0, 0, 0.55)');
  g.addColorStop(0.5, 'rgba(0, 0, 0, 0.24)');
  g.addColorStop(1, 'rgba(0, 0, 0, 0.0)');
  x.fillStyle = g;
  x.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}
const shadowTex = createContactShadowTex();
const shadowGeo = new THREE.PlaneGeometry(1.18, 1.24);
shadowGeo.rotateX(-Math.PI / 2);
shadowGeo.translate(0, 0.03, 0); // dalgalı kumaşın altında kalmasın

// Kene, örümcek, karınca, uğur böceği ve akar: tek SkinnedMesh'lik modeller
// (bkz. tick_model.js, insect_models.js). texSize yakın incelemede büyütülür.
function buildSkinnedCreature(model, gaitType) {
  const root = new THREE.Group();
  const bodyRig = new THREE.Group();
  root.add(bodyRig);
  bodyRig.add(model.mesh, model.hitMesh);

  // Gövde altındaki yumuşak temas gölgesi (bacak gölgeleri gerçek gölge haritasından gelir)
  const shadowMat = new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false });
  const shadow = new THREE.Mesh(shadowGeo, shadowMat);
  shadow.scale.set(model.footprint[0] * 1.9, 1, model.footprint[1] * 1.45);
  shadow.position.y = 0.004;
  root.add(shadow);

  return {
    root,
    bodyRig,
    hitMesh: model.hitMesh,
    tintMaterials: [model.material],
    legs: model.legs,
    antennae: model.antennae,
    gaitType,
    baseBodyY: 0,
    curlDrop: 0.03,
    dispose() { model.dispose(); shadowMat.dispose(); },
  };
}

function build3DDryLeaf() {
  const root = new THREE.Group();
  const bodyRig = new THREE.Group();
  root.add(bodyRig);
  const { mesh, material } = createLeafModel();
  bodyRig.add(mesh);
  return {
    root,
    bodyRig,
    hitMesh: mesh,
    tintMaterials: [material],
    legs: [],
    antennae: [],
    gaitType: 'debris',
    baseBodyY: 0,
    dispose() { material.dispose(); },
  };
}

function buildCustomPhotoCreature(spec) {
  // Kullanıcının yüklediği özel fotoğraf için 3B kabarık dorsal kart + yumuşak gölge
  const root = new THREE.Group();
  const bodyRig = new THREE.Group();
  bodyRig.position.y = 0.025;
  root.add(bodyRig);

  const geo = new THREE.PlaneGeometry(1, 1, 10, 10);
  geo.rotateX(-Math.PI / 2);
  const cp = geo.attributes.position;
  for (let i = 0; i < cp.count; i++) {
    const r = Math.hypot(cp.getX(i), cp.getZ(i));
    cp.setY(i, Math.max(0.005, 0.18 * Math.exp(-r * r * 6.0)));
  }
  geo.computeVertexNormals();

  const mat = new THREE.MeshPhysicalMaterial({
    map: loadTex(spec.sprite_url, true),
    transparent: true,
    alphaTest: 0.18,
    roughness: 0.34,
    clearcoat: 0.55,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = true;
  bodyRig.add(mesh);

  const shadow = new THREE.Mesh(shadowGeo, new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false }));
  shadow.position.y = 0.005;
  root.add(shadow);

  return {
    root,
    bodyRig,
    hitMesh: mesh,
    tintMaterials: [mat],
    legs: [],
    antennae: [],
    gaitType: spec.category === 'tick' ? 'tick' : 'ladybug',
    baseBodyY: 0.025,
  };
}

// ---- Ana Fabrika Fonksiyonu ----
// Fotoğraftan yapılmış (spec.model) canlının dokularını yükler; createCreatureRig'den önce çağrılır
const photoReady = new Set();
export async function registerPhotoModel(spec) {
  await (spec.model.kind === 'tick' ? registerPhotoTick : registerPhotoInsect)(spec.id, spec.model);
  photoReady.add(spec.id);
}
export function releasePhotoModel(id) {
  releasePhotoTick(id);
  releasePhotoInsect(id);
  photoReady.delete(id);
}

export function createCreatureRig(spec, texSize = 512) {
  if (spec.id && spec.id.startsWith('custom_') && !photoReady.has(spec.id)) return buildCustomPhotoCreature(spec);
  if (spec.category === 'tick') return buildSkinnedCreature(createTickModel(spec.id, texSize), 'tick');
  if (hasInsectModel(spec.id)) {
    const model = createInsectModel(spec.id, texSize);
    return buildSkinnedCreature(model, model.gait);
  }
  if (spec.category === 'debris') return build3DDryLeaf();
  return buildCustomPhotoCreature(spec);
}

// ============================================================================
// GERÇEKÇİ BİYOLOJİK HAREKET, ADIM KINEMATİĞİ VE LAZER DEATH-CURL ANİMASYONU
// ============================================================================

export function initBehaviorState(entity) {
  entity.moveMode = 'walk';       // 'walk' | 'pause'
  entity.modeTimer = 0.8 + Math.random() * 1.6;
  entity.curSpeed = 0;
  entity.targetAng = entity.ang;
  entity.stridePhase = Math.random() * Math.PI * 2;
  entity.questTime = Math.random() * 10;
  entity.deathCurl = 0;
  entity.heatLevel = 0;
}

export function stepCreatureBiology(entity, dt, simTime, co2On, isScanning, isFiring, getSurfaceYFn) {
  const rig = entity.rig;
  entity.questTime += dt;

  // 1) Ölü / Lazerle kavrulmuş canlı: bacaklar içeri büzülmüş kalır
  if (entity.state === 'dead') {
    entity.deathCurl = Math.min(1, entity.deathCurl + dt * 4.5);
    applyLegKinematics(entity, 0, simTime);
    return;
  }

  // 2) Kuru yaprak: rüzgârda hafif kıpırtı
  if (rig.gaitType === 'debris') {
    entity.x += Math.sin(simTime * 0.65 + entity.id) * 0.0025 * dt;
    entity.z += Math.cos(simTime * 0.5 + entity.id) * 0.002 * dt;
    rig.root.position.set(entity.x, getSurfaceYFn(entity.x, entity.z), entity.z);
    rig.root.rotation.y = entity.ang + Math.sin(simTime * 0.8 + entity.id) * 0.06;
    return;
  }

  // 3) Lazer atışı sırasında termal kasılma & titreme!
  if (isFiring) {
    entity.curSpeed *= Math.max(0, 1 - dt * 12);
    entity.deathCurl = Math.min(1, entity.deathCurl + dt * 1.35);
    const twitch = Math.sin(simTime * 55 + entity.id) * 0.06 * (1 - entity.deathCurl * 0.5);
    rig.root.rotation.y = entity.ang + Math.PI + twitch;
    applyLegKinematics(entity, 0, simTime, true);
    return;
  }

  // 4) Türe Özgü Dur-Kalk Biyolojik Davranış Makinesi
  entity.modeTimer -= dt;
  if (entity.modeTimer <= 0) {
    if (rig.gaitType === 'tick') {
      // Kene: 0.9–2.2s temkinli yürüyüş → 0.35–0.85s durup ön bacaklarla CO₂/ısı yoklama!
      if (entity.moveMode === 'walk') {
        entity.moveMode = 'pause';
        entity.modeTimer = 0.35 + Math.random() * 0.55;
      } else {
        entity.moveMode = 'walk';
        entity.modeTimer = 0.9 + Math.random() * 1.5;
        if (co2On && entity.state === 'new') {
          const toCenter = Math.atan2(-entity.x, -entity.z);
          entity.targetAng = toCenter + (Math.random() - 0.5) * 0.55;
        } else {
          entity.targetAng = entity.ang + (Math.random() - 0.5) * 1.25;
        }
      }
    } else if (rig.gaitType === 'spider') {
      // Kurt örümceği: kısa yıldırım koşusu (0.35-0.65s) → donma pususu (0.7-1.4s)!
      if (entity.moveMode === 'walk') {
        entity.moveMode = 'pause';
        entity.modeTimer = 0.65 + Math.random() * 0.85;
      } else {
        entity.moveMode = 'walk';
        entity.modeTimer = 0.35 + Math.random() * 0.35;
        entity.targetAng = entity.ang + (Math.random() - 0.5) * 1.65;
      }
    } else if (rig.gaitType === 'ant') {
      // Karınca: enerjik zikzak arama, çok kısa yön değişimleri
      entity.moveMode = Math.random() < 0.14 ? 'pause' : 'walk';
      entity.modeTimer = entity.moveMode === 'pause' ? (0.15 + Math.random() * 0.25) : (0.5 + Math.random() * 0.9);
      entity.targetAng = entity.ang + (Math.random() - 0.5) * 1.4;
    } else {
      // Uğur böceği / Akar: akıcı yürüyüş + ara sıra kısa duraklama
      entity.moveMode = Math.random() < 0.22 ? 'pause' : 'walk';
      entity.modeTimer = entity.moveMode === 'pause' ? (0.3 + Math.random() * 0.5) : (1.2 + Math.random() * 1.8);
      entity.targetAng = entity.ang + (Math.random() - 0.5) * 1.1;
    }
  }

  // Yumuşak açısal dönüş (en kısa açı farkı)
  let dAng = entity.targetAng - entity.ang;
  while (dAng > Math.PI) dAng -= Math.PI * 2;
  while (dAng < -Math.PI) dAng += Math.PI * 2;
  const turnRate = rig.gaitType === 'spider' ? 9.0 : rig.gaitType === 'ant' ? 8.0 : 4.2;
  entity.ang += dAng * Math.min(1, dt * turnRate);

  // Hedef hız (tarama sırasında 68 ms ağır çekim hissi için yavaşlar)
  const baseMul = rig.gaitType === 'spider' ? 1.85 : 1.0;
  const wantSpeed = entity.moveMode === 'walk'
    ? entity.speedM * baseMul * (isScanning ? 0.18 : 1.0)
    : 0;
  const accel = wantSpeed > entity.curSpeed ? 8.5 : 12.0;
  entity.curSpeed += (wantSpeed - entity.curSpeed) * Math.min(1, dt * accel);

  // Konum güncelleme
  entity.x += Math.sin(entity.ang) * entity.curSpeed * dt;
  entity.z += Math.cos(entity.ang) * entity.curSpeed * dt;

  // Sınır geri dönüşü
  const bound = entity.state === 'new' ? 0.44 : 0.62;
  if (Math.abs(entity.x) > bound) {
    entity.x = Math.sign(entity.x) * bound;
    entity.targetAng = Math.atan2(-entity.x, (Math.random() - 0.5) * 0.35);
    entity.ang = entity.targetAng;
  }
  if (Math.abs(entity.z) > bound) {
    entity.z = Math.sign(entity.z) * bound;
    entity.targetAng = Math.atan2((Math.random() - 0.5) * 0.35, -entity.z);
    entity.ang = entity.targetAng;
  }

  // Sıfır kaymalı adım fazı: mesafe / canlı boyutu oranına kilitli!
  const strideFreq = rig.gaitType === 'ant' ? 16.5 : rig.gaitType === 'spider' ? 13.5 : 12.0;
  const distStep = entity.curSpeed * dt;
  entity.stridePhase += (distStep / Math.max(0.012, entity.worldSize)) * strideFreq;

  const normSpeed = Math.min(1, entity.curSpeed / Math.max(0.005, entity.speedM));
  rig.root.position.set(entity.x, getSurfaceYFn(entity.x, entity.z), entity.z);
  settleOnSlope(rig.root, entity, getSurfaceYFn);

  applyLegKinematics(entity, normSpeed, simTime, false);
}

// Gövdeyi bastığı yüzeyin eğimine yatırır (mat dalgası, toprak tümseği)
const _up = new THREE.Vector3(), _tilt = new THREE.Quaternion(), _yaw = new THREE.Quaternion();
const Y_AXIS = new THREE.Vector3(0, 1, 0);
function settleOnSlope(root, e, surfaceY) {
  const d = Math.max(0.004, (e.worldSize || 0.02) * 0.4);
  _up.set(
    surfaceY(e.x - d, e.z) - surfaceY(e.x + d, e.z), 2 * d,
    surfaceY(e.x, e.z - d) - surfaceY(e.x, e.z + d),
  ).normalize();
  _tilt.setFromUnitVectors(Y_AXIS, _up);
  root.quaternion.copy(_tilt).multiply(_yaw.setFromAxisAngle(Y_AXIS, e.ang + Math.PI));
}

export function applyLegKinematics(entity, normSpeed, simTime, twitching = false) {
  const rig = entity.rig;
  const curl = entity.deathCurl || 0;
  const phase = entity.stridePhase;
  const isQuesting = (rig.gaitType === 'tick' || rig.gaitType === 'mite') && normSpeed < 0.15 && curl < 0.05;

  // Gövde mikro salınımı (yürürken hafif pitch/roll + death-curl'de yere çökme)
  const bob = Math.sin(phase * 2) * 0.012 * normSpeed;
  const roll = Math.sin(phase) * 0.045 * normSpeed;
  const questPitch = isQuesting ? 0.07 + Math.sin(entity.questTime * 3.5) * 0.025 : 0;
  rig.bodyRig.position.y = rig.baseBodyY * (1.0 - curl * 0.45) - (rig.curlDrop || 0) * curl + bob;
  rig.bodyRig.rotation.z = roll;
  rig.bodyRig.rotation.x = questPitch - curl * 0.06;

  // Eklemli 3B bacak kinematiği
  for (const leg of rig.legs) {
    const p = phase + leg.groupPhase;
    const swing = Math.sin(p);            // ileri/geri süpürme (-1..+1)
    const lift = Math.max(0, Math.cos(p)); // yalnızca ileri adım atarken yerden kalk!

    let yaw = leg.baseYaw + leg.side * swing * leg.yawAmp * normSpeed;
    let femurZ = leg.baseFemurZ + leg.side * lift * leg.liftAmp * normSpeed;
    let tibiaZ = leg.baseTibiaZ - leg.side * lift * leg.liftAmp * 0.45 * normSpeed;
    let tarsusZ = leg.baseTarsusZ;

    // Kenelerde duraklama anında Ön Çift-1 bacaklarla Haller organı CO₂/ısı yoklama (questing)!
    if (isQuesting && leg.isFrontSensor) {
      const qWave = Math.sin(entity.questTime * 6.5 + (leg.side > 0 ? 1.1 : 0));
      // Kenenin ön bacağı zaten öne kıvrıktır; fazladan öne dönerse başın önünde çaprazlaşır
      yaw += leg.side * ((rig.gaitType === 'tick' ? -0.10 : 0.28) + qWave * 0.16);
      femurZ += leg.side * (0.48 + qWave * 0.22);
      tibiaZ += leg.side * (0.28 + qWave * 0.14);
    }

    // 445 nm Lazer isabetinde bacakların hidrolik basınç kaybıyla içeri büzülmesi (Death-Curl)!
    if (curl > 0.001) {
      const jit = twitching ? Math.sin(simTime * 68 + leg.pairIdx * 2.1 + leg.side) * 0.16 : 0;
      femurZ = THREE.MathUtils.lerp(femurZ, leg.side * (0.95 + jit), curl);
      tibiaZ = THREE.MathUtils.lerp(tibiaZ, -leg.side * (1.75 + jit), curl);
      tarsusZ = THREE.MathUtils.lerp(tarsusZ, -leg.side * 0.95, curl);
    }

    leg.coxaPivot.rotation.y = yaw;
    leg.femurPivot.rotation.z = femurZ;
    leg.tibiaPivot.rotation.z = tibiaZ;
    leg.tarsusPivot.rotation.z = tarsusZ;
  }

  // Anten / Palp canlı hareketi
  for (const ant of rig.antennae) {
    if (curl > 0.3) {
      ant.pivot.rotation.x = -0.3 * curl;
      continue;
    }
    const freq = rig.gaitType === 'ant' ? 14.0 : 5.5;
    const amp = rig.gaitType === 'ant' ? 0.28 : 0.14;
    ant.pivot.rotation.y = Math.sin(entity.questTime * freq + ant.side * 1.4) * amp;
    ant.pivot.rotation.x = Math.cos(entity.questTime * (freq * 0.7) + ant.side) * (amp * 0.65);
  }
}