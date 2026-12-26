import * as THREE from '../vendor/three.module.min.js';
import { createLaserWarningTexture } from '../meadow_scene.js';

// ============================================================================
// 50 cm'lik dört pervaneli drone (drone_model.js). Grup merkezi iniş ayaklarının
// tabanıdır; LENS_Y optik kafa merceğinin bu tabana göre yüksekliğidir.
// ============================================================================

export const LENS_Y = 0.052;
const ARM = 0.165, DUCT = 0.112;

export function createDrone() {
  const root = new THREE.Group(), body = new THREE.Group(); root.add(body);
  const shell = new THREE.MeshPhysicalMaterial({ color: 0xc9ced6, roughness: 0.38, clearcoat: 0.6, clearcoatRoughness: 0.2 });
  const carbon = new THREE.MeshStandardMaterial({ color: 0x15181d, roughness: 0.42, metalness: 0.35 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x2a3038, roughness: 0.5, metalness: 0.3 });
  const steel = new THREE.MeshStandardMaterial({ color: 0xb8c0ca, roughness: 0.3, metalness: 0.8 });
  const glass = new THREE.MeshPhysicalMaterial({ color: 0x0a1020, roughness: 0.04, metalness: 0.2, clearcoat: 1 });
  const add = (geo, mat, x = 0, y = 0, z = 0, parent = body) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true; parent.add(m); return m; };

  // Gövde: kaburgalı üst kabuk + karbon plaka
  const profile = new THREE.Shape(); const W = 0.062, L = 0.115, R = 0.035;
  profile.moveTo(-W + R, -L); profile.lineTo(W - R, -L); profile.quadraticCurveTo(W, -L, W, -L + R); profile.lineTo(W, L - R); profile.quadraticCurveTo(W, L, W - R, L);
  profile.lineTo(-W + R, L); profile.quadraticCurveTo(-W, L, -W, L - R); profile.lineTo(-W, -L + R); profile.quadraticCurveTo(-W, -L, -W + R, -L);
  const extrude = (depth, bevel) => new THREE.ExtrudeGeometry(profile, { depth, bevelEnabled: true, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 14, curveSegments: 28 }).rotateX(-Math.PI / 2);
  add(extrude(0.026, 0.010), shell, 0, 0.158, 0);
  add(extrude(0.010, 0.004), carbon, 0, 0.140, 0);
  add(new THREE.BoxGeometry(0.066, 0.022, 0.120), dark, 0, 0.200, 0.006);        // pil
  add(new THREE.BoxGeometry(0.030, 0.003, 0.010), new THREE.MeshStandardMaterial({ color: 0x19e3c8, emissive: 0x19e3c8, emissiveIntensity: 1.2 }), 0, 0.212, 0.050);
  add(new THREE.CylinderGeometry(0.016, 0.018, 0.012, 24), dark, 0, 0.211, -0.052); // GNSS

  const props = [], blurs = [];
  const bladeShape = new THREE.Shape(); bladeShape.moveTo(0, -0.004); bladeShape.quadraticCurveTo(0.035, -0.015, 0.098, -0.004); bladeShape.lineTo(0.099, 0.002); bladeShape.quadraticCurveTo(0.04, 0.010, 0, 0.004);
  const bladeGeo = new THREE.ExtrudeGeometry(bladeShape, { depth: 0.0012, bevelEnabled: false }).rotateX(-Math.PI / 2 + 0.16);
  const c = document.createElement('canvas'); c.width = c.height = 128; const q = c.getContext('2d'), gr = q.createRadialGradient(64, 64, 6, 64, 64, 63);
  gr.addColorStop(0, 'rgba(30,34,40,0.55)'); gr.addColorStop(0.75, 'rgba(30,34,40,0.22)'); gr.addColorStop(0.97, 'rgba(30,34,40,0.34)'); gr.addColorStop(1, 'rgba(30,34,40,0)');
  q.fillStyle = gr; q.fillRect(0, 0, 128, 128);
  const blurMat = new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false, side: THREE.DoubleSide });
  for (const [sx, sz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
    const x = sx * ARM, z = sz * ARM, arm = add(new THREE.CylinderGeometry(0.0085, 0.011, ARM * 1.05, 14), carbon, x * 0.56, 0.149, z * 0.56);
    arm.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(x, 0, z).normalize());
    add(new THREE.CylinderGeometry(0.016, 0.018, 0.030, 22), dark, x, 0.156, z);
    add(new THREE.CylinderGeometry(0.0135, 0.0135, 0.012, 22), steel, x, 0.176, z);
    const ring = (y, r, t) => { const m = add(new THREE.TorusGeometry(r, t, 8, 56), carbon, x, y, z); m.rotation.x = Math.PI / 2; };
    ring(0.170, DUCT, 0.0042); ring(0.196, DUCT, 0.0032);
    for (let k = 0; k < 8; k++) { const a = k / 8 * 6.283; add(new THREE.CylinderGeometry(0.0018, 0.0018, 0.026, 6), carbon, x + Math.cos(a) * DUCT, 0.183, z + Math.sin(a) * DUCT); }
    for (let k = 0; k < 4; k++) { const s = add(new THREE.CylinderGeometry(0.0016, 0.0016, DUCT, 6), carbon, x + Math.cos(k * 1.571 + 0.4) * DUCT / 2, 0.168, z + Math.sin(k * 1.571 + 0.4) * DUCT / 2); s.rotation.set(0, -(k * 1.571 + 0.4), Math.PI / 2); }
    const prop = new THREE.Group(); prop.position.set(x, 0.187, z); body.add(prop);
    for (const s of [0, Math.PI]) { const b = add(bladeGeo, dark, 0, 0, 0, prop); b.rotation.y = s + sx; }
    add(new THREE.CylinderGeometry(0.005, 0.007, 0.010, 14), steel, 0, 0.003, 0, prop);
    const blur = add(new THREE.CircleGeometry(0.100, 36), blurMat, x, 0.189, z); blur.rotation.x = -Math.PI / 2; blur.castShadow = blur.receiveShadow = false; blur.visible = false;
    props.push({ prop, dir: sx * sz }); blurs.push(blur);
    const led = add(new THREE.SphereGeometry(0.0045, 10, 8), new THREE.MeshStandardMaterial({ color: sz > 0 ? 0xff3344 : 0x33ff77, emissive: sz > 0 ? 0xff2233 : 0x22ff66, emissiveIntensity: 2.2 }), x * 1.02, 0.140, z * 1.02); led.castShadow = false;
  }

  // Optik kafa: tarama kamerası, eş eksenli yakın kamera + lazer çıkışı, mesafe ölçer, LED halka
  const head = new THREE.Group(); head.position.y = 0.092; body.add(head);
  const label = new THREE.MeshStandardMaterial({ map: createLaserWarningTexture(), roughness: 0.4 });
  add(new THREE.BoxGeometry(0.104, 0.052, 0.128), [label, label, shell, dark, shell, shell], 0, 0, 0, head);
  for (const [x, z] of [[-0.04, -0.045], [0.04, -0.045], [-0.04, 0.045], [0.04, 0.045]]) add(new THREE.CylinderGeometry(0.006, 0.006, 0.022, 10), carbon, x, 0.034, z, head);
  add(new THREE.CylinderGeometry(0.021, 0.024, 0.014, 32), dark, 0, -0.032, 0, head); add(new THREE.CylinderGeometry(0.016, 0.016, 0.0145, 32), glass, 0, -0.0325, 0, head);
  add(new THREE.CylinderGeometry(0.012, 0.013, 0.012, 26), dark, 0, -0.031, -0.043, head); add(new THREE.CylinderGeometry(0.009, 0.009, 0.0125, 26), glass, 0, -0.0315, -0.043, head);
  add(new THREE.BoxGeometry(0.026, 0.007, 0.012), glass, 0, -0.0285, 0.044, head);
  const statusMat = new THREE.MeshStandardMaterial({ color: 0x19e3c8, emissive: 0x19e3c8, emissiveIntensity: 2 });
  add(new THREE.CylinderGeometry(0.007, 0.007, 0.007, 16), statusMat, 0, 0.217, -0.075);
  // İniş takımı
  for (const s of [-1, 1]) {
    for (const z of [-0.07, 0.07]) { const p = add(new THREE.CylinderGeometry(0.0045, 0.0045, 0.150, 10), carbon, s * 0.094, 0.072, z); p.rotation.z = s * 0.24; }
    const skid = add(new THREE.CapsuleGeometry(0.0055, 0.21, 6, 12), carbon, s * 0.113, 0.0055, 0); skid.rotation.x = Math.PI / 2;
  }

  let spin = 0;
  return {
    root, body,
    setStatus(hex, k = 2) { statusMat.color.setHex(hex); statusMat.emissive.setHex(hex); statusMat.emissiveIntensity = k; },
    /** rotor: 0 durur, 1 tam devir */
    update(dt, rotor) {
      spin += dt * rotor * 95;
      for (const { prop, dir } of props) { prop.rotation.y = spin * dir; prop.visible = rotor < 0.75; }
      for (const b of blurs) b.visible = rotor >= 0.35;
      blurMat.opacity = Math.min(1, rotor * 1.1);
    },
  };
}
