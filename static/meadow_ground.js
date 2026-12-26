import * as THREE from './vendor/three.module.min.js';

// ============================================================================
// Çayır zemini (meadow_ground.js): kırıntılı toprak + yer yer çim örtüsü
// Hangi noktanın çıplak toprak olduğunu tek bir fonksiyon belirler; aynı formül
// hem zemin shader'ında hem de bitki dağılımında kullanılır, böylece seyrek
// çimenin altında gerçekten toprak görünür.
// ============================================================================

const PATCH_GLSL = /* glsl */ `
  float barePatch(vec2 p) {
    float a = sin(p.x * 2.3 + 1.7 * sin(p.y * 1.9 + 0.6)) * sin(p.y * 2.7 + 1.3 * sin(p.x * 2.1));
    float b = sin(p.x * 7.1 + p.y * 3.3 + 2.0 * sin(p.y * 5.3)) * sin(p.y * 6.7 - p.x * 2.9 + 1.4);
    float c = sin(p.x * 19.0 + 2.0 * sin(p.y * 11.0)) * sin(p.y * 17.0 + 2.0 * sin(p.x * 13.0));
    return 0.5 + 0.30 * a + 0.17 * b + 0.07 * c;
  }
`;

/** 0 = sık çim, 1 = çıplak toprak. matHalf verilirse mat çevresi hafif çiğnenmiş sayılır. */
export function bareness(x, z, matHalf = 0, bias = 0) {
  const { sin } = Math;
  const a = sin(x * 2.3 + 1.7 * sin(z * 1.9 + 0.6)) * sin(z * 2.7 + 1.3 * sin(x * 2.1));
  const b = sin(x * 7.1 + z * 3.3 + 2 * sin(z * 5.3)) * sin(z * 6.7 - x * 2.9 + 1.4);
  const c = sin(x * 19 + 2 * sin(z * 11)) * sin(z * 17 + 2 * sin(x * 13));
  let v = 0.5 + bias + 0.30 * a + 0.17 * b + 0.07 * c;
  if (matHalf) {
    const d = Math.max(Math.abs(x), Math.abs(z)) - matHalf;
    if (d > -0.02) v += 0.22 * Math.max(0, 1 - d / 0.10);
  }
  const t = Math.min(1, Math.max(0, (v - 0.46) / 0.24));
  return t * t * (3 - 2 * t);
}

