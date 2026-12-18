// 2D 뷰: 책표지 펼침면(뒤표지 | 책등 | 앞표지) + 제목 레터링 단독 보기
const FACE_W = 135, SPINE_W = 20, H = 195; // mm
const PPM = 5;                              // 펼침면 px/mm
const PANEL = [247, 247, 245];              // 사진 자리 흰 사각형

function loadImage(url) {
  return new Promise((res, rej) => {
    const im = new Image();
    im.onload = () => res(im);
    im.onerror = rej;
    im.src = encodeURI(url);
  });
}
function hexRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function mk(w, h) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  return [c, c.getContext('2d', { willReadFrequently: true })];
}

// 마스크(R=박, G=형압 높이, B=흰 판) 픽셀을 표지색/박색으로 칠하기
function paint(d, mask, W, Hh, grain, { cover, foil, foilOn, metal, flat = false }) {
  const c = hexRgb(cover), f = hexRgb(foil);
  const lum = (c[0] * 0.299 + c[1] * 0.587 + c[2] * 0.114) / 255;
  const edge = lum < 0.25 ? 90 : 120;
  for (let y = 0; y < Hh; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x, j = i * 4;
      const fk = foilOn ? mask[j] / 255 : 0, pk = mask[j + 2] / 255;
      const a = (x > 0 && y > 0) ? mask[j - W * 4 - 4 + 1] : 0;
      const b = (x < W - 1 && y < Hh - 1) ? mask[j + W * 4 + 4 + 1] : 0;
      const gr = 1 + (grain ? grain[i] : 0);
      let r = c[0] * gr, g = c[1] * gr, bl = c[2] * gr;
      if (fk > 0) {
        const shade = metal ? 0.82 + 0.36 * Math.max(0, Math.sin((x * 0.6 - y) / W * 9 + 1.2)) : 1;
        r += (f[0] * shade - r) * fk; g += (f[1] * shade - g) * fk; bl += (f[2] * shade - bl) * fk;
      }
      if (pk > 0) { r += (PANEL[0] - r) * pk; g += (PANEL[1] - g) * pk; bl += (PANEL[2] - bl) * pk; }
      const sh = flat ? 0 : ((b - a) / 255) * edge;   // flat: 형압 음영 없음
      d[j] = r - sh; d[j + 1] = g - sh; d[j + 2] = bl - sh; d[j + 3] = 255;
    }
  }
  return lum;
}

export class Lettering {
  constructor(spreadCanvas, titleCanvas) {
    this.canvas = spreadCanvas;
    this.titleCanvas = titleCanvas;
    this.W = Math.round((FACE_W * 2 + SPINE_W) * PPM);
    this.H = Math.round(H * PPM);
    spreadCanvas.width = this.W; spreadCanvas.height = this.H;
    this.ctx = spreadCanvas.getContext('2d', { willReadFrequently: true });
    this.token = 0;
    this.grain = new Float32Array(this.W * this.H);
    for (let y = 0; y < this.H; y++) for (let x = 0; x < this.W; x++) {
      this.grain[y * this.W + x] = (((x % 2) ^ (y % 2)) ? 0.012 : -0.012) + (Math.random() - 0.5) * 0.03;
    }
  }

  async setVariant(v, q = '') {
    const my = ++this.token;
    const faces = (v && v.faces) || {};
    const layout = { back: [0, FACE_W], spine: [FACE_W, SPINE_W], front: [FACE_W + SPINE_W, FACE_W] };
    const [off, oc] = mk(this.W, this.H);
    oc.fillStyle = '#000'; oc.fillRect(0, 0, this.W, this.H);
    await Promise.all(Object.entries(layout).map(async ([k, [x, w]]) => {
      const f = faces[k];
      if (!f) return;
      const im = await loadImage(f.mask + q);
      oc.drawImage(im, Math.round(x * PPM), 0, Math.round(w * PPM), this.H);
    }));
    const t = faces.front && faces.front.title;
    const tImg = t ? await loadImage(t.mask + q) : null;
    if (my !== this.token) return;
    this.base = oc.getImageData(0, 0, this.W, this.H).data;
    this.title = t ? { ...t, img: tImg } : null;
    this.empty = !Object.keys(faces).length;
    this.folds = [FACE_W * PPM, (FACE_W + SPINE_W) * PPM];
  }

  // 제목 레이어를 배율 s로 펼침면 마스크에 합성
  composeMask(s) {
    const mask = new Uint8ClampedArray(this.base);
    const t = this.title;
    if (!t) return mask;
    const [x, y, w, h] = t.rect;
    const fx = (FACE_W + SPINE_W) * PPM, fw = FACE_W * PPM, fh = this.H;
    const cx = fx + (x + w / 2) * fw, cy = (y + h / 2) * fh;
    const dw = w * fw * s, dh = h * fh * s;
    const x0 = Math.floor(cx - dw / 2), y0 = Math.floor(cy - dh / 2);
    const bw = Math.ceil(dw) + 2, bh = Math.ceil(dh) + 2;
    const [, tc] = mk(bw, bh);
    tc.fillStyle = '#000'; tc.fillRect(0, 0, bw, bh);
    tc.imageSmoothingQuality = 'high';
    tc.drawImage(t.img, cx - dw / 2 - x0, cy - dh / 2 - y0, dw, dh);
    const td = tc.getImageData(0, 0, bw, bh).data;
    for (let yy = 0; yy < bh; yy++) {
      const Y = y0 + yy; if (Y < 0 || Y >= this.H) continue;
      for (let xx = 0; xx < bw; xx++) {
        const X = x0 + xx; if (X < fx || X >= this.W) continue;
        const j = (Y * this.W + X) * 4, k = (yy * bw + xx) * 4;
        mask[j] = Math.max(mask[j], td[k]); mask[j + 1] = Math.max(mask[j + 1], td[k + 1]);
      }
    }
    return mask;
  }

