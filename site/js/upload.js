// 직접 올린 템플릿(.ai / .pdf) → 시안 하나
// 파일은 서버로 보내지 않고 브라우저 안에서만 읽음. tools/build_templates.py 와 같은 마스크를 만듦
//   R = 박(벡터 전부), G = 형압 높이, B = 사진 자리(흰 판)
// 템플릿 규칙 (Illustrator에서 'PDF 호환 파일 만들기'를 켜고 저장)
//   - 좁은 대지 = 책등, 넓은 대지 = 순서대로 앞표지, 뒤표지
//   - X 표시가 있는 빈 사각형(또는 배치한 사진) = 사진 자리 → 흰 판
//   - 앞표지에서 가장 큰 글자 줄 = 제목 → 레터링 크기 조절·상단 레터링에 사용
const PDFJS = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/';
const PX = 10;                 // 텍스처 px/mm (기존 시안과 같음)
const PT = 72 / 25.4;          // pt/mm
const TITLE_SS = 3;            // 제목은 3배 해상도
const SPINE_MM = 20;           // 3D 모델 책등 폭

let pdfjsP = null;
function pdfjs() {
  if (!pdfjsP) {
    pdfjsP = import(PDFJS + 'build/pdf.min.mjs').then((m) => {
      m.GlobalWorkerOptions.workerSrc = PDFJS + 'build/pdf.worker.min.mjs';
      return m;
    });
    pdfjsP.catch(() => { pdfjsP = null; });
  }
  return pdfjsP;
}

function canvas(w, h) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  return [c, c.getContext('2d', { willReadFrequently: true })];
}

// 페이지(또는 그 일부)를 투명 바탕으로 그려 알파(0~1)만 꺼냄
async function renderAlpha(page, scale, clip = null) {
  const vp = page.getViewport({ scale, offsetX: clip ? -clip[0] : 0, offsetY: clip ? -clip[1] : 0 });
  const w = clip ? clip[2] : Math.round(vp.width), h = clip ? clip[3] : Math.round(vp.height);
  const [c, g] = canvas(w, h);
  await page.render({ canvasContext: g, viewport: vp, background: 'rgba(0,0,0,0)', annotationMode: 0 }).promise;
  const d = g.getImageData(0, 0, w, h).data;
  const a = new Float32Array(w * h);
  for (let i = 0; i < a.length; i++) a[i] = d[i * 4 + 3] / 255;
  c.width = c.height = 0;
  return { a, w, h };
}

// 가우시안 흐림 (가로·세로 분리)
function blur(src, w, h, sigma) {
  const r = Math.max(1, Math.ceil(sigma * 3)), k = new Float32Array(r * 2 + 1);
  let s = 0;
  for (let i = -r; i <= r; i++) { k[i + r] = Math.exp(-(i * i) / (2 * sigma * sigma)); s += k[i + r]; }
  for (let i = 0; i < k.length; i++) k[i] /= s;
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const o = y * w;
    for (let x = 0; x < w; x++) {
      let v = 0;
      for (let i = -r; i <= r; i++) { const xx = x + i; if (xx >= 0 && xx < w) v += src[o + xx] * k[i + r]; }
      tmp[o + x] = v;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let v = 0;
      for (let i = -r; i <= r; i++) { const yy = y + i; if (yy >= 0 && yy < h) v += tmp[yy * w + x] * k[i + r]; }
      out[y * w + x] = v;
    }
  }
  return out;
}

function debossHeight(foil, panel, w, h, k = 1) {
  const f = blur(foil, w, h, 1.1 * k);
  const p = panel ? blur(panel, w, h, 1.6 * k) : null;
  const out = new Float32Array(w * h);
  for (let i = 0; i < out.length; i++) out[i] = Math.max(Math.min(1, f[i] * 1.15), p ? p[i] * 0.75 : 0);
  return out;
}

