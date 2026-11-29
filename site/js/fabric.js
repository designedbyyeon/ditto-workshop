// 절차적 원단 텍스처 (타일링) — 캔버스(평직) / 벨벳
import * as THREE from 'three';

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

// 타일링 value noise
function makeNoise(size, cells, seed) {
  const r = rng(seed);
  const g = new Float32Array(cells * cells).map(() => r());
  const out = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const fx = (x / size) * cells, fy = (y / size) * cells;
      const x0 = Math.floor(fx), y0 = Math.floor(fy);
      const tx = fx - x0, ty = fy - y0;
      const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
      const a = g[(y0 % cells) * cells + (x0 % cells)];
      const b = g[(y0 % cells) * cells + ((x0 + 1) % cells)];
      const c = g[((y0 + 1) % cells) * cells + (x0 % cells)];
      const d = g[((y0 + 1) % cells) * cells + ((x0 + 1) % cells)];
      out[y * size + x] = (a + (b - a) * sx) * (1 - sy) + (c + (d - c) * sx) * sy;
    }
  }
  return out;
}

function toTextures(size, height, albedo, strength) {
  const n = new Uint8Array(size * size * 4);
  const a = new Uint8Array(size * size * 4);
  const H = (x, y) => height[((y + size) % size) * size + ((x + size) % size)];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (H(x + 1, y) - H(x - 1, y)) * strength;
      const dy = (H(x, y + 1) - H(x, y - 1)) * strength;
      let nx = -dx, ny = -dy, nz = 1;
      const l = Math.hypot(nx, ny, nz);
      const i = (y * size + x) * 4;
      n[i] = (nx / l * 0.5 + 0.5) * 255;
      n[i + 1] = (ny / l * 0.5 + 0.5) * 255;
      n[i + 2] = (nz / l * 0.5 + 0.5) * 255;
      n[i + 3] = 255;
      const v = Math.max(0, Math.min(255, (albedo[y * size + x] / 1.5) * 255));
      a[i] = a[i + 1] = a[i + 2] = v; a[i + 3] = 255;
    }
  }
  const mk = (data) => {
    const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.magFilter = THREE.LinearFilter;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.generateMipmaps = true;
    t.colorSpace = THREE.NoColorSpace;
    t.needsUpdate = true;
    return t;
  };
  return { normal: mk(n), albedo: mk(a) };
}

// 북클로스(평직 캔버스): 64올 / 타일
export function makeCanvasFabric() {
  const S = 512, N = 64, C = S / N;
  const r = rng(7);
  const thW = Array.from({ length: N }, () => 0.8 + r() * 0.35);
  const thF = Array.from({ length: N }, () => 0.8 + r() * 0.35);
  const brW = Array.from({ length: N }, () => 0.94 + r() * 0.12);
  const brF = Array.from({ length: N }, () => 0.94 + r() * 0.12);
  const fib = makeNoise(S, 128, 3), slub = makeNoise(S, 16, 11);
  const h = new Float32Array(S * S), alb = new Float32Array(S * S);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const i = Math.floor(x / C), j = Math.floor(y / C);
      const fx = (x % C + 0.5) / C, fy = (y % C + 0.5) / C;
      const cw = Math.sqrt(Math.sin(Math.PI * fx));
      const cf = Math.sqrt(Math.sin(Math.PI * fy));
      const warp = cw * (0.55 + 0.45 * Math.cos(Math.PI * (y / C - 0.5) + Math.PI * i)) * thW[i];
      const weft = cf * (0.55 + 0.45 * Math.cos(Math.PI * (x / C - 0.5) + Math.PI * (j + 1))) * thF[j];
      const k = y * S + x;
      const top = warp > weft;
      const hv = Math.max(warp, weft) + (fib[k] - 0.5) * 0.18 + (slub[k] - 0.5) * 0.12;
      h[k] = hv;
      const ao = 0.72 + 0.28 * Math.min(1, Math.max(0, hv));
      alb[k] = ao * (top ? brW[i] : brF[j]) * (0.96 + fib[k] * 0.08) * 1.08;
    }
  }
  const t = toTextures(S, h, alb, 2.2);
  t.tile = 52;          // 1 타일 = 52 unit (= 26mm, 올 간격 약 0.4mm)
  t.strength = 0.9;
  return t;
}

// 벨벳: 아주 고운 파일 + 은은한 결/눌림
export function makeVelvetFabric() {
  const S = 512;
  const fine = makeNoise(S, 256, 21), mid = makeNoise(S, 64, 5), low = makeNoise(S, 8, 9), streak = new Float32Array(S * S);
  const sN = makeNoise(S, 32, 77);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    // 세로 방향으로 늘어난 결(브러시 방향)
    const yy = Math.floor(y / 6) * 6;
    streak[y * S + x] = sN[yy * S + x];
  }
  const h = new Float32Array(S * S), alb = new Float32Array(S * S);
  for (let k = 0; k < S * S; k++) {
    h[k] = fine[k] * 0.35 + mid[k] * 0.25 + streak[k] * 0.15;
    alb[k] = (0.93 + low[k] * 0.1 + mid[k] * 0.05 + (fine[k] - 0.5) * 0.04) * 1.0;
  }
  const t = toTextures(S, h, alb, 1.2);
  t.tile = 70;
  t.strength = 0.35;
  return t;
}

// 내지 단면 줄무늬
export function makePageLines() {
  const N = 1024, d = new Uint8Array(N * 4), r = rng(42);
  for (let i = 0; i < N; i++) {
    const v = (0.82 + r() * 0.18) * 255;
    d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = v; d[i * 4 + 3] = 255;
  }
  const t = new THREE.DataTexture(d, 1, N, THREE.RGBAFormat);
  t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearFilter;
  t.colorSpace = THREE.NoColorSpace; t.needsUpdate = true;
  return t;
}
