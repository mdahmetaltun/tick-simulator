import * as THREE from './vendor/three.module.min.js';

// ============================================================================
// Fotogerçekçi 3B Eklemli Kene, Akar ve Böcek Motoru (creatures3d.js)
// - Gerçek makro kene fotoğraflarından çıkarılmış Albedo + Normal haritalı
//   hacimli 3B gövdeler (idiosoma + scutum + capitulum/palpler)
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

// ---- Bantlı Bacak Dokusu (Hyalomma turuncu-krem şeritli bacaklar vb.) ----
function createBandedLegTexture(baseHex, bandHex, hasBands = true) {
  const key = `leg_${baseHex}_${bandHex}_${hasBands}`;
  if (texCache.has(key)) return texCache.get(key);
  const c = document.createElement('canvas');
  c.width = 64; c.height = 128;
  const x = c.getContext('2d');
  x.fillStyle = baseHex;
  x.fillRect(0, 0, 64, 128);
  if (hasBands) {
    // Eklem uçlarında karakteristik açık krem/kehribar şeritler
    const gradTop = x.createLinearGradient(0, 0, 0, 26);
    gradTop.addColorStop(0, bandHex);
    gradTop.addColorStop(1, baseHex);
    x.fillStyle = gradTop;
    x.fillRect(0, 0, 64, 26);

    const gradBot = x.createLinearGradient(0, 100, 0, 128);
    gradBot.addColorStop(0, baseHex);
    gradBot.addColorStop(1, bandHex);
    x.fillStyle = gradBot;
    x.fillRect(0, 100, 64, 28);
  }
  // İnce kitin parıltı ve kıl dokusu
  x.fillStyle = 'rgba(255,255,255,0.12)';
  x.fillRect(14, 0, 10, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  texCache.set(key, t);
  return t;
}

// ---- Uğur Böceği 7 Noktalı Parlak Kırmızı Kanat (Elytra) Dokusu ----
function createLadybugElytraTexture() {
  const key = 'ladybug_elytra';
  if (texCache.has(key)) return texCache.get(key);
  const c = document.createElement('canvas');
  c.width = 512; c.height = 512;
  const x = c.getContext('2d');

  const g = x.createRadialGradient(256, 220, 30, 256, 256, 270);
  g.addColorStop(0, '#eb2f1e');
  g.addColorStop(0.75, '#cc1c10');
  g.addColorStop(1, '#7c0f08');
  x.fillStyle = g;
  x.fillRect(0, 0, 512, 512);

  // Orta kanat birleşim çizgisi
  x.strokeStyle = '#141418';
  x.lineWidth = 7;
  x.beginPath(); x.moveTo(256, 0); x.lineTo(256, 512); x.stroke();

  // 7 klasik siyah benek (Coccinella septempunctata)
  x.fillStyle = '#14151a';
  const spots = [
    [256, 84, 34, 30],   // ön orta benek
    [162, 175, 32, 28], [350, 175, 32, 28],
    [118, 295, 30, 26], [394, 295, 30, 26],
    [188, 376, 30, 26], [324, 376, 30, 26],
  ];
  for (const [sx, sy, rx, ry] of spots) {
    x.beginPath();
    x.ellipse(sx, sy, rx, ry, 0, 0, Math.PI * 2);
    x.fill();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  texCache.set(key, t);
  return t;
}

// ---- Üstten Planar UV'li 3B Hacimli Dorsal Gövde Geometrisi ----
// Kafa -Z yönünde, kuyruk +Z yönünde; gerçek makro fotoğraf tam ovale oturur!
function createDorsalBodyGeometry(rx, ry, rz, teardrop = 0.14, flatBelly = 0.45) {
  const geo = new THREE.SphereGeometry(1, 28, 20);
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;

  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);

    // Ön taraf (z < 0) hafif daralan damla (teardrop) kene formu
    const widthMod = 1.0 + z * teardrop;
    const fx = x * rx * widthMod;
    // Alt karın (y < 0) daha düz, üst sırt (y > 0) bombeli
    const fy = y >= 0 ? y * ry : y * ry * flatBelly;
    const fz = z * rz;

    pos.setXYZ(i, fx, fy, fz);

    // Üstten planar UV projeksiyonu: u ∈ [0.06..0.94], v ∈ [0.06..0.94]
    // (Fotoğrafın kenarlarındaki olası dış pikselleri kesinlikle kırpar!)
    const u = 0.5 + (x * 0.44);
    const v = 0.5 - (z * 0.44);
    uv.setXY(i, u, v);
  }
  geo.computeVertexNormals();
  return geo;
}

