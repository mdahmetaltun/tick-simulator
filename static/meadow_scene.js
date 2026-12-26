import * as THREE from './vendor/three.module.min.js';
import { RGBELoader } from './vendor/RGBELoader.js';
import { createGround } from './meadow_ground.js';
import { createVegetation } from './meadow_plants.js';

// ============================================================================
// Fotogerçekçi 3B Çayır, 2K Poly Haven PBR Zemin, 2K HDRI IBL,
// KeneLazer Cihazı (zemin: meadow_ground.js, bitkiler: meadow_plants.js)
// ============================================================================

export const MAT_SIZE = 0.70;
export const MAT_HALF = MAT_SIZE / 2;
export const HEAD_HEIGHT = 1.00;

// ---- Yardımcı: 2K PBR Doku Yükleyici ----
const texLoader = new THREE.TextureLoader();

export function loadPBRSet(prefix, repeatX, repeatY, maxAniso = 8) {
  const prep = (url, isColor = false) => {
    const t = texLoader.load(url);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(repeatX, repeatY);
    t.anisotropy = maxAniso;
    if (isColor) t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
  return {
    map: prep(`/static/pbr/${prefix}_diff.jpg`, true),
    normalMap: prep(`/static/pbr/${prefix}_nor.jpg`, false),
    roughnessMap: prep(`/static/pbr/${prefix}_rough.jpg`, false),
    aoMap: prep(`/static/pbr/${prefix}_ao.jpg`, false),
  };
}

// ---- Zemin Yüksekliği Fonksiyonu (Mat çevresi düz, dışarısı doğal çayır tepeleri) ----
export function getTerrainHeight(x, z) {
  const distFromFlat = Math.max(Math.abs(x) - 0.44, Math.abs(z) - 0.44, 0);
  if (distFromFlat <= 0) return 0;
  const blend = Math.min(1, distFromFlat * 1.45);
  const smooth = blend * blend * (3 - 2 * blend);
  const macro =
    Math.sin(x * 0.95 + 0.4) * Math.cos(z * 0.85 - 0.3) * 0.16 +
    Math.sin(x * 2.1 - z * 1.7) * 0.045;
  const micro = Math.sin(x * 6.4 + z * 5.2) * 0.012;
  return (macro + micro) * smooth;
}

// Dokuma matın yüzey yüksekliği: kumaş, ısı halkası ve canlıların ayakları aynı
// fonksiyonu kullanır (köşelerde yere sıfırlanan 1-2 mm doğal kumaş dalgalanması)
export function getMatHeight(x, z) {
  const edgeDist = Math.max(Math.abs(x), Math.abs(z)) / MAT_HALF;
  const wrinkle =
    Math.sin(x * 18.0 + z * 9.0) * 0.0011 +
    Math.cos(z * 14.0 - x * 11.0) * 0.0009;
  const edgeCurl = edgeDist > 0.88 ? Math.pow((edgeDist - 0.88) / 0.12, 2) * 0.0045 : 0;
  return 0.0035 + wrinkle * (1.0 - edgeDist * 0.4) + edgeCurl;
}

// ============================================================================
// 3. FOTOGERÇEKÇİ 0,70 × 0,70 m DOKUMA KETEN MAT ÖRTÜ
// ============================================================================

export function buildRealisticTargetMat(canvasPBR, metalPBR) {
  const matGroup = new THREE.Group();

  // Doğal hafif dalgalı / kırışık dokuma kumaş geometrisi
  const geo = new THREE.PlaneGeometry(MAT_SIZE, MAT_SIZE, 48, 48);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    pos.setY(i, getMatHeight(pos.getX(i), pos.getZ(i)));
  }
  geo.computeVertexNormals();
  // AO map için uv2
  geo.setAttribute('uv2', geo.attributes.uv);

  const canvasMat = new THREE.MeshStandardMaterial({
    map: canvasPBR.map,
    normalMap: canvasPBR.normalMap,
    normalScale: new THREE.Vector2(0.85, 0.85),
    roughnessMap: canvasPBR.roughnessMap,
    aoMap: canvasPBR.aoMap,
    aoMapIntensity: 0.45,
    color: new THREE.Color(0xede1c7), // Doğal sıcak krem dokuma kanvas (hd-model-genel tonu)
    roughness: 0.92,
    metalness: 0.0,
    side: THREE.DoubleSide,
  });

  const fabricMesh = new THREE.Mesh(geo, canvasMat);
  fabricMesh.receiveShadow = true;
  fabricMesh.castShadow = true;
  matGroup.add(fabricMesh);

  // Kumaş altı yumuşak temas gölgesi (toprağa tam oturma hissi)
  const aoShadow = new THREE.Mesh(
    new THREE.PlaneGeometry(MAT_SIZE + 0.04, MAT_SIZE + 0.04),
    new THREE.MeshBasicMaterial({
      color: 0x050804,
      transparent: true,
      opacity: 0.36,
      depthWrite: false,
    })
  );
  aoShadow.rotation.x = -Math.PI / 2;
  aoShadow.position.y = 0.0012;
  matGroup.add(aoShadow);

  // 4 Galvanizli Çelik Sabitleme Kazık Çivisi + Pul
  const steelMat = new THREE.MeshStandardMaterial({
    map: metalPBR.map,
    normalMap: metalPBR.normalMap,
    roughnessMap: metalPBR.roughnessMap,
    color: 0xcbd2de,
    metalness: 0.85,
    roughness: 0.28,
  });
  const shaftGeo = new THREE.CylinderGeometry(0.0042, 0.0035, 0.036, 14);
  const headGeo = new THREE.CylinderGeometry(0.0095, 0.0095, 0.0045, 16);
  const washerGeo = new THREE.CylinderGeometry(0.014, 0.014, 0.0018, 18);

  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const px = sx * 0.318;
      const pz = sz * 0.318;
      const shaft = new THREE.Mesh(shaftGeo, steelMat);
      shaft.position.set(px, 0.017, pz);
      shaft.castShadow = true;
      const head = new THREE.Mesh(headGeo, steelMat);
      head.position.set(px, 0.036, pz);
      head.castShadow = true;
      const washer = new THREE.Mesh(washerGeo, steelMat);
      washer.position.set(px, 0.006, pz);
      matGroup.add(shaft, head, washer);
    }
  }

  // Merkez CO₂ Mikro-Nozül + 38 °C Isı Halkası
  const nozzle = new THREE.Mesh(
    new THREE.CylinderGeometry(0.009, 0.013, 0.009, 18),
    new THREE.MeshStandardMaterial({ color: 0x202736, metalness: 0.65, roughness: 0.35 })
  );
  nozzle.position.y = 0.007;
  nozzle.castShadow = true;
  matGroup.add(nozzle);

  // Halka kumaşa serilir; düz bir düzlem olsaydı canlıların bacaklarını örterdi
  const ringGeo = new THREE.RingGeometry(0.02, 0.145, 48, 8);
  ringGeo.rotateX(-Math.PI / 2);
  const ringPos = ringGeo.attributes.position;
  for (let i = 0; i < ringPos.count; i++) {
    ringPos.setY(i, getMatHeight(ringPos.getX(i), ringPos.getZ(i)) + 0.0003);
  }
  const thermalRing = new THREE.Mesh(
    ringGeo,
    new THREE.MeshBasicMaterial({
      color: 0xffb627,
      transparent: true,
      opacity: 0.11,
      side: THREE.DoubleSide,
      depthWrite: false,
    })
  );
  matGroup.add(thermalRing);

  return { matGroup, thermalRing };
}

