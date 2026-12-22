import * as THREE from './vendor/three.module.min.js';
import { OrbitControls } from './vendor/OrbitControls.js';
import { RGBELoader } from './vendor/RGBELoader.js';
import { createCreatureRig, initBehaviorState, stepCreatureBiology } from './creatures3d.js';

// ============================================================================
// 3B Örnek İnceleme (specimen_viewer.js)
// Katalogdaki her canlıyı stüdyo ışığında, büyük boyda gösterir. Sahadaki
// modelin aynısıdır; yalnızca dokusu yakın bakış için 1024 px üretilir.
// ============================================================================

const VIEWS = {
  iso: [0.72, 0.52], top: [0, 1.5], side: [Math.PI / 2, 0.10], front: [0, 0.20], back: [Math.PI, 0.42],
};

// Dokusu doğrudan makro fotoğraftan çıkarılan türler (build_tick_textures.py)
const PHOTO_TEXTURED = new Set(['hyalomma_marginatum', 'ixodes_ricinus_female', 'rhipicephalus_bursa']);

const INFO = {
  hyalomma_marginatum: 'KKKA virüsünün başlıca taşıyıcısı. Krem halkalı uzun bacakları ve koyu, metalik parlayan sırt kalkanıyla tanınır. Avını koşarak kovalar.',
  ixodes_ricinus_female: 'Lyme hastalığının taşıyıcısı. Kan emince gövdesi açık renge döner ve şişer; küçük kahverengi kalkan büyümeden önde kalır.',
  rhipicephalus_bursa: 'Meralarda koyun ve keçilerde sık görülür. Kızıl-kahve, ince noktalı kalkanı ve kısa ağız parçaları vardır.',
  ixodes_nymph: 'Yaklaşık 2 mm boyundaki genç evre. Küçük olduğu için gözden kaçar; arka gövdesinde koyu bağırsak dalları seçilir.',
  dermacentor_adult: 'Süslü kene. Kahverengi kalkanının üzerinde gümüş-beyaz mine desenleri taşır; ağız parçaları kısa ve kalındır.',
  amblyomma_adult: 'Yuvarlak gövdeli, uzun ağızlı kene. Dişinin kalkan ucundaki tek beyaz leke ayırt edicidir.',
  velvet_mite: 'Kadife akar. Sık kırmızı kıllarla kaplıdır, insana zararsızdır. 8 bacağı yüzünden keneyle karıştırılabilir.',
  ladybug_insect: 'Yedi noktalı uğur böceği. Yaprak bitlerini yediği için faydalıdır; 6 bacağı vardır.',
  garden_spider: 'Kurt örümceği. Ağ kurmaz, koşarak avlanır. İki iri ön gözü ve kıllı, bantlı uzun bacakları vardır.',
  field_ant: 'Orman karıncası. Kızıl göğüs, koyu karın, dirsekli anten ve tek düğümlü bel. 6 bacağı vardır.',
  dry_leaf_debris: 'Rüzgârla sürüklenen cansız parça. Sistemin buna ateş etmemesi gerekir.',
};