// ---- 3 Eklemli Gerçek 3B Eklembacaklı Bacağı (Coxa → Femur → Tibia → Tarsus) ----
function createArticulatedLeg(side, cfg, mat) {
  // side: -1 (sol) veya +1 (sağ)
  const coxaPivot = new THREE.Group();
  coxaPivot.position.set(side * cfg.attachX, cfg.attachY, cfg.attachZ);

  // Coxa eklem topu
  const coxaMesh = new THREE.Mesh(
    new THREE.SphereGeometry(cfg.radius * 1.35, 8, 6),
    mat
  );
  coxaPivot.add(coxaMesh);

  // Femur (yukarı ve dışa açılan güçlü ilk segment)
  const femurPivot = new THREE.Group();
  coxaPivot.add(femurPivot);

  const fLen = cfg.femurLen;
  const femurGeo = new THREE.CylinderGeometry(cfg.radius * 0.88, cfg.radius * 1.18, fLen, 8);
  femurGeo.rotateZ(-side * Math.PI / 2);
  femurGeo.translate(side * fLen / 2, 0, 0);
  const femurMesh = new THREE.Mesh(femurGeo, mat);
  femurMesh.castShadow = true;
  femurPivot.add(femurMesh);

  // Diz (Genu) eklemi + Tibia (dışa-aşağı yay çizen ikinci segment)
  const tibiaPivot = new THREE.Group();
  tibiaPivot.position.set(side * fLen, 0, 0);
  femurPivot.add(tibiaPivot);

  const kneeMesh = new THREE.Mesh(new THREE.SphereGeometry(cfg.radius * 0.92, 7, 5), mat);
  tibiaPivot.add(kneeMesh);

  const tLen = cfg.tibiaLen;
  const tibiaGeo = new THREE.CylinderGeometry(cfg.radius * 0.65, cfg.radius * 0.88, tLen, 8);
  tibiaGeo.rotateZ(-side * Math.PI / 2);
  tibiaGeo.translate(side * tLen / 2, 0, 0);
  const tibiaMesh = new THREE.Mesh(tibiaGeo, mat);
  tibiaMesh.castShadow = true;
  tibiaPivot.add(tibiaMesh);

  // Tarsus + Pençe ucu (yere basan son segment)
  const tarsusPivot = new THREE.Group();
  tarsusPivot.position.set(side * tLen, 0, 0);
  tibiaPivot.add(tarsusPivot);

  const taLen = cfg.tarsusLen;
  const tarsusGeo = new THREE.CylinderGeometry(cfg.radius * 0.25, cfg.radius * 0.62, taLen, 7);
  tarsusGeo.rotateZ(-side * Math.PI / 2);
  tarsusGeo.translate(side * taLen / 2, 0, 0);
  const tarsusMesh = new THREE.Mesh(tarsusGeo, mat);
  tarsusMesh.castShadow = true;
  tarsusPivot.add(tarsusMesh);

  return {
    side,
    pairIdx: cfg.pairIdx,
    groupPhase: cfg.groupPhase, // 0 veya Math.PI (alternatif tetrapod/tripod)
    baseYaw: side * cfg.baseYaw,
    baseFemurZ: side * cfg.baseFemurZ,
    baseTibiaZ: side * cfg.baseTibiaZ,
    baseTarsusZ: side * cfg.baseTarsusZ,
    yawAmp: cfg.yawAmp,
    liftAmp: cfg.liftAmp,
    isFrontSensor: !!cfg.isFrontSensor,
    coxaPivot,
    femurPivot,
    tibiaPivot,
    tarsusPivot,
  };
}

// ============================================================================
// TÜR BAZLI 3B ANATOMİK İNŞACILAR
// ============================================================================