  render(opts) {
    if (!this.base) return;
    const { W, H: Hh, ctx } = this;
    const out = ctx.createImageData(W, Hh);
    const lum = paint(out.data, this.composeMask(opts.titleScale || 1), W, Hh, this.grain, opts);
    ctx.putImageData(out, 0, 0);
    ctx.save();
    for (const fx of this.folds) {
      const grd = ctx.createLinearGradient(fx - 6, 0, fx + 6, 0);
      grd.addColorStop(0, 'rgba(0,0,0,0)'); grd.addColorStop(0.5, lum < 0.3 ? 'rgba(255,255,255,0.10)' : 'rgba(0,0,0,0.16)'); grd.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = grd; ctx.fillRect(fx - 6, 0, 12, Hh);
    }
    if (this.empty) {
      ctx.fillStyle = lum < 0.4 ? 'rgba(255,255,255,0.55)' : 'rgba(0,0,0,0.45)';
      ctx.font = `600 ${Math.round(Hh * 0.035)}px "Noto Sans KR", sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText('시안 준비 중', W * 0.75, Hh * 0.5);
    }
    ctx.restore();
    this.renderTitle(opts);
  }

  // 제목만: 1도(블랙) 원고를 흰 바탕 175 x 70 mm 판에 실제 크기 비율로 배치
  renderTitle(opts) {
    const cv = this.titleCanvas;
    const ppm = 10, bandW = 175 * ppm, bandH = 70 * ppm;
    cv.width = bandW; cv.height = bandH;
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, bandW, bandH);
    const t = this.title;
    if (!t) {
      ctx.fillStyle = 'rgba(0,0,0,0.35)';
      ctx.font = '600 34px "Noto Sans KR", sans-serif'; ctx.textAlign = 'center';
      ctx.fillText('시안 준비 중', bandW / 2, bandH / 2);
      return;
    }
    const s = opts.titleScale || 1;
    const iw = t.img.width * s, ih = t.img.height * s; // 마스크 10px/mm = 판 ppm
    const [, mc] = mk(bandW, bandH);
    mc.fillStyle = '#000'; mc.fillRect(0, 0, bandW, bandH);
    mc.imageSmoothingQuality = 'high';
    mc.drawImage(t.img, (bandW - iw) / 2, (bandH - ih) / 2, iw, ih);
    const m = mc.getImageData(0, 0, bandW, bandH).data;
    const out = ctx.createImageData(bandW, bandH);
    const d = out.data;
    for (let j = 0; j < d.length; j += 4) {
      const v = 255 - m[j];          // R = 글자
      d[j] = d[j + 1] = d[j + 2] = v; d[j + 3] = 255;
    }
    ctx.putImageData(out, 0, 0);
  }
}

// ---------- 시안 비교 화면용 ----------
// 앞표지 마스크 + 제목 이미지 불러오기 (시안별 1회)
export async function loadFront(v) {
  const f = v && v.faces && v.faces.front;
  if (!f) return null;
  const q = '?' + (v.mtime || '');
  const [mask, title, photo] = await Promise.all([loadImage(f.mask + q), f.title ? loadImage(f.title.mask + q) : null,
    f.photo ? loadImage(f.photo + q) : null]);
  return { mask, title, photo, rect: f.title ? f.title.rect : null };
}

// 평면 표지 카드: 표지색 + 박색 (그림자 없음)
export function paintCard(face, W, opts) {
  const Hh = Math.round(W * H / FACE_W);
  const [cv, g] = mk(W, Hh);
  g.fillStyle = '#000'; g.fillRect(0, 0, W, Hh);
  g.drawImage(face.mask, 0, 0, W, Hh);
  if (face.title) {
    const [x, y, w, h] = face.rect;
    g.globalCompositeOperation = 'lighten';
    g.drawImage(face.title, x * W, y * Hh, w * W, h * Hh);
    g.globalCompositeOperation = 'source-over';
  }
  const d = g.getImageData(0, 0, W, Hh);
  const mask = new Uint8ClampedArray(d.data);
  paint(d.data, mask, W, Hh, null, { ...opts, flat: true });   // 미리보기 카드는 평면 (형압 음영 없음)
  g.putImageData(d, 0, 0);
  if (face.photo) {   // 사진 텍스처는 사진 자리 밖이 흰색 → 곱하기로 사진 자리에만 보임
    g.globalCompositeOperation = 'multiply';
    g.drawImage(face.photo, 0, 0, W, Hh);
    g.globalCompositeOperation = 'source-over';
  }
  return cv;
}

// 제목 1도(블랙): 투명 바탕에 검은 글자
export function paintTitle(face) {
  const im = face.title;
  const [cv, g] = mk(im.width, im.height);
  g.drawImage(im, 0, 0);
  const d = g.getImageData(0, 0, im.width, im.height), p = d.data;
  for (let j = 0; j < p.length; j += 4) { const a = p[j]; p[j] = p[j + 1] = p[j + 2] = 17; p[j + 3] = a; }
  g.putImageData(d, 0, 0);
  return cv;
}