export function createSpecimenViewer({ getCatalog, onSpawn, onDelete, onToggle }) {
  const $ = (id) => document.getElementById(id);
  const root = $('viewer3d'), canvas = $('viewerCanvas'), stage = $('viewerStage'), list = $('viewerList');
  let renderer = null, scene, camera, controls, sun, floor;
  let open = false, current = null, entity = null, lastMs = 0, simTime = 0, motion = 'idle', raf = 0;

  function initScene() {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.0;

    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera(28, 1, 0.01, 30);
    controls = new OrbitControls(camera, canvas);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.minDistance = 0.45;
    controls.maxDistance = 5;
    controls.maxPolarAngle = Math.PI * 0.94;
    controls.autoRotateSpeed = 1.1;
    controls.addEventListener('start', () => setRotate(false));

    // Yumuşak ana ışık + karşıdan soğuk kontur ışığı; genel aydınlatma çayır HDRI'ından
    sun = new THREE.DirectionalLight(0xfff1dc, 2.6);
    sun.position.set(1.6, 3.0, -1.4);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, { left: -1.1, right: 1.1, top: 1.1, bottom: -1.1, near: 0.5, far: 7 });
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.004;
    sun.shadow.radius = 5;
    const rim = new THREE.DirectionalLight(0xbfd4ff, 1.5);
    rim.position.set(-2.2, 1.2, 1.8);
    scene.add(sun, rim);

    floor = new THREE.Mesh(
      new THREE.CircleGeometry(6, 64).rotateX(-Math.PI / 2),
      new THREE.MeshStandardMaterial({ roughness: 0.95, metalness: 0 })
    );
    floor.receiveShadow = true;
    scene.add(floor);
    setBackdrop('dark');

    const pmrem = new THREE.PMREMGenerator(renderer);
    new RGBELoader().load('/static/hdri/meadow_cloudy.hdr', (tex) => {
      tex.mapping = THREE.EquirectangularReflectionMapping;
      scene.environment = pmrem.fromEquirectangular(tex).texture;
      scene.environmentIntensity = 0.55;
      tex.dispose();
      pmrem.dispose();
    });
    new ResizeObserver(resize).observe(stage);
    resize();
  }

  function setBackdrop(mode) {
    const col = mode === 'light' ? 0xc9ccc6 : 0x23262b;
    floor.material.color.setHex(col);
    scene.background = new THREE.Color(col).multiplyScalar(mode === 'light' ? 1 : 0.55);
    scene.fog = new THREE.Fog(scene.background, 3.2, 6);
    root.classList.toggle('light-stage', mode === 'light');
    $('viewerBackdrop').setAttribute('aria-pressed', String(mode === 'light'));
  }

  function resize() {
    if (!renderer) return;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    // Dar ekranda canlı kenarlardan taşmasın
    camera.fov = w >= h ? 28 : THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(14)) * Math.min(1.9, h / w)));
    camera.updateProjectionMatrix();
  }

  function setView(name) {
    const [az, el] = VIEWS[name], d = 2.25, y = 0.09;
    controls.target.set(0, y, 0);
    // Modellerde kafa -Z yönündedir
    camera.position.set(Math.sin(az) * Math.cos(el) * d, y + Math.sin(el) * d, -Math.cos(az) * Math.cos(el) * d);
    controls.update();
    document.querySelectorAll('#viewerViews [data-view]').forEach((b) => b.classList.toggle('active', b.dataset.view === name));
  }

  function setRotate(on) {
    controls.autoRotate = on;
    $('viewerRotate').setAttribute('aria-pressed', String(on));
  }

  function setMotion(mode) {
    motion = mode;
    document.querySelectorAll('#viewerMotion [data-motion]').forEach((b) => b.classList.toggle('active', b.dataset.motion === mode));
    if (entity) entity.deathCurl = mode === 'curl' ? entity.deathCurl : 0;
  }

  function show(spec) {
    current = spec;
    if (entity) {
      scene.remove(entity.rig.root);
      entity.rig.dispose?.();
    }
    const rig = createCreatureRig(spec, 1024);
    entity = { id: 1, spec, rig, x: 0, z: 0, ang: Math.PI, speedM: 0.2, worldSize: 1, state: 'new' };
    initBehaviorState(entity);
    entity.targetAng = Math.PI;
    scene.add(rig.root);
    setMotion(motion === 'curl' ? 'idle' : motion);

    $('viewerName').textContent = spec.name;
    $('viewerSub').textContent = spec.subtitle || '';
    $('viewerText').textContent = INFO[spec.id] || (spec.model ? (spec.model.colorsOnly ? 'Kendi fotoğrafından yapıldı: renkler fotoğraftan, biçim hazır iskeletten.' : 'Kendi fotoğrafından yapıldı: gövde ve desen fotoğraftan, bacaklar hazır iskeletten.') : 'Yüklediğin fotoğraftan oluşturulan kabartma. Tam 3B model yalnızca katalogdaki türler için var.');
    $('viewerSize').textContent = `${String(spec.size_mm).replace('.', ',')} mm`;
    $('viewerLegs').textContent = rig.legs.length || '—';
    $('viewerFire').textContent = spec.category === 'tick' ? `${spec.pulses_required} darbe` : 'Ateş yok';
    $('viewerFire').className = spec.category === 'tick' ? 'fire-yes' : 'fire-no';
    $('viewerPhoto').src = spec.sprite_url;
    $('viewerPhoto').alt = `${spec.name}, katalog görseli`;
    $('viewerCaption').textContent = PHOTO_TEXTURED.has(spec.id) || spec.model ? 'Modelin dokusu bu fotoğraftan alındı' : 'Katalog görseli';
    $('viewerDelete').hidden = !spec.model;
    $('viewerMotion').hidden = !rig.legs.length;
    list.querySelectorAll('button').forEach((b) => {
      const on = b.dataset.id === spec.id;
      b.classList.toggle('active', on);
      b.setAttribute('aria-current', String(on));
      if (on) b.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
  }

  function renderList() {
    list.innerHTML = '';
    const groups = [['Keneler', (s) => s.category === 'tick'], ['Diğer canlılar', (s) => s.category !== 'tick']];
    for (const [title, test] of groups) {
      const items = getCatalog().filter(test);
      if (!items.length) continue;
      const h = document.createElement('h3');
      h.textContent = title;
      list.appendChild(h);
      for (const spec of items) {
        const b = document.createElement('button');
        b.type = 'button';
        b.dataset.id = spec.id;
        const name = document.createElement('span');
        name.textContent = spec.name;
        const size = document.createElement('small');
        size.textContent = `${String(spec.size_mm).replace('.', ',')} mm`;
        b.append(name, size);
        b.addEventListener('click', () => show(spec));
        list.appendChild(b);
      }
    }
  }

  // Yerinde canlandırma: konum sabit, yalnızca bacak/anten hareketi işler
  function animateEntity(dt) {
    const e = entity;
    e.x = 0; e.z = 0; e.ang = Math.PI; e.targetAng = Math.PI; e.modeTimer = 10;
    e.moveMode = motion === 'walk' ? 'walk' : 'pause';
    if (motion === 'curl') {
      e.deathCurl = Math.min(1, e.deathCurl + dt * 0.8);
      stepCreatureBiology(e, dt, simTime, false, false, e.deathCurl < 1, () => 0);
      if (e.deathCurl < 1) return;
      e.state = 'dead';
      stepCreatureBiology(e, dt, simTime, false, false, false, () => 0);
      e.state = 'new';
      return;
    }
    stepCreatureBiology(e, dt, simTime, false, false, false, () => 0);
    e.rig.root.position.set(0, 0, 0);
  }

  function frame(ms) {
    if (!open) return;
    raf = requestAnimationFrame(frame);
    const dt = Math.min(0.05, (ms - lastMs) / 1000 || 0);
    lastMs = ms;
    simTime += dt;
    if (entity) animateEntity(dt);
    controls.update();
    renderer.render(scene, camera);
  }

  function openViewer(id) {
    if (open) { if (id) selectById(id); return; }
    open = true;
    root.hidden = false;
    onToggle(true);
    if (!renderer) { initScene(); setView('iso'); setRotate(!matchMedia('(prefers-reduced-motion: reduce)').matches); }
    renderList();
    resize();
    selectById(id || current?.id);
    lastMs = performance.now();
    raf = requestAnimationFrame(frame);
    $('viewerClose').focus({ preventScroll: true });
  }

  function selectById(id) {
    const cat = getCatalog();
    const spec = cat.find((s) => s.id === id) || cat[0];
    if (spec) show(spec);
  }

  function closeViewer() {
    if (!open) return;
    open = false;
    cancelAnimationFrame(raf);
    root.hidden = true;
    onToggle(false);
  }

  function step(delta) {
    const cat = [...list.querySelectorAll('button')].map((b) => b.dataset.id);
    selectById(cat[(cat.indexOf(current.id) + delta + cat.length) % cat.length]);
  }

  document.querySelectorAll('#viewerViews [data-view]').forEach((b) => b.addEventListener('click', () => { setRotate(false); setView(b.dataset.view); }));
  document.querySelectorAll('#viewerMotion [data-motion]').forEach((b) => b.addEventListener('click', () => setMotion(b.dataset.motion)));
  $('viewerRotate').addEventListener('click', () => setRotate(!controls.autoRotate));
  $('viewerBackdrop').addEventListener('click', () => setBackdrop(root.classList.contains('light-stage') ? 'dark' : 'light'));
  $('viewerSpawn').addEventListener('click', () => { onSpawn(current); closeViewer(); });
  $('viewerDelete').addEventListener('click', async () => {
    const spec = current;
    if (!confirm(`${spec.name} ve dosyaları kalıcı olarak silinsin mi?`)) return;
    try {
      const rig = entity;
      await onDelete(spec);
      if (rig === entity) { scene.remove(entity.rig.root); entity.rig.dispose?.(); entity = null; }
      renderList();
      selectById(null);
    } catch (e) {
      $('viewerText').textContent = e.message;
    }
  });
  $('viewerClose').addEventListener('click', closeViewer);
  window.addEventListener('keydown', (ev) => {
    if (!open || ev.target.matches?.('input, select, textarea')) return;
    if (ev.key === 'Escape') closeViewer();
    else if (ev.key === 'ArrowDown' || ev.key === 'ArrowRight') { ev.preventDefault(); step(1); }
    else if (ev.key === 'ArrowUp' || ev.key === 'ArrowLeft') { ev.preventDefault(); step(-1); }
  });

  return { open: openViewer, close: closeViewer, isOpen: () => open };
}