const TICK_STYLE_PROFILES = {
  hyalomma_marginatum: {
    albedo: '/static/specimens/bodies/hyalomma_marginatum_albedo.jpg',
    normal: '/static/specimens/bodies/hyalomma_marginatum_normal.jpg',
    bodyDims: [0.225, 0.115, 0.345], // rx, ry, rz (normalize [~1m] birim, sonra worldSize ile ölçeklenir)
    teardrop: 0.16,
    legColor: '#c4561b',
    legBand: '#f5d293', // Hyalomma'nın meşhur turuncu-krem çizgili bacakları!
    hasBands: true,
    legScale: 1.08,
    capitulumColor: '#692212',
    clearcoat: 0.72,
    roughness: 0.28,
  },
  ixodes_ricinus_female: {
    albedo: '/static/specimens/bodies/ixodes_ricinus_female_albedo.jpg',
    normal: '/static/specimens/bodies/ixodes_ricinus_female_normal.jpg',
    bodyDims: [0.28, 0.19, 0.39], // Kan emmiş dolgun dişi Ixodes!
    teardrop: 0.12,
    legColor: '#7a2c15',
    legBand: '#a84725',
    hasBands: false,
    legScale: 0.82,
    capitulumColor: '#5c1f0e',
    clearcoat: 0.65,
    roughness: 0.30,
  },
  rhipicephalus_bursa: {
    albedo: '/static/specimens/bodies/rhipicephalus_bursa_albedo.jpg',
    normal: '/static/specimens/bodies/rhipicephalus_bursa_normal.jpg',
    bodyDims: [0.235, 0.12, 0.335],
    teardrop: 0.18,
    legColor: '#a63814',
    legBand: '#d4622a',
    hasBands: true,
    legScale: 1.0,
    capitulumColor: '#661c0a',
    clearcoat: 0.82,
    roughness: 0.24,
  },
  ixodes_nymph: {
    albedo: '/static/specimens/bodies/ixodes_nymph_albedo.jpg',
    normal: '/static/specimens/bodies/ixodes_nymph_normal.jpg',
    bodyDims: [0.23, 0.11, 0.31],
    teardrop: 0.14,
    legColor: '#592314',
    legBand: '#7a3520',
    hasBands: false,
    legScale: 0.96,
    capitulumColor: '#3a140a',
    clearcoat: 0.75,
    roughness: 0.26,
  },
  dermacentor_adult: {
    albedo: '/static/specimens/bodies/dermacentor_adult_albedo.jpg',
    normal: '/static/specimens/bodies/dermacentor_adult_normal.jpg',
    bodyDims: [0.25, 0.12, 0.34],
    teardrop: 0.15,
    legColor: '#8d361a',
    legBand: '#d7a982',
    hasBands: true,
    legScale: 0.98,
    capitulumColor: '#5c2414',
    clearcoat: 0.68,
    roughness: 0.30,
  },
  amblyomma_adult: {
    albedo: '/static/specimens/bodies/amblyomma_adult_albedo.jpg',
    normal: '/static/specimens/bodies/amblyomma_adult_normal.jpg',
    bodyDims: [0.275, 0.115, 0.32], // Amblyomma daha yuvarlak oval gövdeli!
    teardrop: 0.08,
    legColor: '#8f3417',
    legBand: '#c96535',
    hasBands: true,
    legScale: 1.02,
    capitulumColor: '#5e1e0d',
    clearcoat: 0.78,
    roughness: 0.25,
  },
};

