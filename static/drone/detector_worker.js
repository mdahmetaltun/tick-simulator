import { findCandidates, findCreature } from './detector.js';

// Ağır görüntü işleri burada yapılır; ekran akıcı kalır.

let board = null;
/** Anlık görüntünün pikselleri. Ekran kartını beklemek yalnız bu iş parçacığını durdurur. */
function pixels(bmp, W, H) {
  if (!board || board.canvas.width < W || board.canvas.height < H) board = new OffscreenCanvas(Math.max(W, board?.canvas.width || 0), Math.max(H, board?.canvas.height || 0)).getContext('2d');
  board.globalCompositeOperation = 'copy'; board.drawImage(bmp, 0, 0);
  return board.getImageData(0, 0, W, H);
}

async function toJpeg(bitmap, sx, sy, s, size = 224) {
  const c = new OffscreenCanvas(size, size), g = c.getContext('2d');
  g.imageSmoothingQuality = 'high'; g.drawImage(bitmap, sx, sy, s, s, 0, 0, size, size);
  const bytes = new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg', quality: 0.92 })).arrayBuffer());
  let str = ''; for (let i = 0; i < bytes.length; i += 8192) str += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return { b64: btoa(str), preview: c.transferToImageBitmap() };
}

function meanLuma(a, W, H, x, y, r) {
  let s = 0, n = 0;
  for (let j = Math.max(0, Math.round(y - r)); j <= Math.min(H - 1, y + r); j++) for (let i = Math.max(0, Math.round(x - r)); i <= Math.min(W - 1, x + r); i++) {
    if ((i - x) ** 2 + (j - y) ** 2 > r * r) continue;
    const k = (j * W + i) * 4; s += a[k] + a[k + 1] + a[k + 2]; n++;
  }
  return n ? s / n / 3 : 0;
}

const jobs = {
  async read({ bmp, W, H }) { const { data } = pixels(bmp, W, H); bmp.close(); return [{ px: data }, [data.buffer]]; },

  async scan({ bmp, W, H, pxPerMm, scale }) {
    const a = pixels(bmp, W, H).data;
    const found = findCandidates(a, W, H, { pxPerMm, scale, max: 10 });
    const preview = await createImageBitmap(bmp, { resizeWidth: 960, resizeHeight: Math.round(960 * H / W), resizeQuality: 'medium' });
    bmp.close();
    return [{ found, preview }, [preview]];
  },

  /** Dar açılı bakış: ortadaki canlıyı çerçeveler, çevresini modele hazırlar. */
  async look({ bmp, W, pxPerMm, scale, classify }) {
    const a = pixels(bmp, W, W).data;
    const u = pxPerMm * scale, c = findCreature(a, W, { pxPerMm, scale });
    // İki kadraj: yaprak gövdenin bir bölümünü örttüyse geniş olan daha doğru çerçeveler
    const sides = (c ? [Math.max(4.5, c.sizeMm * 2.2), Math.max(5.5, c.sizeMm * 3.0)] : [12]).map((mm) => Math.min(W, mm * u));
    const x = c ? c.x : W / 2, y = c ? c.y : W / 2;
    const out = { found: !!c, x, y, sizeMm: c?.sizeMm ?? 0, dark: c ? meanLuma(a, W, W, x, y, Math.max(2, c.sizeMm * u * 0.28)) : 0 };
    const crops = await Promise.all(sides.map((s) => toJpeg(bmp, Math.min(W - s, Math.max(0, x - s / 2)), Math.min(W - s, Math.max(0, y - s / 2)), s)));
    bmp.close();
    out.b64 = classify ? crops.map((j) => j.b64) : [];
    out.previews = crops.map((j) => j.preview);
    return [out, out.previews];
  },
};

self.onmessage = async ({ data }) => {
  try { const [out, transfer] = await jobs[data.type](data); self.postMessage({ id: data.id, ...out }, transfer); } catch (e) { self.postMessage({ id: data.id, error: String(e?.message || e) }); }
};
