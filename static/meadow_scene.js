import * as THREE from './vendor/three.module.min.js';
import { RGBELoader } from './vendor/RGBELoader.js';

// ============================================================================
// Fotogerçekçi 3B Çayır, 2K Poly Haven PBR Zemin, 2K HDRI IBL,
// 28.000+ GPU Shader Çimen Yaprağı, Kır Çiçekleri ve KeneLazer Cihazı
// ============================================================================

export const MAT_SIZE = 0.70;
export const MAT_HALF = MAT_SIZE / 2;
export const HEAD_HEIGHT = 1.00;

// ---- Yardımcı: 2K PBR Doku Yükleyici ----
const texLoader = new THREE.TextureLoader();

function loadPBRSet(prefix, repeatX, repeatY, maxAniso = 8) {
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

// ---- Yardımcı: Deterministik Rastgele Sayı Üreteci ----
function createRng(seed) {
  let s = seed % 2147483647;
  if (s <= 0) s += 2147483646;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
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
// 1. GPU-HIZLANDIRMALI 28.000+ YAPRAKLI GERÇEKÇİ ÇİMEN SHADER'I
// ============================================================================

function createGrassBladeBaseGeometry() {
  // 5 dikey segmentli, ortadan hafif V-kıvrımlı (gerçek yaprak damarı) kavisli çimen geometrisi
  const segs = 5;
  const positions = [];
  const normals = [];
  const uvs = [];
  const indices = [];

  for (let i = 0; i <= segs; i++) {
    const t = i / segs; // 0 (kök) -> 1 (uç)
    const width = (1.0 - Math.pow(t, 1.3)) * 0.0056;
    const y = t * 0.125;
    const bendZ = Math.pow(t, 1.75) * 0.082; // Doğal kavisli çayır otu sarkması
    const ribDepth = (1.0 - t) * 0.0014;

    if (i < segs) {
      // Sol kenar, orta damar, sağ kenar (3 tepe noktası / satır)
      positions.push(-width, y, bendZ + ribDepth);
      positions.push(0.0, y, bendZ);
      positions.push(width, y, bendZ + ribDepth);

      // Hafif dışa dönük yan normaller (doğal parlama için)
      normals.push(-0.42, 0.25, 0.87);
      normals.push(0.0, 0.25, 0.96);
      normals.push(0.42, 0.25, 0.87);

      uvs.push(0.0, t, 0.5, t, 1.0, t);
    } else {
      // Sivri uç tek nokta
      positions.push(0.0, y, bendZ);
      normals.push(0.0, 0.45, 0.89);
      uvs.push(0.5, 1.0);
    }
  }

  for (let i = 0; i < segs - 1; i++) {
    const r0 = i * 3;
    const r1 = (i + 1) * 3;
    // Sol şerit
    indices.push(r0, r0 + 1, r1, r0 + 1, r1 + 1, r1);
    // Sağ şerit
    indices.push(r0 + 1, r0 + 2, r1 + 1, r0 + 2, r1 + 2, r1 + 1);
  }
  // Uç üçgenleri
  const lastRow = (segs - 1) * 3;
  const tipIdx = segs * 3;
  indices.push(lastRow, lastRow + 1, tipIdx);
  indices.push(lastRow + 1, lastRow + 2, tipIdx);

  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

const GRASS_VERTEX_SHADER = /* glsl */ `
  attribute vec3 aOffset;
  attribute vec4 aParams;   // x: heightScale, y: widthScale, z: rotY, w: lean
  attribute vec3 aColorTint;

  uniform float uTime;
  uniform float uWindStrength;
  uniform vec3 uSunDir;

  varying float vHeightT;
  varying float vSideU;
  varying vec3 vTint;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  varying float vCamDist;

  void main() {
    float t = uv.y;
    vHeightT = t;
    vSideU = uv.x;
    vTint = aColorTint;

    vec3 pos = position;
    pos.x *= aParams.y;
    pos.y *= aParams.x;
    pos.z *= aParams.x;

    // Ek doğal eğilme (lean)
    float leanAngle = aParams.w * t;
    float cL = cos(leanAngle);
    float sL = sin(leanAngle);
    pos.yz = mat2(cL, -sL, sL, cL) * pos.yz;

    // Y ekseninde yaprak yönelimi
    float cY = cos(aParams.z);
    float sY = sin(aParams.z);
    mat2 rotY = mat2(cY, -sY, sY, cY);
    pos.xz = rotY * pos.xz;

    vec3 nrm = normal;
    nrm.xz = rotY * nrm.xz;

    // GPU Rüzgâr Dalgası (büyük çayır rüzgârı + ince uç titreşimi)
    vec3 worldBase = aOffset;
    float gustWave = sin(worldBase.x * 1.8 + worldBase.z * 1.1 + uTime * 1.65)
                   + 0.45 * sin(worldBase.x * 4.3 - worldBase.z * 3.1 + uTime * 2.9);
    float flutter = sin(uTime * 5.2 + aParams.z * 7.0 + worldBase.x * 12.0) * 0.12;
    float sway = (gustWave * 0.55 + flutter) * uWindStrength * t * t * aParams.x;

    pos.x += sway * 0.032;
    pos.z += sway * 0.018;
    pos.y -= abs(sway) * 0.008;

    vec4 worldPosition = modelMatrix * vec4(worldBase + pos, 1.0);
    vWorldPos = worldPosition.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * nrm);

    vec4 mvPos = viewMatrix * worldPosition;
    vCamDist = -mvPos.z;
    gl_Position = projectionMatrix * mvPos;
  }
`;

const GRASS_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uSkyColor;
  uniform vec3 uGroundColor;
  uniform vec3 uFogColor;
  uniform float uFogDensity;
  uniform float uAmbientBoost;

  varying float vHeightT;
  varying float vSideU;
  varying vec3 vTint;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  varying float vCamDist;

  void main() {
    vec3 N = normalize(gl_FrontFacing ? vWorldNormal : -vWorldNormal);
    vec3 V = normalize(cameraPosition - vWorldPos);
    vec3 L = normalize(uSunDir);

    // Kökten uca doğal biyolojik klorofil geçişi + aColorTint varyasyonu
    vec3 rootCol = vec3(0.055, 0.095, 0.030) * vTint;
    vec3 midCol  = vec3(0.145, 0.255, 0.068) * vTint;
    vec3 tipCol  = vec3(0.295, 0.365, 0.115) * vTint;

    vec3 baseColor = mix(rootCol, midCol, smoothstep(0.0, 0.48, vHeightT));
    baseColor = mix(baseColor, tipCol, smoothstep(0.55, 1.0, vHeightT));

    // Orta damar hafif kontrastı
    float rib = 1.0 - abs(vSideU - 0.5) * 0.22;
    baseColor *= rib;

    // Kök ortam kapatması (Ambient Occlusion — çimen dipleri doğal gölgeli)
    float ao = mix(0.24, 1.0, pow(vHeightT, 0.68));

    // Yarım küre gökyüzü + yer yansıma ışığı
    float hemi = clamp(N.y * 0.5 + 0.5, 0.0, 1.0);
    vec3 ambient = mix(uGroundColor, uSkyColor, hemi) * uAmbientBoost;

    // Direkt güneş (wrap diffuse — çimen yapraklarında yumuşak geçiş)
    float NdotL = clamp((dot(N, L) + 0.35) / 1.35, 0.0, 1.0);
    vec3 direct = uSunColor * NdotL * 1.15;

    // Subsurface Scattering (Güneş arkadan vurduğunda yarı saydam sarı-yeşil parıltı!)
    float backLight = pow(clamp(dot(V, -L), 0.0, 1.0), 3.0);
    float sideTrans = pow(1.0 - abs(dot(N, V)), 1.8) * 0.35;
    vec3 translucency = uSunColor * vec3(0.45, 0.68, 0.14) * (backLight * 0.95 + sideTrans) * vHeightT;

    // Mumsu yaprak yüzeyi ince speküler parlama
    vec3 H = normalize(L + V);
    float spec = pow(max(dot(N, H), 0.0), 28.0) * 0.14 * vHeightT;

    vec3 color = baseColor * (ambient + direct) * ao + translucency * ao + uSunColor * spec * ao;

    // Mesafe sisi (ufuk HDRI ile pürüzsüz birleşme)
    float fogFactor = 1.0 - exp(-pow(vCamDist * uFogDensity, 2.0));
    color = mix(color, uFogColor, clamp(fogFactor, 0.0, 1.0));

    gl_FragColor = vec4(color, 1.0);
  }
`;

function buildGrassLayer(clumpCount, bladesPerClump, minR, maxR, excludeMat, seed, heightMul = 1.0) {
  const totalBlades = clumpCount * bladesPerClump;
  const geo = createGrassBladeBaseGeometry();
  const offsets = new Float32Array(totalBlades * 3);
  const params = new Float32Array(totalBlades * 4);
  const tints = new Float32Array(totalBlades * 3);

  const rnd = createRng(seed);
  let idx = 0;

  for (let c = 0; c < clumpCount; c++) {
    // Öbek merkezi (mat kenarına yakın bölgelerde ekstra yoğunlaşma!)
    let cx = 0, cz = 0;
    let tries = 0;
    do {
      const ang = rnd() * Math.PI * 2;
      // Yakın halkada daha sık dağılım (Math.pow(rnd(), 0.72))
      const rad = minR + Math.pow(rnd(), excludeMat ? 0.78 : 0.55) * (maxR - minR);
      cx = Math.cos(ang) * rad;
      cz = Math.sin(ang) * rad;
      tries++;
    } while (excludeMat && Math.abs(cx) < MAT_HALF + 0.015 && Math.abs(cz) < MAT_HALF + 0.015 && tries < 20);

    if (excludeMat && Math.abs(cx) < MAT_HALF + 0.012 && Math.abs(cz) < MAT_HALF + 0.012) {
      // Yine mat içine düştüyse hemen kenara it
      if (Math.abs(cx) > Math.abs(cz)) cx = Math.sign(cx || 1) * (MAT_HALF + 0.02 + rnd() * 0.12);
      else cz = Math.sign(cz || 1) * (MAT_HALF + 0.02 + rnd() * 0.12);
    }

    const nearMat = Math.abs(cx) < MAT_HALF + 0.14 && Math.abs(cz) < MAT_HALF + 0.14;
    const clumpDry = rnd() < 0.16;
    const clumpHeight = (nearMat ? (0.55 + rnd() * 0.65) : (0.75 + rnd() * 1.45)) * heightMul;

    for (let b = 0; b < bladesPerClump; b++) {
      const ba = rnd() * Math.PI * 2;
      const br = Math.sqrt(rnd()) * 0.048;
      const bx = cx + Math.cos(ba) * br;
      const bz = cz + Math.sin(ba) * br;

      // Mat kenarından hafifçe içeri sarkan yapraklara izin ver, ama matın tam ortasına girmesin
      if (excludeMat && Math.abs(bx) < MAT_HALF - 0.005 && Math.abs(bz) < MAT_HALF - 0.005) {
        offsets[idx * 3] = cx;
        offsets[idx * 3 + 1] = getTerrainHeight(cx, cz) - 0.004;
        offsets[idx * 3 + 2] = cz;
      } else {
        offsets[idx * 3] = bx;
        offsets[idx * 3 + 1] = getTerrainHeight(bx, bz) - 0.004;
        offsets[idx * 3 + 2] = bz;
      }

      const hSc = clumpHeight * (0.58 + rnd() * 0.85);
      const wSc = 0.72 + rnd() * 0.88;
      // Öbek dışına doğru doğal geniş yelpaze açılımı
      const rotY = ba + (rnd() - 0.5) * 1.45;
      const lean = 0.22 + rnd() * 0.68;

      params[idx * 4] = hSc;
      params[idx * 4 + 1] = wSc;
      params[idx * 4 + 2] = rotY;
      params[idx * 4 + 3] = lean;

      const isDry = clumpDry || rnd() < 0.12;
      if (isDry) {
        // Kuru saman / Anadolu yayla otu tonu
        tints[idx * 3] = 1.45 + rnd() * 0.45;
        tints[idx * 3 + 1] = 0.92 + rnd() * 0.25;
        tints[idx * 3 + 2] = 0.55 + rnd() * 0.20;
      } else {
        // Zengin doğal yeşil çeşitlilik
        tints[idx * 3] = 0.78 + rnd() * 0.42;
        tints[idx * 3 + 1] = 0.85 + rnd() * 0.36;
        tints[idx * 3 + 2] = 0.72 + rnd() * 0.38;
      }
      idx++;
    }
  }

  geo.setAttribute('aOffset', new THREE.InstancedBufferAttribute(offsets, 3));
  geo.setAttribute('aParams', new THREE.InstancedBufferAttribute(params, 4));
  geo.setAttribute('aColorTint', new THREE.InstancedBufferAttribute(tints, 3));
  geo.instanceCount = totalBlades;

  const mat = new THREE.ShaderMaterial({
    vertexShader: GRASS_VERTEX_SHADER,
    fragmentShader: GRASS_FRAGMENT_SHADER,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: { value: 0 },
      uWindStrength: { value: 1.0 },
      uSunDir: { value: new THREE.Vector3(0.55, 0.78, 0.45).normalize() },
      uSunColor: { value: new THREE.Color(0xfff1d6) },
      uSkyColor: { value: new THREE.Color(0x9ec5e8) },
      uGroundColor: { value: new THREE.Color(0x2d321c) },
      uFogColor: { value: new THREE.Color(0x8ba7b8) },
      uFogDensity: { value: 0.13 },
      uAmbientBoost: { value: 0.55 },
    },
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  return { mesh, geo, mat, maxCount: totalBlades };
}

// ============================================================================
// 2. KIR ÇİÇEKLERİ, YONCA & KURU BAŞAK DETAYLARI
// ============================================================================

function buildMeadowWildflowers() {
  const group = new THREE.Group();
  const rnd = createRng(918273);

  // Küçük papatya / kır çiçeği noktaları (beyaz & sarı)
  const flowerCount = 240;
  const stemGeo = new THREE.CylinderGeometry(0.0009, 0.0014, 0.12, 5);
  stemGeo.translate(0, 0.06, 0);
  const stemMat = new THREE.MeshStandardMaterial({ color: 0x3b5822, roughness: 0.85 });
  const stemInst = new THREE.InstancedMesh(stemGeo, stemMat, flowerCount);

  const petalGeo = new THREE.CircleGeometry(0.0085, 7);
  petalGeo.rotateX(-Math.PI / 2);
  const petalMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.6, side: THREE.DoubleSide });
  const petalInst = new THREE.InstancedMesh(petalGeo, petalMat, flowerCount);

  const dummy = new THREE.Object3D();
  const col = new THREE.Color();

  for (let i = 0; i < flowerCount; i++) {
    let x, z;
    do {
      const a = rnd() * Math.PI * 2;
      const r = 0.44 + Math.pow(rnd(), 0.75) * 2.5;
      x = Math.cos(a) * r;
      z = Math.sin(a) * r;
    } while (Math.abs(x) < MAT_HALF + 0.06 && Math.abs(z) < MAT_HALF + 0.06);

    const ty = getTerrainHeight(x, z);
    const sc = 0.65 + rnd() * 0.9;
    const tiltX = (rnd() - 0.5) * 0.25;
    const tiltZ = (rnd() - 0.5) * 0.25;

    dummy.position.set(x, ty, z);
    dummy.rotation.set(tiltX, rnd() * Math.PI * 2, tiltZ);
    dummy.scale.set(sc, sc, sc);
    dummy.updateMatrix();
    stemInst.setMatrixAt(i, dummy.matrix);

    dummy.position.set(x + tiltZ * 0.03, ty + 0.12 * sc, z + tiltX * 0.03);
    dummy.rotation.set(tiltX * 0.5, rnd() * Math.PI * 2, tiltZ * 0.5);
    dummy.scale.set(sc, sc, sc);
    dummy.updateMatrix();
    petalInst.setMatrixAt(i, dummy.matrix);

    const kind = rnd();
    if (kind < 0.55) col.setHex(0xf4f1df);      // Papatya beyazı
    else if (kind < 0.85) col.setHex(0xebd04b); // Karahindiba sarısı
    else col.setHex(0xc8a4d4);                  // Yayla moru
    petalInst.setColorAt(i, col);
  }
  stemInst.instanceMatrix.needsUpdate = true;
  petalInst.instanceMatrix.needsUpdate = true;
  petalInst.instanceColor.needsUpdate = true;

  // Doğal çakıl taşları (çayır + çalılık için)
  const pebbleCount = 70;
  const pebGeo = new THREE.DodecahedronGeometry(0.011, 1);
  const pebMat = new THREE.MeshStandardMaterial({ color: 0x80796d, roughness: 0.92, metalness: 0.02 });
  const pebInst = new THREE.InstancedMesh(pebGeo, pebMat, pebbleCount);
  pebInst.castShadow = true;
  pebInst.receiveShadow = true;

  for (let i = 0; i < pebbleCount; i++) {
    const x = (rnd() * 2 - 1) * 1.4;
    const z = (rnd() * 2 - 1) * 1.4;
    if (Math.abs(x) < MAT_HALF + 0.02 && Math.abs(z) < MAT_HALF + 0.02) {
      dummy.scale.set(0, 0, 0);
    } else {
      const ty = getTerrainHeight(x, z);
      dummy.position.set(x, ty + 0.003, z);
      dummy.rotation.set(rnd() * 3, rnd() * 3, rnd() * 3);
      dummy.scale.set(0.6 + rnd() * 1.4, 0.35 + rnd() * 0.45, 0.6 + rnd() * 1.3);
    }
    dummy.updateMatrix();
    pebInst.setMatrixAt(i, dummy.matrix);
  }
  pebInst.instanceMatrix.needsUpdate = true;

  group.add(stemInst, petalInst, pebInst);
  return group;
}

// ============================================================================
// 3. FOTOGERÇEKÇİ 0,70 × 0,70 m DOKUMA KETEN MAT ÖRTÜ
// ============================================================================

function buildRealisticTargetMat(canvasPBR, metalPBR) {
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

function createLaserWarningTexture() {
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

function buildPhotorealisticHardware(metalPBR) {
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
  const grassTurfPBR = loadPBRSet('grass_turf', 12, 12, maxAniso);
  const meadowSoilPBR = loadPBRSet('meadow_soil', 12, 12, maxAniso);
  const forestLeavesPBR = loadPBRSet('forest_leaves', 12, 12, maxAniso);
  const canvasMatPBR = loadPBRSet('canvas_mat', 3.5, 3.5, maxAniso);
  const brushedMetalPBR = loadPBRSet('brushed_metal', 2, 2, maxAniso);

  // Geniş çayır arazisi (14 × 14 m)
  const groundGeo = new THREE.PlaneGeometry(14.0, 14.0, 120, 120);
  groundGeo.rotateX(-Math.PI / 2);
  const gPos = groundGeo.attributes.position;
  for (let i = 0; i < gPos.count; i++) {
    gPos.setY(i, getTerrainHeight(gPos.getX(i), gPos.getZ(i)));
  }
  groundGeo.computeVertexNormals();
  groundGeo.setAttribute('uv2', groundGeo.attributes.uv);

  const groundMaterial = new THREE.MeshStandardMaterial({
    map: grassTurfPBR.map,
    normalMap: grassTurfPBR.normalMap,
    normalScale: new THREE.Vector2(1.25, 1.25),
    roughnessMap: grassTurfPBR.roughnessMap,
    aoMap: grassTurfPBR.aoMap,
    aoMapIntensity: 0.7,
    roughness: 0.94,
    metalness: 0.0,
  });
  const groundMesh = new THREE.Mesh(groundGeo, groundMaterial);
  groundMesh.receiveShadow = true;
  scene.add(groundMesh);

  // Kontrast Dokuma Keten Mat
  const { matGroup, thermalRing } = buildRealisticTargetMat(canvasMatPBR, brushedMetalPBR);
  scene.add(matGroup);

  // 36.000+ GPU Çimen Yaprağı (Dış çayır: 28.000 yaprak 5.4 m yarıçapa kadar + İç alan: 8.400)
  const outerGrass = buildGrassLayer(1400, 20, 0.36, 5.4, true, 4452026, 1.15);
  const innerGrass = buildGrassLayer(420, 20, 0.0, 0.38, false, 99123, 0.62);
  scene.add(outerGrass.mesh);
  scene.add(innerGrass.mesh);

  // Kır çiçekleri, papatyalar & doğal taşlar
  const wildflowers = buildMeadowWildflowers();
  scene.add(wildflowers);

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
      grassAmb: 0.62,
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
      grassAmb: 0.75,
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
      grassAmb: 0.42,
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
    for (const layer of [outerGrass, innerGrass]) {
      layer.mat.uniforms.uSunDir.value.copy(sunDir);
      layer.mat.uniforms.uSunColor.value.setHex(cfg.sunCol);
      layer.mat.uniforms.uSkyColor.value.setHex(cfg.hemiSky);
      layer.mat.uniforms.uGroundColor.value.setHex(cfg.hemiGnd);
      layer.mat.uniforms.uFogColor.value.setHex(cfg.fogCol);
      layer.mat.uniforms.uFogDensity.value = cfg.fogDens;
      layer.mat.uniforms.uAmbientBoost.value = cfg.grassAmb;
    }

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
    // Zemin PBR doku setini değiştir (Mat+Çimen ve Saf Çimen'de yemyeşil 2K çayır tabanı!)
    const pbr = state.surface === 'brush'
      ? forestLeavesPBR
      : grassTurfPBR;

    if (groundMaterial.map !== pbr.map) {
      groundMaterial.map = pbr.map;
      groundMaterial.normalMap = pbr.normalMap;
      groundMaterial.roughnessMap = pbr.roughnessMap;
      groundMaterial.aoMap = pbr.aoMap;
      groundMaterial.needsUpdate = true;
    }

    matGroup.visible = state.surface === 'mat';
    thermalRing.visible = state.co2On && state.surface === 'mat';
    wildflowers.visible = state.grassDensity > 0.15;

    // GPU çimen yaprak sayısını yoğunluğa göre ayarla (anında!)
    outerGrass.geo.instanceCount = Math.round(outerGrass.maxCount * state.grassDensity);
    if (state.surface === 'mat') {
      innerGrass.geo.instanceCount = 0;
    } else if (state.surface === 'grass') {
      innerGrass.geo.instanceCount = Math.round(innerGrass.maxCount * Math.max(0.25, state.grassDensity));
    } else {
      innerGrass.geo.instanceCount = Math.round(innerGrass.maxCount * state.grassDensity * 0.55);
    }

    const isOrbit = state.camMode === 'orbit';
    hardwareGroup.visible = isOrbit;
    safetyCone.visible = isOrbit;
    applyHdri(state.lighting, isOrbit);
  }

  function updateWind(timeSec) {
    outerGrass.mat.uniforms.uTime.value = timeSec;
    innerGrass.mat.uniforms.uTime.value = timeSec;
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