// ---- 3B Kabartmalı Gerçek-Fotoğraf Kene + GPU İskelet Bacak Animasyon Shader'ı ----
// Gerçek makro kene fotoğrafının %100 orijinal gövde, scutum ve 8 kıllı/bantlı bacağını
// 48×48 hacimli 3B kene formuna oturtur; GPU vertex shader ile 8 gerçek bacağı birbirinden
// bağımsız 4 çift alternatif tetrapod yürüyüşü, ön bacak CO₂ yoklama ve lazer death-curl ile oynatır!
function buildArticulatedTick(spec) {
  const root = new THREE.Group();
  const bodyRig = new THREE.Group();
  bodyRig.position.y = 0.012;
  root.add(bodyRig);

  const isEngorged = spec.id === 'ixodes_ricinus_female';
  const domeHeight = isEngorged ? 0.25 : 0.16;
  const rxBody = isEngorged ? 0.26 : 0.19;
  const rzBody = isEngorged ? 0.34 : 0.26;

  // 48×48 yüksek yoğunluklu 3D kabartmalı dorsal geometri
  const geo = new THREE.PlaneGeometry(1.0, 1.0, 48, 48);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const px = pos.getX(i);
    const pz = pos.getZ(i);
    // Gövde elipsi içinde hacimli kubbeli sırt, bacak bölgesinde yere inen doğal eğim
    const rBody = Math.hypot(px / rxBody, (pz - 0.03) / rzBody);
    let y = 0.008;
    if (rBody < 1.0) {
      y = 0.025 + domeHeight * Math.sqrt(Math.max(0, 1.0 - rBody * rBody));
    } else {
      // Bacaklar gövde kenarından hafifçe kemer yapıp uçlarda yere iner
      const legT = Math.min(1, (rBody - 1.0) / 1.45);
      y = 0.010 + Math.sin(legT * Math.PI) * 0.045 * (1.0 - legT * 0.45);
    }
    pos.setY(i, y);
  }
  geo.computeVertexNormals();

  const uniforms = {
    uStridePhase: { value: 0.0 },
    uNormSpeed: { value: 0.0 },
    uQuestTime: { value: 0.0 },
    uQuesting: { value: 0.0 },
    uDeathCurl: { value: 0.0 },
    uTwitch: { value: 0.0 },
    uRxBody: { value: rxBody },
    uRzBody: { value: rzBody },
  };

  const spriteTex = loadTex(spec.sprite_url, true);
  const norUrl = `/static/specimens/normals/${spec.id}_nor.jpg`;
  const norTex = loadTex(norUrl, false);

  const tickMat = new THREE.MeshPhysicalMaterial({
    map: spriteTex,
    normalMap: norTex,
    normalScale: new THREE.Vector2(1.1, 1.1),
    transparent: true,
    alphaTest: 0.16,
    roughness: isEngorged ? 0.30 : 0.28,
    metalness: 0.05,
    clearcoat: 0.68,
    clearcoatRoughness: 0.22,
    side: THREE.DoubleSide,
  });

  // GPU Vertex Shader: 8 gerçek fotoğraf bacağını 4 çift hâlinde adım attır, yoklat ve büz!
  tickMat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = `
      uniform float uStridePhase;
      uniform float uNormSpeed;
      uniform float uQuestTime;
      uniform float uQuesting;
      uniform float uDeathCurl;
      uniform float uTwitch;
      uniform float uRxBody;
      uniform float uRzBody;
    ` + shader.vertexShader;

    shader.vertexShader = shader.vertexShader.replace(
      '#include <begin_vertex>',
      `
      #include <begin_vertex>
      vec2 rel = vec2(transformed.x / uRxBody, (transformed.z - 0.03) / uRzBody);
      float rBody = length(rel);
      float legMask = smoothstep(0.88, 1.38, rBody);

      if (legMask > 0.001) {
        float side = transformed.x >= 0.0 ? 1.0 : -1.0;
        // 4 bacak çifti için Z konumuna göre yumuşak sektör (0=ön, 1=orta-ön, 2=orta-arka, 3=arka)
        float zNorm = clamp((transformed.z + 0.42) / 0.84, 0.0, 1.0);
        float pairSlot = floor(zNorm * 3.99);
        float pairEven = mod(pairSlot, 2.0);
        // Alternatif tetrapod yürüyüş fazı: (L0, R1, L2, R3) vs (R0, L1, R2, L3)
        float groupPhase = ((pairEven < 0.5 && side < 0.0) || (pairEven >= 0.5 && side > 0.0)) ? 0.0 : 3.14159;

        float ph = uStridePhase + groupPhase + pairSlot * 0.22;
        float swing = sin(ph);
        float lift = max(0.0, cos(ph));

        // Bacak ucu daha fazla hareket eder, gövde bağlantısı sabit kalır
        float tipWeight = legMask * clamp((rBody - 0.85) * 0.85, 0.0, 1.35);

        // 1) İleri-geri adım süpürme & yerden kalkma (sıfır kaymalı tetrapod yürüyüş)
        transformed.z += swing * 0.052 * tipWeight * uNormSpeed;
        transformed.x += side * lift * 0.016 * tipWeight * uNormSpeed;
        transformed.y += lift * 0.048 * tipWeight * uNormSpeed;

        // 2) Ön Çift-1 bacaklarla Haller organı CO₂/ısı yoklama (duraklarken havaya kalkıp sallanma!)
        float frontMask = smoothstep(-0.04, -0.22, transformed.z) * legMask;
        if (frontMask > 0.01 && uQuesting > 0.01) {
          float qWave = sin(uQuestTime * 6.8 + side * 1.25);
          transformed.y += (0.075 + qWave * 0.038) * frontMask * uQuesting;
          transformed.z -= (0.025 + qWave * 0.018) * frontMask * uQuesting;
        }

        // 3) 445 nm Lazer isabetinde bacakların merkeze ve yukarı büzülmesi (Death-Curl)
        if (uDeathCurl > 0.001) {
          float jit = sin(uQuestTime * 62.0 + pairSlot * 2.3 + side) * 0.018 * uTwitch;
          transformed.x *= mix(1.0, 0.52, uDeathCurl * legMask) + jit;
          transformed.z *= mix(1.0, 0.62, uDeathCurl * legMask) + jit;
          transformed.y += (0.068 * legMask + abs(jit)) * uDeathCurl;
        }
      }
      `
    );
  };

  const bodyMesh = new THREE.Mesh(geo, tickMat);
  bodyMesh.castShadow = true;
  bodyMesh.receiveShadow = true;
  bodyRig.add(bodyMesh);

  // Yumuşak temas gölgesi (mat ve çimen üzerinde gerçekçi derinlik)
  const shadow = new THREE.Mesh(
    shadowGeo,
    new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false })
  );
  shadow.position.y = 0.004;
  root.add(shadow);

  return {
    root,
    bodyRig,
    hitMesh: bodyMesh,
    tintMaterials: [tickMat],
    legs: [],
    antennae: [],
    shaderUniforms: uniforms,
    gaitType: 'tick',
    baseBodyY: 0.012,
  };
}