// 사진 자리 찾기: X 표시 빈 사각형(선만 있고 테두리에 몰림) 또는 꽉 찬 큰 사각형(배치 사진)
function findPanels(a, w, h) {
  const lab = new Int32Array(w * h), stack = new Int32Array(w * h);
  const rects = [];
  const minFrame = 8 * PX, minSolid = 15 * PX, band = Math.max(3, Math.round(0.8 * PX));
  let n = 0;
  for (let s = 0; s < w * h; s++) {
    if (lab[s] || a[s] < 0.5) continue;
    n++;
    let sp = 0, x0 = w, y0 = h, x1 = 0, y1 = 0;
    const pix = [];
    stack[sp++] = s; lab[s] = n;
    while (sp) {
      const p = stack[--sp], x = p % w, y = (p - x) / w;
      pix.push(p);
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy; if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx; if (xx < 0 || xx >= w) continue;
          const q = yy * w + xx;
          if (!lab[q] && a[q] >= 0.5) { lab[q] = n; stack[sp++] = q; }
        }
      }
    }
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1, area = bw * bh, cnt = pix.length;
    if (area > w * h * 0.8) continue;                       // 배경처럼 대지를 거의 다 덮는 것은 제외
    // 사각 테두리: 네 변이 모두 거의 끝까지 그어져 있어야 함 (원·타원 로고 테두리는 제외)
    const top = new Uint8Array(bw), bot = new Uint8Array(bw), lef = new Uint8Array(bh), rig = new Uint8Array(bh);
    for (const p of pix) {
      const x = p % w, y = (p - x) / w;
      if (y - y0 < band) top[x - x0] = 1;
      if (y1 - y < band) bot[x - x0] = 1;
      if (x - x0 < band) lef[y - y0] = 1;
      if (x1 - x < band) rig[y - y0] = 1;
    }
    const cov = (arr) => arr.reduce((s, v) => s + v, 0) / arr.length;
    const sides = Math.min(cov(top), cov(bot), cov(lef), cov(rig));
    const frame = bw >= minFrame && bh >= minFrame && cnt / area < 0.25 && sides > 0.9;
    const solid = bw >= minSolid && bh >= minSolid && cnt / area > 0.92;
    if (frame || solid) rects.push([x0, y0, x1 + 1, y1 + 1]);
  }
  return rects;
}

// 앞표지 제목: 잉크가 있는 가로 띠 중 가장 높은 것 (3mm 이상)
function findTitle(foil, w, h) {
  const rows = new Uint8Array(h);
  for (let y = 0; y < h; y++) { const o = y * w; for (let x = 0; x < w; x++) if (foil[o + x] > 0.3) { rows[y] = 1; break; } }
  const gap = Math.round(1.2 * PX);
  let best = null, y = 0;
  while (y < h) {
    if (!rows[y]) { y++; continue; }
    let y0 = y, y1 = y, miss = 0;
    for (y = y + 1; y < h; y++) {
      if (rows[y]) { y1 = y; miss = 0; } else if (++miss > gap) break;
    }
    const bh = y1 - y0 + 1;
    if (bh >= 3 * PX && bh <= 60 * PX && (!best || bh > best[1] - best[0])) best = [y0, y1 + 1];
  }
  if (!best) return null;
  let x0 = w, x1 = 0;
  for (let yy = best[0]; yy < best[1]; yy++) {
    const o = yy * w;
    for (let x = 0; x < w; x++) if (foil[o + x] > 0.05) { if (x < x0) x0 = x; if (x > x1) x1 = x; }
  }
  return x1 > x0 ? [x0, best[0], x1 + 1, best[1]] : null;
}

// 채널 배열 → PNG blob URL
async function toURL(chs, w, h) {
  const [c, g] = canvas(w, h);
  const im = g.createImageData(w, h), d = im.data;
  for (let i = 0; i < w * h; i++) {
    d[i * 4] = Math.round(Math.min(1, chs[0][i]) * 255);
    d[i * 4 + 1] = Math.round(Math.min(1, chs[1][i]) * 255);
    d[i * 4 + 2] = chs[2] ? Math.round(Math.min(1, chs[2][i]) * 255) : 0;
    d[i * 4 + 3] = 255;
  }
  g.putImageData(im, 0, 0);
  const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
  c.width = c.height = 0;
  return URL.createObjectURL(blob);
}