// ============================================================================
// 4. FOTOGERÇEKÇİ KENELAZER SAHA CİHAZI (hd-model-genel.jpg FİDELİTESİ!)
// ============================================================================

function createSolarCellTexture() {
  const c = document.createElement('canvas');
  c.width = 512; c.height = 384;
  const x = c.getContext('2d');
  x.fillStyle = '#0c1836';
  x.fillRect(0, 0, 512, 384);

  const cols = 6, rows = 4;
  const pad = 6;
  const cw = (512 - pad * (cols + 1)) / cols;
  const ch = (384 - pad * (rows + 1)) / rows;

  for (let r = 0; r < rows; r++) {
    for (let col = 0; col < cols; col++) {
      const cx = pad + col * (cw + pad);
      const cy = pad + r * (ch + pad);
      const grad = x.createLinearGradient(cx, cy, cx + cw, cy + ch);
      grad.addColorStop(0, '#132756');
      grad.addColorStop(0.5, '#1b356e');
      grad.addColorStop(1, '#0e1d42');
      x.fillStyle = grad;
      x.fillRect(cx, cy, cw, ch);
      // Gümüş busbar iletken hatları
      x.fillStyle = 'rgba(205, 220, 245, 0.45)';
      x.fillRect(cx + cw * 0.28, cy, 1.5, ch);
      x.fillRect(cx + cw * 0.72, cy, 1.5, ch);
      // İnce parmak ızgaraları
      x.fillStyle = 'rgba(180, 205, 240, 0.12)';
      for (let fy = cy + 6; fy < cy + ch; fy += 7) {
        x.fillRect(cx, fy, cw, 0.8);
      }
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

export function createLaserWarningTexture() {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 128;
  const x = c.getContext('2d');
  x.fillStyle = '#e4e8f0';
  x.fillRect(0, 0, 256, 128);
  // Sarı ISO Sınıf 4 Lazer üçgeni
  x.fillStyle = '#f5c418';
  x.strokeStyle = '#111';
  x.lineWidth = 5;
  x.beginPath();
  x.moveTo(46, 36); x.lineTo(74, 86); x.lineTo(18, 86); x.closePath();
  x.fill(); x.stroke();
  // Lazer yıldızı
  x.fillStyle = '#111';
  x.beginPath(); x.arc(46, 70, 5, 0, Math.PI * 2); x.fill();
  x.fillStyle = '#253048';
  x.font = '700 13px monospace';
  x.fillText('CLASS 4 · 445nm 2W', 86, 56);
  x.fillStyle = '#5c6882';
  x.font = '600 11px monospace';
  x.fillText('KENELAZER IP65', 86, 76);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export function buildPhotorealisticHardware(metalPBR) {
  const hardwareGroup = new THREE.Group();

  const aluMat = new THREE.MeshStandardMaterial({
    map: metalPBR.map,
    normalMap: metalPBR.normalMap,
    roughnessMap: metalPBR.roughnessMap,
    color: 0xc2cbd9,
    metalness: 0.84,
    roughness: 0.30,
  });
  const whiteCoatMat = new THREE.MeshStandardMaterial({
    color: 0xe6eaf2,
    metalness: 0.14,
    roughness: 0.36,
  });
  const darkAnodMat = new THREE.MeshStandardMaterial({
    color: 0x1a202c,
    metalness: 0.65,
    roughness: 0.38,
  });
  const cableMat = new THREE.MeshStandardMaterial({
    color: 0x12151c,
    roughness: 0.62,
    metalness: 0.08,
  });

  // 1) Ø40 mm Alüminyum Ana Kazık + Üst Kapak
  const stake = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 1.38, 24), aluMat);
  stake.position.set(-0.56, 0.66, 0);
  stake.castShadow = true;
  stake.receiveShadow = true;
  hardwareGroup.add(stake);

  const stakeCap = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.024, 0.015, 24), darkAnodMat);
  stakeCap.position.set(-0.56, 1.355, 0);
  hardwareGroup.add(stakeCap);

  // Kelepçe bilezikleri
  for (const cy of [0.46, 0.62, 0.90, 1.14]) {
    const clamp = new THREE.Mesh(new THREE.CylinderGeometry(0.027, 0.027, 0.032, 20), aluMat);
    clamp.position.set(-0.56, cy, 0);
    hardwareGroup.add(clamp);
  }

  // 2) Yatay 400 mm Kol + Çapraz Destek Payandası
  const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.016, 0.62, 20), aluMat);
  arm.rotation.z = Math.PI / 2;
  arm.position.set(-0.25, 1.14, 0);
  arm.castShadow = true;
  hardwareGroup.add(arm);

  const strut = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.020, 0.016), aluMat);
  strut.position.set(-0.41, 1.00, 0);
  strut.rotation.z = 0.66;
  strut.castShadow = true;
  hardwareGroup.add(strut);

  // 3) IP65 LiFePO4 Akü & Kontrol Kutusu (kazık üzerinde)
  const batBox = new THREE.Mesh(new THREE.BoxGeometry(0.125, 0.19, 0.155), whiteCoatMat);
  batBox.position.set(-0.64, 0.54, 0);
  batBox.castShadow = true;
  batBox.receiveShadow = true;
  hardwareGroup.add(batBox);

  // 4) Kıvrımlı Siyah Güç / Veri Kabloları + PG9 Rakorları
  const cableCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.58, 0.54, 0.04),
    new THREE.Vector3(-0.53, 0.72, 0.045),
    new THREE.Vector3(-0.52, 1.08, 0.035),
    new THREE.Vector3(-0.34, 1.10, 0.02),
    new THREE.Vector3(-0.15, 1.02, 0.02),
  ]);
  const cableMesh = new THREE.Mesh(new THREE.TubeGeometry(cableCurve, 28, 0.0055, 8, false), cableMat);
  cableMesh.castShadow = true;
  hardwareGroup.add(cableMesh);

  // 5) 80 W Monokristal Güneş Paneli (15° eğik, cam yansımalı)
  const solarGroup = new THREE.Group();
  solarGroup.position.set(-0.04, 1.31, 0);
  solarGroup.rotation.z = -0.26;
  solarGroup.rotation.x = 0.08;

  const sFrame = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.018, 0.34), aluMat);
  sFrame.castShadow = true;
  const sCells = new THREE.Mesh(
    new THREE.PlaneGeometry(0.435, 0.315),
    new THREE.MeshPhysicalMaterial({
      map: createSolarCellTexture(),
      roughness: 0.12,
      metalness: 0.25,
      clearcoat: 1.0,
      clearcoatRoughness: 0.08,
    })
  );
  sCells.rotation.x = -Math.PI / 2;
  sCells.position.y = 0.010;

  const sMount = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.15, 0.05), aluMat);
  sMount.position.set(0, -0.08, 0);
  solarGroup.add(sFrame, sCells, sMount);
  hardwareGroup.add(solarGroup);

  // 6) IP65 Optik Kafa (220 × 110 × 160 mm) + ISO Lazer Etiketi
  const warnTex = createLaserWarningTexture();
  const sideMat = new THREE.MeshStandardMaterial({ map: warnTex, roughness: 0.35, metalness: 0.12 });
  const headMaterials = [
    darkAnodMat, // +X
    darkAnodMat, // -X
    whiteCoatMat, // +Y
    darkAnodMat, // -Y
    sideMat, // +Z (ön yan yüz: lazer uyarı etiketi!)
    sideMat, // -Z
  ];
  const headBox = new THREE.Mesh(new THREE.BoxGeometry(0.23, 0.115, 0.165), headMaterials);
  headBox.position.set(0, HEAD_HEIGHT, 0);
  headBox.castShadow = true;
  headBox.receiveShadow = true;
  hardwareGroup.add(headBox);

  // Kablo rakorları (sol yan yüzde)
  for (const gz of [-0.032, 0.032]) {
    const gland = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.013, 0.028, 12), darkAnodMat);
    gland.rotation.z = Math.PI / 2;
    gland.position.set(-0.126, HEAD_HEIGHT - 0.01, gz);
    hardwareGroup.add(gland);
  }

  // Üst Ribbed Amber/Kırmızı Durum Lambası
  const beaconBase = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.024, 0.014, 18), darkAnodMat);
  beaconBase.position.set(0.078, HEAD_HEIGHT + 0.064, 0);
  const beaconMat = new THREE.MeshStandardMaterial({
    color: 0x19e3c8,
    emissive: 0x19e3c8,
    emissiveIntensity: 1.8,
    roughness: 0.18,
    metalness: 0.1,
  });
  const beacon = new THREE.Mesh(new THREE.CylinderGeometry(0.017, 0.020, 0.038, 18), beaconMat);
  beacon.position.set(0.078, HEAD_HEIGHT + 0.088, 0);
  hardwareGroup.add(beaconBase, beacon);

  // CNC Eloksal 27° Mekanik Diyafram (Baffle)
  const baffleOuter = new THREE.Mesh(new THREE.CylinderGeometry(0.044, 0.058, 0.048, 28), darkAnodMat);
  baffleOuter.position.set(0, HEAD_HEIGHT - 0.072, 0);
  baffleOuter.castShadow = true;
  const baffleInner = new THREE.Mesh(
    new THREE.CylinderGeometry(0.036, 0.048, 0.050, 28, 1, true),
    new THREE.MeshBasicMaterial({ color: 0x05070e, side: THREE.BackSide })
  );
  baffleInner.position.set(0, HEAD_HEIGHT - 0.073, 0);
  hardwareGroup.add(baffleOuter, baffleInner);

  // 27° Yarı Saydam Optik Güvenlik Konisi (sadece 3B Orbit görünümünde)
  const coneRadius = Math.tan((27 * Math.PI) / 180) * (HEAD_HEIGHT - 0.08);
  const safetyCone = new THREE.Mesh(
    new THREE.ConeGeometry(coneRadius, HEAD_HEIGHT - 0.08, 40, 1, true),
    new THREE.MeshBasicMaterial({
      color: 0x7092ff,
      transparent: true,
      opacity: 0.065,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    })
  );
  safetyCone.position.set(0, (HEAD_HEIGHT - 0.08) / 2, 0);
  hardwareGroup.add(safetyCone);

  return { hardwareGroup, beaconMat, safetyCone };
}