function buildArticulatedLadybug() {
  const root = new THREE.Group();
  const bodyRig = new THREE.Group();
  bodyRig.position.y = 0.065;
  root.add(bodyRig);

  const elytraMat = new THREE.MeshPhysicalMaterial({
    map: createLadybugElytraTexture(),
    roughness: 0.14,
    metalness: 0.04,
    clearcoat: 1.0,
    clearcoatRoughness: 0.06,
  });
  const blackMat = new THREE.MeshPhysicalMaterial({
    color: 0x16181f,
    roughness: 0.25,
    clearcoat: 0.75,
  });
  const whiteMat = new THREE.MeshStandardMaterial({ color: 0xf4f4ec, roughness: 0.4 });

  // Yarım küre kubbeli parlak kırmızı elytra
  const domeGeo = createDorsalBodyGeometry(0.32, 0.25, 0.36, 0.04, 0.18);
  const domeMesh = new THREE.Mesh(domeGeo, elytraMat);
  domeMesh.position.z = 0.04;
  domeMesh.castShadow = true;
  bodyRig.add(domeMesh);

  // Siyah Pronotum + 2 beyaz yanak lekesi + Kafa
  const pronotum = new THREE.Mesh(createDorsalBodyGeometry(0.22, 0.14, 0.13, 0.05, 0.25), blackMat);
  pronotum.position.set(0, 0.01, -0.26);
  pronotum.castShadow = true;
  bodyRig.add(pronotum);

  for (const sd of [-1, 1]) {
    const cheek = new THREE.Mesh(new THREE.SphereGeometry(0.045, 10, 8), whiteMat);
    cheek.scale.set(1.0, 0.55, 0.85);
    cheek.position.set(sd * 0.14, 0.06, -0.28);
    bodyRig.add(cheek);
  }

  const head = new THREE.Mesh(new THREE.SphereGeometry(0.10, 14, 10), blackMat);
  head.scale.set(1.1, 0.72, 0.8);
  head.position.set(0, 0.01, -0.37);
  bodyRig.add(head);

  // 2 Küçük Hareketli Anten
  const antennae = [];
  for (const sd of [-1, 1]) {
    const piv = new THREE.Group();
    piv.position.set(sd * 0.055, 0.01, -0.43);
    const ant = new THREE.Mesh(new THREE.CapsuleGeometry(0.010, 0.09, 4, 6), blackMat);
    ant.rotation.x = Math.PI / 2 - 0.2;
    ant.rotation.z = -sd * 0.35;
    ant.position.set(sd * 0.022, 0.01, -0.045);
    piv.add(ant);
    bodyRig.add(piv);
    antennae.push({ pivot: piv, side: sd });
  }

  // 6 Eklemli Bacak (Tripod yürüyüşü)
  const legs = [];
  const pairs = [
    { attachX: 0.20, attachY: -0.02, attachZ: -0.20, femurLen: 0.14, tibiaLen: 0.13, tarsusLen: 0.08, radius: 0.016, baseYaw: 0.52, baseFemurZ: 0.18, baseTibiaZ: -0.62, baseTarsusZ: -0.2, yawAmp: 0.24, liftAmp: 0.18 },
    { attachX: 0.25, attachY: -0.02, attachZ: 0.02, femurLen: 0.15, tibiaLen: 0.14, tarsusLen: 0.08, radius: 0.016, baseYaw: 0.0, baseFemurZ: 0.18, baseTibiaZ: -0.62, baseTarsusZ: -0.2, yawAmp: 0.24, liftAmp: 0.18 },
    { attachX: 0.22, attachY: -0.02, attachZ: 0.22, femurLen: 0.16, tibiaLen: 0.15, tarsusLen: 0.09, radius: 0.016, baseYaw: -0.52, baseFemurZ: 0.18, baseTibiaZ: -0.62, baseTarsusZ: -0.2, yawAmp: 0.24, liftAmp: 0.18 },
  ];
  pairs.forEach((ps, pIdx) => {
    for (const side of [-1, 1]) {
      const isA = (pIdx % 2 === 0 && side === -1) || (pIdx % 2 === 1 && side === 1);
      const leg = createArticulatedLeg(side, { ...ps, pairIdx: pIdx, groupPhase: isA ? 0 : Math.PI }, blackMat);
      bodyRig.add(leg.coxaPivot);
      legs.push(leg);
    }
  });

  const shadow = new THREE.Mesh(shadowGeo, new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false }));
  shadow.position.y = 0.005;
  root.add(shadow);

  return {
    root,
    bodyRig,
    hitMesh: domeMesh,
    tintMaterials: [elytraMat, blackMat],
    legs,
    antennae,
    gaitType: 'ladybug',
    baseBodyY: 0.065,
  };
}