// bias < 0 çim ağırlıklı zemin verir; spread, ızgarayı [-1,1] → metre dağıtır
export function createGround({ height, turf, leaves, matHalf, maxAniso, bias = 0, seg = 150, spread = null, farShade = true, tint = [1, 1, 1] }) {
  // Yakın bölge sık, ufka doğru seyrek ızgara
  const SIZE = 14, SEG = seg;
  const geo = new THREE.PlaneGeometry(2, 2, SEG, SEG).rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;
  const warp = spread || ((t) => Math.sign(t) * (0.35 * Math.abs(t) + 0.65 * Math.abs(t) ** 3) * (SIZE / 2));
  for (let i = 0; i < pos.count; i++) {
    const x = warp(pos.getX(i)), z = warp(pos.getZ(i));
    pos.setXYZ(i, x, height(x, z), z);
  }
  geo.computeVertexNormals();

  const loader = new THREE.TextureLoader();
  const soil = {};
  for (const k of ['diff', 'nor', 'arm']) {
    const t = loader.load(`/static/pbr/soil_crumb_${k}.jpg`);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = maxAniso;
    if (k === 'diff') t.colorSpace = THREE.SRGBColorSpace;
    soil[k] = t;
  }

  const uniforms = {
    tSoil: { value: soil.diff }, tSoilN: { value: soil.nor }, tSoilArm: { value: soil.arm },
    tTurf: { value: turf.map }, tTurfN: { value: turf.normalMap }, tTurfR: { value: turf.roughnessMap },
    uBare: { value: 1 }, uGrassShade: { value: 0.85 }, uMat: { value: matHalf }, uBias: { value: bias }, uFar: { value: farShade ? 1 : 0 }, uTurfTint: { value: new THREE.Vector3(...tint) },
  };
  const material = new THREE.MeshStandardMaterial({ roughness: 1, metalness: 0 });
  material.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uniforms);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos; varying vec3 vWNor;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWPos = (modelMatrix * vec4(position, 1.0)).xyz; vWNor = normalize(mat3(modelMatrix) * normal);');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vWPos; varying vec3 vWNor;
        uniform sampler2D tSoil, tSoilN, tSoilArm, tTurf, tTurfN, tTurfR;
        uniform float uBare, uGrassShade, uMat, uBias, uFar;
        uniform vec3 uTurfTint;
        ${PATCH_GLSL}
        vec3 gN; float gRough;
        mat2 rot2(float a) { float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }`)
      .replace('#include <map_fragment>', `
        vec2 wp = vWPos.xz;
        float dMat = max(abs(wp.x), abs(wp.y)) - uMat;
        float bare = uBias + barePatch(wp) + (dMat > -0.02 ? 0.22 * max(0.0, 1.0 - dMat / 0.10) : 0.0);

        // Döşeme tekrarı görünmesin: iki farklı ölçek/yön düşük frekansla karışır
        vec2 q = vec2(wp.x, -wp.y);
        float mixT = smoothstep(0.35, 0.65, 0.5 + 0.5 * sin(wp.x * 1.3 + 2.0 * sin(wp.y * 0.9)) * sin(wp.y * 1.7 + 1.1));
        mat2 rB = rot2(1.13);
        vec2 sA = q / 0.45, sB = rB * q / 0.53 + 0.37;
        vec2 tA = q / 1.05, tB = rB * q / 1.31 + 0.61;
        vec3 soilC = mix(texture2D(tSoil, sA).rgb, texture2D(tSoil, sB).rgb, mixT);
        vec3 arm   = mix(texture2D(tSoilArm, sA).rgb, texture2D(tSoilArm, sB).rgb, mixT);
        vec3 nA = texture2D(tSoilN, sA).xyz * 2.0 - 1.0, nB = texture2D(tSoilN, sB).xyz * 2.0 - 1.0;
        nB.xy = nB.xy * rB;
        vec3 soilN = mix(nA, nB, mixT);
        vec3 turfC = mix(texture2D(tTurf, tA).rgb, texture2D(tTurf, tB).rgb, mixT);
        turfC *= uTurfTint;
        vec3 uA = texture2D(tTurfN, tA).xyz * 2.0 - 1.0, uB = texture2D(tTurfN, tB).xyz * 2.0 - 1.0;
        uB.xy = uB.xy * rB;
        vec3 turfN = mix(uA, uB, mixT);

        // Toprağın yüksek kırıntıları çimin arasından önce çıkar
        float k = smoothstep(0.44, 0.60, bare + (arm.b - 0.5) * 0.22) * uBare;
        // Kuru yerler açık, çukurlar nemli ve koyu
        float damp = 0.5 + 0.5 * sin(wp.x * 3.1 + 1.9 * sin(wp.y * 2.3)) * sin(wp.y * 3.7 + 0.8);
        soilC *= mix(vec3(0.74, 0.72, 0.70), vec3(1.16, 1.12, 1.06), damp);
        vec3 gCol = mix(turfC, soilC, k);
        // Sık çimin dibi gölgede kalır
        float under = 1.0 - smoothstep(0.40, 0.68, bare);
        float nearF = 1.0 - uFar * smoothstep(1.5, 5.0, length(wp));
        gCol *= 1.0 - uGrassShade * 0.52 * under * mix(0.55, 1.0, nearF);
        gCol *= mix(1.0, 0.55 + 0.45 * arm.r, k);
        gN = normalize(mix(turfN * vec3(1.2, 1.2, 1.0), soilN * vec3(1.25, 1.25, 1.0), k));
        gRough = mix(texture2D(tTurfR, tA).g, arm.g, k);
        diffuseColor.rgb *= gCol;`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = clamp(gRough, 0.55, 1.0);')
      .replace('#include <normal_fragment_maps>', `
        vec3 wn = normalize(vWNor);
        vec3 wt = normalize(vec3(1.0, 0.0, 0.0) - wn * wn.x);
        vec3 wb = cross(wn, wt);
        normal = normalize((viewMatrix * vec4(wt * gN.x + wb * gN.y + wn * gN.z, 0.0)).xyz);`);
  };

  const mesh = new THREE.Mesh(geo, material);
  mesh.receiveShadow = true;
  return {
    mesh,
    setSurface(kind, density) {
      const t = kind === 'brush' ? leaves : turf;
      uniforms.tTurf.value = t.map;
      uniforms.tTurfN.value = t.normalMap;
      uniforms.tTurfR.value = t.roughnessMap;
      uniforms.uBare.value = kind === 'brush' ? 0.55 : 1;
      uniforms.uGrassShade.value = density;
    },
  };
}