// ============================================================================
// 5. ANA FOTOGERÇEKÇİ ORTAM YÖNETİCİSİ
// ============================================================================

export function createPhotorealisticEnvironment(scene, renderer) {
  const maxAniso = Math.min(16, renderer.capabilities.getMaxAnisotropy());

  // 2K Poly Haven PBR doku setlerini yükle
  const turfPBR = loadPBRSet('meadow_soil', 1, 1, maxAniso);       // kısa çim + kuru ot
  const forestLeavesPBR = loadPBRSet('forest_leaves', 1, 1, maxAniso);
  const canvasMatPBR = loadPBRSet('canvas_mat', 3.5, 3.5, maxAniso);
  const brushedMetalPBR = loadPBRSet('brushed_metal', 2, 2, maxAniso);

  // Geniş çayır arazisi (14 × 14 m): kırıntılı toprak + yer yer çim
  const ground = createGround({ height: getTerrainHeight, turf: turfPBR, leaves: forestLeavesPBR, matHalf: MAT_HALF, maxAniso });
  scene.add(ground.mesh);

  // Kontrast Dokuma Keten Mat
  const { matGroup, thermalRing } = buildRealisticTargetMat(canvasMatPBR, brushedMetalPBR);
  scene.add(matGroup);

  // Çimen, yonca, başak, papatya ve yerdeki döküntü
  const vegetation = createVegetation({ height: getTerrainHeight, matHalf: MAT_HALF });
  scene.add(vegetation.group);

  // Fotogerçekçi KeneLazer Saha Donanımı
  const { hardwareGroup, beaconMat, safetyCone } = buildPhotorealisticHardware(brushedMetalPBR);
  scene.add(hardwareGroup);

  // Işıklandırma (HDRI + Gerçek Güneş + Optik Kafa LED)
  const sunLight = new THREE.DirectionalLight(0xfff4df, 2.4);
  sunLight.position.set(2.4, 3.6, 1.8);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(2048, 2048);
  sunLight.shadow.camera.near = 0.3;
  sunLight.shadow.camera.far = 10;
  const ds = 1.6;
  sunLight.shadow.camera.left = -ds;
  sunLight.shadow.camera.right = ds;
  sunLight.shadow.camera.top = ds;
  sunLight.shadow.camera.bottom = -ds;
  sunLight.shadow.bias = -0.0001;
  sunLight.shadow.normalBias = 0.002; // metre; büyük değer milimetrik canlıların gölgesini siler
  scene.add(sunLight);

  const hemiLight = new THREE.HemisphereLight(0xcbe2ff, 0x2f3b1e, 0.55);
  scene.add(hemiLight);

  const headRingLight = new THREE.SpotLight(0xeef6ff, 0.4, 2.6, Math.PI * 0.30, 0.7, 1.2);
  headRingLight.position.set(0, HEAD_HEIGHT - 0.06, 0);
  headRingLight.target.position.set(0, 0, 0);
  scene.add(headRingLight);
  scene.add(headRingLight.target);

  // ---- 2K HDRI Gökyüzü Yükleyici (Önbellekli) ----
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  const rgbeLoader = new RGBELoader();
  const hdriCache = new Map();
  let currentLightPreset = 'day';

  const LIGHTING_PRESETS = {
    day: {
      hdri: '/static/hdri/meadow_day.hdr',
      sunPos: [2.6, 3.8, 1.9],
      sunCol: 0xfff5e2,
      sunInt: 2.35,
      hemiSky: 0xb9dcff,
      hemiGnd: 0x334020,
      hemiInt: 0.45,
      envInt: 0.95,
      ringInt: 0.35,
      fogCol: 0x8eaac0,
      fogDens: 0.095,
      exposure: 1.04,
    },
    cloudy: {
      hdri: '/static/hdri/meadow_cloudy.hdr',
      sunPos: [1.5, 4.2, 1.4],
      sunCol: 0xdce6f2,
      sunInt: 1.05,
      hemiSky: 0xc5d2df,
      hemiGnd: 0x2d3623,
      hemiInt: 0.72,
      envInt: 1.05,
      ringInt: 0.55,
      fogCol: 0x9aa9b5,
      fogDens: 0.11,
      exposure: 1.02,
    },
    dusk: {
      hdri: '/static/hdri/meadow_dusk.hdr',
      sunPos: [-3.2, 1.15, -2.2],
      sunCol: 0xff9a56,
      sunInt: 1.65,
      hemiSky: 0x5c73a8,
      hemiGnd: 0x171d12,
      hemiInt: 0.32,
      envInt: 0.75,
      ringInt: 2.1,
      fogCol: 0x222c42,
      fogDens: 0.12,
      exposure: 1.06,
    },
  };

  function applyHdri(presetKey, showSkyBg) {
    currentLightPreset = presetKey;
    const cfg = LIGHTING_PRESETS[presetKey] || LIGHTING_PRESETS.day;

    sunLight.position.set(...cfg.sunPos);
    sunLight.color.setHex(cfg.sunCol);
    sunLight.intensity = cfg.sunInt;
    hemiLight.color.setHex(cfg.hemiSky);
    hemiLight.groundColor.setHex(cfg.hemiGnd);
    hemiLight.intensity = cfg.hemiInt;
    headRingLight.intensity = cfg.ringInt;
    renderer.toneMappingExposure = cfg.exposure;

    scene.fog = new THREE.FogExp2(cfg.fogCol, cfg.fogDens);

    const sunDir = new THREE.Vector3(...cfg.sunPos).normalize();
    vegetation.setSun(sunDir, cfg.sunCol, cfg.sunInt * 0.42);

    const bindTex = (envRT, rawEquirect) => {
      scene.environment = envRT.texture;
      scene.environmentIntensity = cfg.envInt;
      if (showSkyBg) {
        scene.background = rawEquirect;
        scene.backgroundBlurriness = 0.03;
      } else {
        scene.background = new THREE.Color(cfg.fogCol);
      }
    };

    if (hdriCache.has(presetKey)) {
      const cached = hdriCache.get(presetKey);
      bindTex(cached.envRT, cached.rawEquirect);
      return;
    }

    rgbeLoader.load(cfg.hdri, (rawTex) => {
      rawTex.mapping = THREE.EquirectangularReflectionMapping;
      const envRT = pmrem.fromEquirectangular(rawTex);
      hdriCache.set(presetKey, { envRT, rawEquirect: rawTex });
      if (currentLightPreset === presetKey) {
        bindTex(envRT, rawTex);
      }
    });
  }

  function updateEnvironment(state) {
    ground.setSurface(state.surface, state.grassDensity);
    vegetation.setDensity(state.grassDensity, state.surface);

    matGroup.visible = state.surface === 'mat';
    thermalRing.visible = state.co2On && state.surface === 'mat';

    const isOrbit = state.camMode === 'orbit';
    hardwareGroup.visible = isOrbit;
    safetyCone.visible = isOrbit;
    applyHdri(state.lighting, isOrbit);
  }

  function updateWind(timeSec) {
    vegetation.setTime(timeSec);
  }

  return {
    matGroup,
    thermalRing,
    hardwareGroup,
    beaconMat,
    safetyCone,
    updateEnvironment,
    updateWind,
  };
}