async function face(page, kind) {
  const scale = PX / PT;
  let { a: foil, w, h } = await renderAlpha(page, scale);
  const panel = new Float32Array(w * h);
  for (const [x0, y0, x1, y1] of findPanels(foil, w, h)) {
    for (let y = Math.max(0, y0 - 2); y < Math.min(h, y1 + 2); y++) {
      for (let x = Math.max(0, x0 - 2); x < Math.min(w, x1 + 2); x++) {
        foil[y * w + x] = 0;
        if (x >= x0 && x < x1 && y >= y0 && y < y1) panel[y * w + x] = 1;
      }
    }
  }
  const res = { w, h, photo: null };

  if (kind === 'front') {
    const t = findTitle(foil, w, h);
    if (t) {
      const [ix0, iy0, ix1, iy1] = t, pad = 6;
      const cx0 = Math.max(0, ix0 - pad), cy0 = Math.max(0, iy0 - pad), cx1 = Math.min(w, ix1 + pad), cy1 = Math.min(h, iy1 + pad);
      const S = TITLE_SS;
      const hi = await renderAlpha(page, scale * S, [cx0 * S, cy0 * S, (cx1 - cx0) * S, (cy1 - cy0) * S]);
      res.title = {
        mask: await toURL([hi.a, debossHeight(hi.a, null, hi.w, hi.h, S)], hi.w, hi.h),
        rect: [cx0 / w, cy0 / h, (cx1 - cx0) / w, (cy1 - cy0) / h],
        ink_mm: [+((ix1 - ix0) / PX).toFixed(2), +((iy1 - iy0) / PX).toFixed(2)],
      };
      for (let y = cy0; y < cy1; y++) foil.fill(0, y * w + cx0, y * w + cx1);
    }
  }

  if (kind === 'spine' && Math.abs(w - SPINE_MM * PX) > PX / 2) {
    // 3D 책등(20mm)에 맞춤: 내용이 가운데 20mm 안에 있으면 가운데만 자르고, 넘치면 폭을 줄임
    const tw = SPINE_MM * PX;
    let x0 = w, x1 = -1;
    for (let i = 0; i < foil.length; i++) if (foil[i] > 0.05) { const x = i % w; if (x < x0) x0 = x; if (x > x1) x1 = x; }
    const off = Math.round((w - tw) / 2);
    const fits = w > tw && (x1 < 0 || (x0 >= off && x1 < off + tw));
    const pick = (src) => {
      const out = new Float32Array(tw * h);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < tw; x++) {
          const sx = fits ? x + off : Math.min(w - 1, Math.floor((x + 0.5) * w / tw));
          out[y * tw + x] = src[y * w + sx];
        }
      }
      return out;
    };
    foil = pick(foil);
    const p2 = pick(panel);
    w = tw; res.w = tw;
    res.mask = await toURL([foil, debossHeight(foil, p2, w, h), p2], w, h);
    return res;
  }

  res.mask = await toURL([foil, debossHeight(foil, panel, w, h), panel], w, h);
  return res;
}

let seq = 0;
export async function templateFromFile(file) {
  const lib = await pdfjs();
  const data = new Uint8Array(await file.arrayBuffer());
  let doc;
  try {
    doc = await lib.getDocument({
      data, cMapUrl: PDFJS + 'cmaps/', cMapPacked: true,
      standardFontDataUrl: PDFJS + 'standard_fonts/', isEvalSupported: false,
    }).promise;
  } catch (e) {
    throw new Error('파일을 읽을 수 없어요. Illustrator에서 "PDF 호환 파일 만들기"를 켜고 다시 저장해 주세요.');
  }
  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const p = await doc.getPage(i), vp = p.getViewport({ scale: 1 });
    pages.push({ p, w: vp.width, h: vp.height });
  }
  const narrow = pages.filter((x) => x.w < x.h * 0.3), wide = pages.filter((x) => x.w >= x.h * 0.3);
  if (!wide.length) { doc.destroy(); throw new Error('앞표지 대지를 찾지 못했어요.'); }
  const faces = { front: await face(wide[0].p, 'front') };
  if (narrow[0]) faces.spine = await face(narrow[0].p, 'spine');
  if (wide[1]) faces.back = await face(wide[1].p, 'back');
  const size_mm = [+(wide[0].w / PT).toFixed(1), +(wide[0].h / PT).toFixed(1)];
  doc.destroy();
  const name = file.name.replace(/\.(ai|pdf)$/i, '');
  return { id: `u${++seq}`, name, size_mm, faces, upload: true };
}