function buildArticulatedSpider() {
  const root = new THREE.Group();
  const bodyRig = new THREE.Group();
  bodyRig.position.y = 0.125; // Uzun kemerli örümcek bacakları üzerinde yüksek duruş!
  root.add(bodyRig);

  const spMat = new THREE.MeshStandardMaterial({
    map: loadTex('/static/specimens/bodies/garden_spider_albedo.jpg', true),
    normalMap: loadTex('/static/specimens/bodies/garden_spider_normal.jpg', false),
    roughness: 0.78,
    metalness: 0.02,
  });
  const legMat = new THREE.MeshStandardMaterial({
    map: createBandedLegTexture('#574b39', '#2b241b', true),
    roughness: 0.74,
  });
  const eyeMat = new THREE.MeshPhysicalMaterial({ color: 0x050508, roughness: 0.05, clearcoat: 1.0 });

  // Abdomen (Opisthosoma) + Prosoma (Cephalothorax)
  const abdomen = new THREE.Mesh(createDorsalBodyGeometry(0.165, 0.135, 0.23, 0.08, 0.75), spMat);
  abdomen.position.set(0, 0.02, 0.21);
  abdomen.castShadow = true;

  const prosoma = new THREE.Mesh(createDorsalBodyGeometry(0.135, 0.105, 0.165, 0.10, 0.65), spMat);
  prosoma.position.set(0, 0.005, -0.11);
  prosoma.castShadow = true;
  bodyRig.add(abdomen, prosoma);

  // 4 Parlak Siyah Örümcek Gözü + 2 Pedipalp
  for (const ex of [-0.042, -0.015, 0.015, 0.042]) {
    const eye = new THREE.Mesh(new THREE.SphereGeometry(Math.abs(ex) < 0.02 ? 0.018 : 0.012, 8, 6), eyeMat);
    eye.position.set(ex, 0.032, -0.258);
    bodyRig.add(eye);
  }

  const pedipalps = [];
  for (const sd of [-1, 1]) {
    const piv = new THREE.Group();
    piv.position.set(sd * 0.06, -0.01, -0.24);
    const pp = new THREE.Mesh(new THREE.CapsuleGeometry(0.014, 0.12, 4, 6), legMat);
    pp.rotation.x = Math.PI / 2 + 0.28;
    pp.position.set(sd * 0.02, -0.02, -0.06);
    piv.add(pp);
    bodyRig.add(piv);
    pedipalps.push({ pivot: piv, side: sd });
  }

  // 8 Uzun Yüksek Kemerli Örümcek Bacağı!
  const legs = [];
  const pairs = [
    { attachX: 0.10, attachY: -0.01, attachZ: -0.19, femurLen: 0.28, tibiaLen: 0.29, tarsusLen: 0.17, radius: 0.016, baseYaw: 0.78, baseFemurZ: 0.56, baseTibiaZ: -0.96, baseTarsusZ: -0.26, yawAmp: 0.30, liftAmp: 0.30 },
    { attachX: 0.115, attachY: -0.01, attachZ: -0.12, femurLen: 0.26, tibiaLen: 0.27, tarsusLen: 0.16, radius: 0.015, baseYaw: 0.28, baseFemurZ: 0.54, baseTibiaZ: -0.96, baseTarsusZ: -0.26, yawAmp: 0.28, liftAmp: 0.28 },
    { attachX: 0.115, attachY: -0.01, attachZ: -0.05, femurLen: 0.25, tibiaLen: 0.26, tarsusLen: 0.16, radius: 0.015, baseYaw: -0.25, baseFemurZ: 0.54, baseTibiaZ: -0.96, baseTarsusZ: -0.26, yawAmp: 0.28, liftAmp: 0.28 },
    { attachX: 0.10, attachY: -0.01, attachZ: 0.02, femurLen: 0.31, tibiaLen: 0.32, tarsusLen: 0.18, radius: 0.016, baseYaw: -0.82, baseFemurZ: 0.58, baseTibiaZ: -0.98, baseTarsusZ: -0.24, yawAmp: 0.30, liftAmp: 0.30 },
  ];
  pairs.forEach((ps, pIdx) => {
    for (const side of [-1, 1]) {
      const isA = (pIdx % 2 === 0 && side === -1) || (pIdx % 2 === 1 && side === 1);
      const leg = createArticulatedLeg(side, { ...ps, pairIdx: pIdx, groupPhase: isA ? 0 : Math.PI }, legMat);
      bodyRig.add(leg.coxaPivot);
      legs.push(leg);
    }
  });

  const shadow = new THREE.Mesh(shadowGeo, new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false }));
  shadow.scale.set(1.25, 1.25, 1.25);
  shadow.position.y = 0.005;
  root.add(shadow);

  return {
    root,
    bodyRig,
    hitMesh: abdomen,
    tintMaterials: [spMat, legMat],
    legs,
    antennae: pedipalps,
    gaitType: 'spider',
    baseBodyY: 0.125,
  };
}

function buildArticulatedAnt() {
  const root = new THREE.Group();
  const bodyRig = new THREE.Group();
  bodyRig.position.y = 0.095;
  root.add(bodyRig);

  const darkMat = new THREE.MeshPhysicalMaterial({ color: 0x261510, roughness: 0.26, clearcoat: 0.72 });
  const thoraxMat = new THREE.MeshPhysicalMaterial({ color: 0x7c2d16, roughness: 0.32, clearcoat: 0.55 });

  // 3 Segmentli Karınca Gövdesi (Kafa + Kızıl Göğüs + Parlak Siyah Karın)
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.088, 14, 10), darkMat);
  head.scale.set(0.95, 0.78, 1.15);
  head.position.set(0, 0.015, -0.28);
  head.castShadow = true;

  const thorax = new THREE.Mesh(new THREE.CapsuleGeometry(0.058, 0.16, 6, 10), thoraxMat);
  thorax.rotation.x = Math.PI / 2;
  thorax.position.set(0, 0.01, -0.05);
  thorax.castShadow = true;

  const gaster = new THREE.Mesh(new THREE.SphereGeometry(0.125, 16, 12), darkMat);
  gaster.scale.set(0.92, 0.82, 1.38);
  gaster.position.set(0, 0.025, 0.24);
  gaster.castShadow = true;

  bodyRig.add(head, thorax, gaster);

  // 2 Dirsekli Hareketli Karınca Anteni
  const antennae = [];
  for (const sd of [-1, 1]) {
    const piv = new THREE.Group();
    piv.position.set(sd * 0.04, 0.02, -0.35);
    const scape = new THREE.Mesh(new THREE.CapsuleGeometry(0.008, 0.11, 4, 6), darkMat);
    scape.rotation.x = Math.PI / 2 - 0.35;
    scape.rotation.z = -sd * 0.55;
    scape.position.set(sd * 0.045, 0.02, -0.045);
    const tip = new THREE.Mesh(new THREE.CapsuleGeometry(0.006, 0.11, 4, 6), darkMat);
    tip.rotation.x = Math.PI / 2 + 0.15;
    tip.rotation.z = -sd * 0.15;
    tip.position.set(sd * 0.095, 0.025, -0.13);
    piv.add(scape, tip);
    bodyRig.add(piv);
    antennae.push({ pivot: piv, side: sd });
  }

  // 6 Hızlı Tripod Karınca Bacağı
  const legs = [];
  const pairs = [
    { attachX: 0.055, attachY: -0.015, attachZ: -0.12, femurLen: 0.16, tibiaLen: 0.17, tarsusLen: 0.10, radius: 0.012, baseYaw: 0.65, baseFemurZ: 0.42, baseTibiaZ: -0.84, baseTarsusZ: -0.22, yawAmp: 0.34, liftAmp: 0.26 },
    { attachX: 0.058, attachY: -0.015, attachZ: -0.04, femurLen: 0.17, tibiaLen: 0.18, tarsusLen: 0.10, radius: 0.012, baseYaw: 0.02, baseFemurZ: 0.42, baseTibiaZ: -0.84, baseTarsusZ: -0.22, yawAmp: 0.34, liftAmp: 0.26 },
    { attachX: 0.055, attachY: -0.015, attachZ: 0.04, femurLen: 0.20, tibiaLen: 0.22, tarsusLen: 0.12, radius: 0.012, baseYaw: -0.68, baseFemurZ: 0.44, baseTibiaZ: -0.86, baseTarsusZ: -0.22, yawAmp: 0.36, liftAmp: 0.26 },
  ];
  pairs.forEach((ps, pIdx) => {
    for (const side of [-1, 1]) {
      const isA = (pIdx % 2 === 0 && side === -1) || (pIdx % 2 === 1 && side === 1);
      const leg = createArticulatedLeg(side, { ...ps, pairIdx: pIdx, groupPhase: isA ? 0 : Math.PI }, thoraxMat);
      bodyRig.add(leg.coxaPivot);
      legs.push(leg);
    }
  });

  const shadow = new THREE.Mesh(shadowGeo, new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false }));
  shadow.position.y = 0.005;
  root.add(shadow);

  return {
    root,
    bodyRig,
    hitMesh: gaster,
    tintMaterials: [darkMat, thoraxMat],
    legs,
    antennae,
    gaitType: 'ant',
    baseBodyY: 0.095,
  };
}

function buildArticulatedMite() {
  const root = new THREE.Group();
  const bodyRig = new THREE.Group();
  bodyRig.position.y = 0.07;
  root.add(bodyRig);

  const miteMat = new THREE.MeshStandardMaterial({
    map: loadTex('/static/specimens/bodies/velvet_mite_albedo.jpg', true),
    normalMap: loadTex('/static/specimens/bodies/velvet_mite_normal.jpg', false),
    roughness: 0.88, // Kadife doku (parlak değil!)
    metalness: 0.0,
  });
  const legMat = new THREE.MeshStandardMaterial({ color: 0xc9241b, roughness: 0.82 });

  const bodyMesh = new THREE.Mesh(createDorsalBodyGeometry(0.27, 0.19, 0.34, 0.12, 0.55), miteMat);
  bodyMesh.castShadow = true;
  bodyRig.add(bodyMesh);

  const legs = [];
  const pairs = [
    { attachX: 0.20, attachY: -0.02, attachZ: -0.22, femurLen: 0.15, tibiaLen: 0.14, tarsusLen: 0.09, radius: 0.017, baseYaw: 0.72, baseFemurZ: 0.24, baseTibiaZ: -0.62, baseTarsusZ: -0.2, yawAmp: 0.26, liftAmp: 0.22, isFrontSensor: true },
    { attachX: 0.24, attachY: -0.02, attachZ: -0.08, femurLen: 0.14, tibiaLen: 0.13, tarsusLen: 0.08, radius: 0.016, baseYaw: 0.22, baseFemurZ: 0.22, baseTibiaZ: -0.62, baseTarsusZ: -0.2, yawAmp: 0.24, liftAmp: 0.20 },
    { attachX: 0.24, attachY: -0.02, attachZ: 0.08, femurLen: 0.14, tibiaLen: 0.13, tarsusLen: 0.08, radius: 0.016, baseYaw: -0.26, baseFemurZ: 0.22, baseTibiaZ: -0.62, baseTarsusZ: -0.2, yawAmp: 0.24, liftAmp: 0.20 },
    { attachX: 0.20, attachY: -0.02, attachZ: 0.22, femurLen: 0.15, tibiaLen: 0.14, tarsusLen: 0.09, radius: 0.016, baseYaw: -0.72, baseFemurZ: 0.24, baseTibiaZ: -0.62, baseTarsusZ: -0.2, yawAmp: 0.26, liftAmp: 0.20 },
  ];
  pairs.forEach((ps, pIdx) => {
    for (const side of [-1, 1]) {
      const isA = (pIdx % 2 === 0 && side === -1) || (pIdx % 2 === 1 && side === 1);
      const leg = createArticulatedLeg(side, { ...ps, pairIdx: pIdx, groupPhase: isA ? 0 : Math.PI }, legMat);
      bodyRig.add(leg.coxaPivot);
      legs.push(leg);
    }
  });

  const shadow = new THREE.Mesh(shadowGeo, new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false }));
  shadow.position.y = 0.005;
  root.add(shadow);

  return {
    root,
    bodyRig,
    hitMesh: bodyMesh,
    tintMaterials: [miteMat, legMat],
    legs,
    antennae: [],
    gaitType: 'mite',
    baseBodyY: 0.07,
  };
}

function build3DDryLeaf(spec) {
  const root = new THREE.Group();
  const bodyRig = new THREE.Group();
  bodyRig.position.y = 0.018;
  root.add(bodyRig);

  const geo = new THREE.PlaneGeometry(0.85, 0.95, 10, 10);
  geo.rotateX(-Math.PI / 2);
  const p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), z = p.getZ(i);
    // Kuru yaprağın doğal kenar kıvrımı
    p.setY(i, (x * x) * 0.42 + Math.sin(z * 4.5) * 0.035);
  }
  geo.computeVertexNormals();

  const mat = new THREE.MeshStandardMaterial({
    map: loadTex(spec.sprite_url, true),
    transparent: true,
    alphaTest: 0.2,
    roughness: 0.92,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  bodyRig.add(mesh);

  return {
    root,
    bodyRig,
    hitMesh: mesh,
    tintMaterials: [mat],
    legs: [],
    antennae: [],
    gaitType: 'debris',
    baseBodyY: 0.018,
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
export function createCreatureRig(spec) {
  if (spec.id && spec.id.startsWith('custom_')) return buildCustomPhotoCreature(spec);
  if (spec.category === 'tick') return buildArticulatedTick(spec);
  if (spec.category === 'mite') return buildArticulatedMite();
  if (spec.category === 'debris') return build3DDryLeaf(spec);
  if (spec.id === 'ladybug_insect') return buildArticulatedLadybug();
  if (spec.id === 'garden_spider') return buildArticulatedSpider();
  if (spec.id === 'field_ant') return buildArticulatedAnt();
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
  rig.root.rotation.y = entity.ang + Math.PI;

  applyLegKinematics(entity, normSpeed, simTime, false);
}

function applyLegKinematics(entity, normSpeed, simTime, twitching = false) {
  const rig = entity.rig;
  const curl = entity.deathCurl || 0;
  const phase = entity.stridePhase;
  const isQuesting = (rig.gaitType === 'tick' || rig.gaitType === 'mite') && normSpeed < 0.15 && curl < 0.05;

  // Gövde mikro salınımı (yürürken hafif pitch/roll + death-curl'de yere çökme)
  const bob = Math.sin(phase * 2) * 0.012 * normSpeed;
  const roll = Math.sin(phase) * 0.045 * normSpeed;
  const questPitch = isQuesting ? 0.07 + Math.sin(entity.questTime * 3.5) * 0.025 : 0;
  rig.bodyRig.position.y = rig.baseBodyY * (1.0 - curl * 0.45) + bob;
  rig.bodyRig.rotation.z = roll;
  rig.bodyRig.rotation.x = questPitch - curl * 0.06;

  // Gerçek-fotoğraf 3B kene için GPU iskelet bacak shader uniform'larını besle
  if (rig.shaderUniforms) {
    const u = rig.shaderUniforms;
    u.uStridePhase.value = phase;
    u.uNormSpeed.value = normSpeed;
    u.uQuestTime.value = entity.questTime;
    u.uQuesting.value = isQuesting ? 1.0 : 0.0;
    u.uDeathCurl.value = curl;
    u.uTwitch.value = twitching ? 1.0 : 0.0;
  }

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
      yaw += leg.side * (0.28 + qWave * 0.16);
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