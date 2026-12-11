import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { Book } from './book.js';
import { loadFront, paintCard, paintTitle } from './lettering.js';
import { templateFromFile } from './upload.js';

// ---------------- 프리셋 ----------------
const FOILS = [
  { id: 'gold', name: '금박', color: '#e9c472', metal: 1 },
  { id: 'palegold', name: '연금박', color: '#e8d39a', metal: 1 },
  { id: 'silver', name: '은박', color: '#d5d8dd', metal: 1 },
  { id: 'copper', name: '동박', color: '#c47b55', metal: 1 },
  { id: 'rosegold', name: '로즈골드', color: '#e0a593', metal: 1 },
  { id: 'black', name: '먹박', color: '#121212', metal: 0 },
  { id: 'white', name: '백박', color: '#f3efe6', metal: 0 },
  { id: 'red', name: '적박', color: '#b3242a', metal: 0.55 },
  { id: 'blind', name: '형압만', color: null, metal: 0 },
];
// 표지색은 책마다 고정 (캔버스 천)
const BOOK_COVER = { '춘향전': '#9cc93f', '낯선 여인의 키스': '#161616' };
// 직접 올린 템플릿: 표지색을 고를 수 있음
const UPLOAD_ID = 'upload';
const COVERS = [
  { name: '검정', color: '#161616' }, { name: '연두', color: '#9cc93f' }, { name: '남색', color: '#1f2b4a' },
  { name: '버건디', color: '#5b1b25' }, { name: '진녹', color: '#1f3d2c' }, { name: '회색', color: '#8d8c88' },
  { name: '하늘', color: '#9fb8cf' }, { name: '아이보리', color: '#e9e3d3' },
];
const BOOK_ROT = 0.72;           // 가운데 책 기본 각도 (책등이 왼쪽에 보이도록)
const BOOK_H = 390;              // 모델 높이 (0.5mm 단위)

// ---------------- 상태 ----------------
const state = {
  book: null, variant: null, cover: '#161616',
  foil: 'gold', foilCustom: '#e9c472',
  gloss: 80, deboss: 0.25, titleH: null,   // 박 광택(유광 80)·형압 깊이(0.25mm)는 고정
  uploadCover: '#161616',
};
let manifest = { books: [] };
const fronts = new Map();        // "책 id/시안 id" -> 앞표지 이미지
const DEMO = +(new URLSearchParams(location.search).get('demo') ?? 0); // 테스트: 같은 시안을 반복 배치할 개수 (?demo=7)

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'style') e.style.cssText = v;
    else e.setAttribute(k, v);
  }
  for (const c of children) if (c != null) e.append(c);
  return e;
}

// 화면 높이: 휴대폰에서 스크롤로 주소창이 접혔다 펴져도 변하지 않는 값 (100lvh)
// → 스크롤할 때 책 크기·위치가 바뀌거나 3D 화면이 늘어나 보이지 않게
const vhProbe = el('div', { style: 'position:fixed;left:0;top:0;width:0;height:100vh;height:100lvh;visibility:hidden;pointer-events:none' });
document.body.append(vhProbe);
function viewH() { return vhProbe.offsetHeight || window.innerHeight; }

// ---------------- 3D (가운데 책 한 권) ----------------
const viewport = $('#viewport');
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: false });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.NeutralToneMapping;
const stage3d = el('div', { id: 'stage3d' });
document.body.append(stage3d);
stage3d.append(renderer.domElement);

const scene = new THREE.Scene();
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.03).texture;
scene.environmentIntensity = 0.9;

const camera = new THREE.PerspectiveCamera(32, 1, 10, 9000);
const controls = new OrbitControls(camera, viewport);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.enablePan = false;
controls.zoomToCursor = false;

const key = new THREE.DirectionalLight('#ffffff', 2.3); key.position.set(-500, 900, 800); scene.add(key);
const rim = new THREE.DirectionalLight('#f2f5ff', 0.9); rim.position.set(700, 400, -500); scene.add(rim);
const back = new THREE.DirectionalLight('#ffffff', 1.1); back.position.set(-350, 650, -700); scene.add(back);
scene.add(new THREE.HemisphereLight('#ffffff', '#c9c9c6', 0.45));

const book = new Book(renderer);
scene.add(book.group);

let baseDist = 1800;             // 책 높이가 slot.h 픽셀로 보이는 거리
let slot = { x: 0, y: 0, h: 300 }; // 가운데 책 자리 (ring 기준 중심, 책 높이 px)
let inst = null, spin = null;
function resize() {
  const w = innerWidth, h = viewH();
  if (!w || !h) return;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  baseDist = (BOOK_H * h / slot.h) / 2 / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  controls.minDistance = baseDist * 0.22;
  controls.maxDistance = baseDist;          // 축소는 처음 크기까지만
  if (!tween && !moved) goView(curView, true);
  invalidate();
}

const ELEV = THREE.MathUtils.degToRad(11);
function viewPos(name) {
  const f = BOOK_ROT;
  const dirs = {
    home: new THREE.Vector3(0, 0, 1),
    front: new THREE.Vector3(Math.sin(f), 0, Math.cos(f)),
    spine: new THREE.Vector3(-Math.cos(f), 0, Math.sin(f)),
    back: new THREE.Vector3(-Math.sin(f), 0, -Math.cos(f)),
  };
  const d = dirs[name].clone().multiplyScalar(Math.cos(ELEV));
  d.y = Math.sin(ELEV);
  return d.multiplyScalar(name === 'spine' ? baseDist * 0.9 : baseDist);
}
let tween = null, curView = 'home', moved = false;
function goView(name, instant = false) {
  curView = name; moved = false;
  const toP = viewPos(name), toT = new THREE.Vector3();
  $$('#views button').forEach((b) => b.classList.toggle('on', b.dataset.view === name));
  if (instant) { camera.position.copy(toP); controls.target.copy(toT); controls.update(); return; }
  const fromT = controls.target.clone();
  const sFrom = new THREE.Spherical().setFromVector3(camera.position.clone().sub(fromT));
  const sTo = new THREE.Spherical().setFromVector3(toP);
  let dTheta = sTo.theta - sFrom.theta;
  dTheta = ((dTheta + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
  tween = { t: 0, fromT, toT, sFrom, sTo, dTheta };
}
function stepTween(dt) {
  if (!tween) return;
  tween.t = Math.min(1, tween.t + dt / 0.9);
  const e = 1 - Math.pow(1 - tween.t, 3);
  controls.target.lerpVectors(tween.fromT, tween.toT, e);
  const s = new THREE.Spherical(
    THREE.MathUtils.lerp(tween.sFrom.radius, tween.sTo.radius, e),
    THREE.MathUtils.lerp(tween.sFrom.phi, tween.sTo.phi, e),
    tween.sFrom.theta + tween.dTheta * e,
  );
  camera.position.setFromSpherical(s).add(controls.target);
  if (tween.t >= 1) tween = null;
}
controls.addEventListener('start', () => {
  tween = null; moved = true;
  $$('#views button').forEach((b) => b.classList.remove('on'));
});

// 필요할 때만 그림: 돌리기·확대·전환·설정 변경·화면 이동이 있을 때만 (가만히 있을 때는 GPU를 쉬게 함)
let needFrames = 2, lastView = '';
function invalidate(n = 2) { needFrames = Math.max(needFrames, n); }
controls.addEventListener('change', () => invalidate());
const clock = new THREE.Clock();
renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 0.05);
  const busy = !!tween || !!spin;
  stepTween(dt);
  controls.update(dt);
  // 확대할수록 책을 화면 가운데로 옮기고, 다른 UI는 흐리게
  const W = innerWidth, H = viewH();
  const r = ring.getBoundingClientRect();
  let cx = r.left + slot.x, cy = r.top + slot.y;
  const dist = camera.position.distanceTo(controls.target);
  const z = THREE.MathUtils.clamp((baseDist * 0.94 - dist) / (baseDist * 0.34), 0, 1);
  zoomUI(z);
  const e = z * z * (3 - 2 * z);
  cx += (W / 2 - cx) * e; cy += (H / 2 - cy) * e;
  const view = `${W}|${H}|${cx.toFixed(1)}|${cy.toFixed(1)}`;
  if (view !== lastView) { lastView = view; invalidate(); }
  if (!busy && needFrames <= 0) return;
  needFrames--;
  camera.setViewOffset(W, H, W / 2 - cx, H / 2 - cy, W, H);
  // 시안 전환: 책이 옆에서 돌아 들어옴
  if (spin && inst) {
    // 정면(평면 카드와 같은 모습)에서 기본 각도로 돌아서며 입체가 됨
    spin.t = Math.min(1, spin.t + dt / 0.65);
    const k = 1 - Math.pow(1 - spin.t, 3);
    inst.rotation.y = BOOK_ROT * k;
    if (spin.t >= 1) spin = null;
  }
  renderer.render(scene, camera);
});
let zPrev = -1;
function zoomUI(z) {
  if (!document.body.classList.contains('ready')) z = 0;   // 로딩 중에는 확대 상태로 보지 않음
  if (Math.abs(z - zPrev) < 0.002) return;
  zPrev = z;
  document.body.style.setProperty('--z', z.toFixed(3));
  document.body.classList.toggle('zoomed', z > 0.06);
}

// ---------------- 배치 (원호) ----------------
const ring = $('#ring'), panel = $('#panel'), cardsBox = $('#cards'), hint = $('#hint');
let geo = null;

function isCompact() {
  const w = innerWidth, h = viewH();
  return w < 760 || w / h < 0.8;                                        // 폰, 세로로 긴 창
}
function currentBook() { return manifest.books.find((b) => b.id === state.book); }
function currentVariant() { const b = currentBook(); return b && b.variants.find((v) => v.id === state.variant); }

function layout() {
  const W = ring.clientWidth;
  if (!W) return;
  const mobile = isCompact();
  document.documentElement.classList.toggle('compact', mobile);
  const ph = panel.offsetHeight;
  // 레터링(시안 이름 + 레터링): 상단 탭과 책 사이 한가운데. head = 레터링 + 위아래 여백
  sizeTitle();
  const v0 = currentVariant();
  $('#letterName').textContent = v0 ? v0.name : '';
  const letterBox = $('.letter', ring);
  const Lb = letterBox.offsetHeight;
  let H, selH, top, gap;
  if (mobile) {
    // 책을 크게: 폭의 약 56% (세로로 긴 데스크톱 창은 화면 높이도 고려)
    selH = Math.min(W * 0.56, 360, viewH() * 0.36) * 195 / 135;
    const head = Lb + 2 * 34;
    // 세로로 긴 창: 남는 높이를 위아래로 나눔
    const contentH = selH + 62 + 34 + ph + 36;
    top = head + Math.max(0, (viewH() - ring.offsetTop - head - contentH) / 2);
    gap = 0; H = 0;
  } else {
    H = ring.clientHeight;
    gap = 88;
    const m = Math.max(26, Math.min(52, H * 0.05));
    const head = Lb + 2 * m;
    selH = Math.max(220, Math.min(H * 0.5, 400, H - head - ph - gap - 24));
    top = head + Math.max(0, (H - head - (selH + gap + ph)) / 2 - 6);
  }
  letterBox.style.top = `${Math.round((top - Lb) / 2)}px`;
  const selW = selH * 135 / 195;
  const cx = W / 2;

  // 3D 뷰포트: 책 자리보다 넉넉하게 (돌렸을 때 잘리지 않도록)
  const vpH = selH * 1.08, vpW = mobile ? selH * 135 / 195 * 1.08 : Math.min(W, selH * 0.95);
  Object.assign(viewport.style, { left: `${cx - vpW / 2}px`, top: `${top + selH / 2 - vpH / 2}px`, width: `${vpW}px`, height: `${vpH}px` });
  slot = { x: cx, y: top + selH / 2, h: selH };

  // 시안 카드: 선택된 시안을 뺀 나머지를 왼쪽/오른쪽에 나눔
  const b = currentBook();
  const vars = b ? b.variants : [];
  // 회전목마 순서: 선택된 시안 기준 오른쪽 = 다음, 왼쪽 = 이전 (끝은 반대편으로 이어짐)
  const n = vars.length, si = Math.max(0, vars.findIndex((v) => v.id === state.variant));
  const nl = Math.floor((n - 1) / 2), nr = n - 1 - nl;
  const left = Array.from({ length: nl }, (_, k) => vars[(si - k - 1 + n) % n]);   // 안쪽 → 바깥
  const right = Array.from({ length: nr }, (_, k) => vars[(si + k + 1) % n]);
  const cards = new Map($$('.card', cardsBox).map((c) => [c.dataset.id, c]));
  let bottom = top + selH;

  if (!mobile) {
    // 같은 반지름 위에 같은 각도 간격으로 → 간격·기울기가 일정하게 늘어남
    // 카드 사이 간격(pitch)을 원호 길이로 고정하고, 가운데 책과 첫 카드 사이도 같은 리듬으로.
    // 한쪽 3장이 화면에 다 들어가도록 필요하면 카드를 줄임.
    const R = W * 0.95;
    const bookHalf = selW * 0.62;                    // 돌려 놓은 3D 책의 화면상 반폭
    let cardH = selH * 0.5, cardW, pitch, gapV, a0, step;
    for (let k = 0; k < 12; k++) {
      cardW = cardH * 135 / 195;
      pitch = cardW * 1.4; gapV = pitch - cardW;
      const inner = bookHalf + gapV * 1.5 + cardW / 2;
      a0 = Math.asin(Math.min(0.99, inner / R));
      step = pitch / R;
      const outerEdge = R * Math.sin(a0 + 2 * step) + cardW * 0.62;
      if (outerEdge <= W / 2 - 36) break;
      cardH *= 0.94;
    }
    const place = (v, n, sign) => {
      const a = sign * (a0 + (n - 1) * step);
      const x = cx + R * Math.sin(a);
      const y = top + R * (1 - Math.cos(a)) + selH * 0.72;
      setCard(cards, v, x, y, cardW, cardH, a);
      bottom = Math.max(bottom, y + cardH / 2);
    };
    left.forEach((v, i) => place(v, i + 1, -1));
    right.forEach((v, i) => place(v, i + 1, 1));
  } else {
    // compact: 이전/다음 시안만 화면 가장자리에 살짝 (평면, 투명도 없음). 나머지는 화면 밖에서 대기
    const cardW = selW * 0.64, cardH = cardW * 195 / 135;
    const peek = Math.min(cardW * 0.4, Math.max(18, (W - selW) / 2 - 14));
    const y = top + selH * 0.46;
    const px = (k) => (k < 0 ? peek - cardW / 2 + (k + 1) * cardW * 1.1 : W - peek + cardW / 2 + (k - 1) * cardW * 1.1);
    left.forEach((v, i) => setCard(cards, v, px(-(i + 1)), y, cardW, cardH, 0));
    right.forEach((v, i) => setCard(cards, v, px(i + 1), y, cardW, cardH, 0));
    bottom = top + selH;
  }
  // 선택 시안 이름 + 위치 점 (compact 전용)
  let info = $('#selInfo', cardsBox);
  if (!info) { info = el('div', { id: 'selInfo' }, el('p', { class: 'nm' }), el('div', { class: 'dots' })); cardsBox.append(info); }
  if (mobile && n > 0) {
    const cur = vars[si];
    info.querySelector('.nm').innerHTML = `${cur ? cur.name : ''} <span>· ${si + 1} / ${n}</span>`;
    const dots = info.querySelector('.dots');
    if (dots.children.length !== n) { dots.innerHTML = ''; for (let i = 0; i < n; i++) dots.append(el('i')); }
    [...dots.children].forEach((d, i) => d.classList.toggle('on', i === si));
    info.style.top = `${top + selH + 22}px`;
    bottom = top + selH + 22 + 40;
  }
  // 선택된 시안 카드는 가운데로 숨김 (전환 애니메이션용)
  const sel = currentVariant();
  if (sel) setCard(cards, sel, cx, top + selH / 2, selW, selH, 0, true);
  for (const [id, c] of cards) if (!vars.some((v) => v.id === id)) c.remove();

  hint.style.top = `${mobile ? bottom + 2 : top + selH + 40}px`;
  const panelTop = mobile ? bottom + 34 : top + selH + gap;
  panel.style.top = `${panelTop}px`;
  if (mobile) ring.style.height = `${panelTop + ph + 36}px`; else ring.style.height = '';
  geo = { mobile, selH };
  const note = $('.note', ring);
  if (note) note.style.top = `${top + selH / 2 - 10}px`;
  resize();
}

function setCard(cards, v, x, y, w, h, a, selected = false) {
  let c = cards.get(v.id);
  if (!c) {
    c = el('div', { class: 'card', 'data-id': v.id, onclick: () => { if (!dragMoved) selectVariant(v.id); } },
      el('canvas'), el('div', { class: 'cap' }, v.name));
    c.style.transition = 'none';
    cardsBox.append(c);
    cards.set(v.id, c);
    requestAnimationFrame(() => { c.style.transition = ''; });
  }
  c.classList.toggle('sel', selected);
  // 반대편 끝으로 넘어가는 카드는 가로질러 날아가지 않고 제자리에서 나타남
  if (c._x != null && Math.abs(x - c._x) > ring.clientWidth * 0.45) {
    c.style.transition = 'none'; c.style.opacity = '0';
    requestAnimationFrame(() => requestAnimationFrame(() => { c.style.transition = ''; c.style.opacity = ''; }));
  }
  c._x = x;
  c.style.width = `${w}px`; c.style.height = `${h}px`;
  c.style.transform = `translate(${x - w / 2}px, ${y - h / 2}px) rotate(${a}rad)`;
  c._w = w;
}

// 카드 표지 칠하기 (표지색 + 박색)
let cardsQueued = false;
let cardsKey = '';
const cardsSig = () => JSON.stringify([state.cover, foilSpec()]) + $$('.card', cardsBox).map((c) => c.dataset.id + (c._painted ? '+' : '')).join();
function paintCards() {
  if (cardsSig() === cardsKey) return;
  if (cardsQueued) return;
  cardsQueued = true;
  requestAnimationFrame(() => {
    cardsQueued = false;
    const fs = foilSpec();
    for (const c of $$('.card', cardsBox)) {
      const f = fronts.get(state.book + "/" + c.dataset.id);
      if (!f) continue;
      const W = Math.round(Math.min(360, (c._w || 120) * Math.min(2, devicePixelRatio || 1) * 1.1));
      const src = paintCard(f, W, { cover: state.cover, foil: fs.color, foilOn: fs.on, metal: fs.metal > 0.5 });
      const cv = $('canvas', c);
      cv.width = src.width; cv.height = src.height;
      cv.getContext('2d').drawImage(src, 0, 0);
      c._painted = true;
    }
    cardsKey = cardsSig();
  });
}

// ---------------- 레터링 (상단 1도) ----------------
function titleOrig() { const v = currentVariant(); const t = v && v.faces.front && v.faces.front.title; return t ? t.ink_mm[1] : null; }
function titleScale() { const o = titleOrig(); return o && state.titleH ? state.titleH / o : 1; }
let titleSrc = null;                 // 레터링 원본 (고해상도)
function renderTitle() {
  const f = fronts.get(state.book + "/" + state.variant);
  const box = $('.letter', ring);
  box.classList.toggle('none', !(f && f.title));
  if (!(f && f.title)) return;
  titleSrc = paintTitle(f);
  $('#titleCanvas').width = 0;
  layout();
}
function sizeTitle() {
  const vw = innerWidth, vh = viewH();
  const compact = isCompact();
  const base = compact ? 64 : Math.max(40, Math.min(64, vh * 0.065));
  const cv = $('#titleCanvas'), src = titleSrc;
  let h = base;                      // 레터링 확인용: 크기 조절과 무관하게 고정
  if (src) h = Math.min(h, (compact ? vw * 0.7 : vw - 40) * src.height / src.width);   // compact: 폭의 70%
  $('#letterArt').style.setProperty('--lh', `${h}px`);
  if (!src) return;
  // 화면 크기에 맞춰 고품질로 줄여 그림 (가는 획이 깨지지 않게)
  const ch = Math.min(src.height, Math.round(h * Math.min(3, devicePixelRatio || 1)));
  const cw = Math.round(ch * src.width / src.height);
  if (cv.width === cw && cv.height === ch) return;
  cv.width = cw; cv.height = ch;
  const g = cv.getContext('2d');
  g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
  g.drawImage(src, 0, 0, cw, ch);
}

// ---------------- 적용 ----------------
function foilSpec() {
  const g = state.gloss / 100;
  if (state.foil === 'custom') return { color: state.foilCustom, metal: 1, rough: 0.06 + (1 - g) * 0.5, on: true, name: '색박' };
  const f = FOILS.find((x) => x.id === state.foil) || FOILS[0];
  if (!f.color) return { color: '#000000', metal: 0, rough: 0.5, on: false, name: f.name };
  const rough = f.metal > 0.5 ? 0.06 + (1 - g) * 0.5 : 0.1 + (1 - g) * 0.45;
  return { color: f.color, metal: f.metal, rough, on: true, name: f.name };
}

function apply() {
  book.setCover('canvas', state.cover);
  const fs = foilSpec();
  book.setFoil(fs);
  book.setDeboss(state.deboss);
  book.setTitleScale(titleScale());
  paintCards();
  sizeTitle();
  syncUI(fs);
  writeHash();
  invalidate();
}

// ---------------- UI ----------------
function buildStaticUI() {
  const fsw = $('#foilSwatches');
  for (const f of FOILS) {
    fsw.append(el('button', { class: 'foil' + (f.metal > 0.5 ? ' metal' : '') + (f.color ? '' : ' blind'), 'data-id': f.id,
      title: f.name, 'aria-label': f.name, style: f.color ? `--c:${f.color}` : '', onclick: () => { state.foil = f.id; apply(); } }));
  }
  const cust = el('label', { class: 'foil custom', 'data-id': 'custom', title: '직접 지정' },
    el('input', { type: 'color', id: 'foilPicker', 'aria-label': '박 컬러 직접 지정' }));
  cust.addEventListener('click', () => { state.foil = 'custom'; apply(); });
  fsw.append(cust);
  $('#foilPicker').addEventListener('input', (e) => { state.foilCustom = e.target.value; state.foil = 'custom'; apply(); });
  const csw = $('#coverSwatches');
  for (const c of COVERS) {
    csw.append(el('button', { class: 'foil', 'data-c': c.color, title: c.name, 'aria-label': `표지 ${c.name}`, style: `--c:${c.color}`,
      onclick: () => { state.uploadCover = state.cover = c.color; apply(); } }));
  }
  const ccust = el('label', { class: 'foil custom', 'data-c': 'custom', title: '직접 지정' },
    el('input', { type: 'color', id: 'coverPicker', 'aria-label': '표지 색 직접 지정' }));
  csw.append(ccust);
  $('#coverPicker').addEventListener('input', (e) => { state.uploadCover = state.cover = e.target.value; apply(); });
  setupUpload();
  const setTitleH = (v) => {
    const o = titleOrig(); if (!o) return;
    const mm = Math.max(+$('#titleH').min, Math.min(+$('#titleH').max, Math.round(v * 10) / 10));
    if (Number.isFinite(mm)) { state.titleH = mm; apply(); }
  };
  $('#titleH').addEventListener('input', (e) => setTitleH(+e.target.value));
  $('#titleHNum').addEventListener('change', (e) => setTitleH(parseFloat(e.target.value)));
  $$('#views button').forEach((b) => b.addEventListener('click', () => goView(b.dataset.view)));
  $('#shotBtn').addEventListener('click', screenshot);
  $('#linkBtn').addEventListener('click', copyLink);
  $('#modalClose').addEventListener('click', () => { $('#modal').hidden = true; });
  $('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal') $('#modal').hidden = true; });
}

function buildBookTabs() {
  const tabs = $('#bookTabs');
  tabs.innerHTML = '';
  for (const b of manifest.books) tabs.append(el('button', { 'data-id': b.id, onclick: () => selectBook(b.id) }, b.name));
  $$('#bookTabs button').forEach((x) => x.classList.toggle('on', x.dataset.id === state.book));
}

// ---------------- 템플릿 올리기 ----------------
// 파일은 브라우저 안에서만 읽음 (서버로 보내지 않음). 올린 파일마다 '내 템플릿'의 시안 하나
function setupUpload() {
  const inp = $('#uploadInput');
  $('#uploadBtn').addEventListener('click', () => inp.click());
  inp.addEventListener('change', () => { const fs = [...inp.files]; inp.value = ''; addTemplates(fs); });
  const dz = $('#dropZone');
  let depth = 0;
  const hasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
  addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; e.preventDefault(); depth++; dz.hidden = false; });
  addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  addEventListener('dragleave', (e) => { if (!hasFiles(e)) return; if (--depth <= 0) { depth = 0; dz.hidden = true; } });
  addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault(); depth = 0; dz.hidden = true;
    addTemplates([...e.dataTransfer.files]);
  });
}
let uploading = false;
async function addTemplates(files) {
  files = files.filter((f) => /\.(ai|pdf)$/i.test(f.name));
  if (!files.length) { toast('.ai 또는 .pdf 파일을 올려 주세요'); return; }
  if (uploading) return;
  uploading = true;
  const btn = $('#uploadBtn');
  btn.classList.add('busy');
  let last = null;
  try {
    for (const f of files) {
      toast(`템플릿 읽는 중… ${f.name}`);
      $('#loading').classList.add('show');
      try {
        const v = await templateFromFile(f);
        let ub = manifest.books.find((b) => b.id === UPLOAD_ID);
        if (!ub) { ub = { id: UPLOAD_ID, name: '내 템플릿', variants: [], upload: true }; manifest.books.push(ub); buildBookTabs(); }
        let name = v.name, k = 2;
        while (ub.variants.some((x) => x.name === name)) name = `${v.name} (${k++})`;
        v.name = name;
        ub.variants.push(v);
        fronts.set(UPLOAD_ID + '/' + v.id, await loadFront(v));
        last = v;
      } catch (e) {
        console.error(e);
        openSheet('템플릿을 읽지 못했어요', [el('p', {}, `${f.name}: ${e && e.message ? e.message : e}`)]);
      }
    }
    if (last) {
      if (state.book !== UPLOAD_ID) await selectBook(UPLOAD_ID);
      layout();
      await selectVariant(last.id);
      toast(`'${last.name}' 시안을 불러왔어요`);
    }
  } finally {
    $('#loading').classList.remove('show');
    btn.classList.remove('busy');
    uploading = false;
  }
}

async function selectBook(id) {
  state.book = id;
  const b = currentBook();
  state.cover = b && b.upload ? state.uploadCover : (b && BOOK_COVER[b.name]) || '#161616';
  $('#coverRow').hidden = !(b && b.upload);
  cardsBox.innerHTML = '';
  $$('.note', ring).forEach((n) => n.remove());
  if (b && !b.variants.length) ring.append(el('p', { class: 'note' }, '시안 준비 중'));
  await Promise.all((b ? b.variants : []).map(async (v) => { const k = b.id + "/" + v.id; if (!fronts.has(k)) fronts.set(k, await loadFront(v)); }));
  await selectVariant(b && b.variants[0] ? b.variants[0].id : null);
}

let selToken = 0;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function selectVariant(id, keepTitle = false) {
  const my = ++selToken;
  const b0 = currentBook(), vs = b0 ? b0.variants : [];
  const prev = state.variant;
  const fly = !!prev && prev !== id && vs.some((v) => v.id === prev) && vs.some((v) => v.id === id);
  const oldCard = fly && $(`.card[data-id="${CSS.escape(prev)}"]`, cardsBox);
  const newCard = fly && $(`.card[data-id="${CSS.escape(id)}"]`, cardsBox);
  if (fly) {
    // 3D 책을 같은 자리의 평면 카드로 바꿔 두고 (정면 모습), 새 카드가 날아와 커짐
    stage3d.style.transition = 'opacity .12s'; stage3d.style.opacity = '0';
    if (oldCard) { oldCard.style.transition = 'none'; oldCard.classList.remove('sel'); void oldCard.offsetWidth; oldCard.style.transition = ''; }
    if (newCard) newCard.classList.add('fly');
  }
  state.variant = id;
  const v = currentVariant();
  if (!keepTitle) state.titleH = titleOrig();
  layout();
  if (fly) paintCards();
  else $('#loading').classList.add('show');
  viewport.style.visibility = v ? '' : 'hidden';
  hint.style.visibility = v ? '' : 'hidden';
  await Promise.all([book.setVariant(v), fly ? wait(540) : null]);
  if (my !== selToken) return;
  $('#loading').classList.remove('show');
  renderTitle();
  apply();
  if (fly) {
    // 가운데에 도착한 카드 → 같은 크기의 3D 책으로 이어받아 돌아섬
    goView('home', true);
    if (inst) inst.rotation.y = 0;
    spin = { t: 0 };
    stage3d.style.transition = 'opacity .22s'; stage3d.style.opacity = '1';
    if (newCard) setTimeout(() => newCard.classList.remove('fly'), 60);
  }
}

function setRange(inp) {
  const p = (inp.value - inp.min) / (inp.max - inp.min) * 100;
  inp.style.setProperty('--p', `${p}%`);
}
function syncUI(fs) {
  $$('#bookTabs button').forEach((b) => b.classList.toggle('on', b.dataset.id === state.book));
  $$('#foilSwatches .foil').forEach((b) => b.classList.toggle('on', b.dataset.id === state.foil));
  $('#foilPicker').value = state.foilCustom;
  $('#foilName').textContent = state.foil === 'custom' ? state.foilCustom.toUpperCase() : fs.name;
  const cv = COVERS.find((c) => c.color === state.cover);
  $$('#coverSwatches .foil').forEach((b) => b.classList.toggle('on', cv ? b.dataset.c === cv.color : b.dataset.c === 'custom'));
  $('#coverPicker').value = state.cover;
  $('#coverName').textContent = cv ? cv.name : state.cover.toUpperCase();
  const o = titleOrig();
  ['#titleH', '#titleHNum'].forEach((q) => { $(q).disabled = !o; });
  if (o) {
    $('#titleH').min = (o * 0.5).toFixed(1);
    $('#titleH').max = (o * 1.8).toFixed(1);
    $('#titleH').value = state.titleH;
    if (document.activeElement !== $('#titleHNum')) $('#titleHNum').value = state.titleH.toFixed(1);
  } else $('#titleHNum').value = '';
  setRange($('#titleH'));
}

// ---------------- 링크 / 캡처 ----------------
// 해시는 영문·숫자·하이픈만 사용 (공유 링크 호환)
function writeHash() {
  const cb = currentBook();
  if (cb && cb.upload) return '';
  const bi = manifest.books.findIndex((b) => b.id === state.book);
  const b = manifest.books[bi];
  const vi = b ? b.variants.findIndex((v) => v.id === state.variant) : -1;
  const tok = ['n', Math.max(0, bi), Math.max(0, vi), state.foil, state.foilCustom.slice(1),
    state.gloss, Math.round(state.deboss * 100), Math.round((state.titleH || 0) * 10)].join('-').toLowerCase();
  try { history.replaceState(null, '', location.search + '#' + tok); } catch { /* 일부 뷰어에서는 막혀 있음 */ }
  return tok;
}
function readHash() {
  const p = location.hash.slice(1).split('-');
  if (p[0] !== 'n' || p.length < 8) return null;
  const b = manifest.books[+p[1]];
  if (!b) return null;
  const v = b.variants[+p[2]];
  return {
    book: b.id, variant: v ? v.id : null,
    look: {
      foil: FOILS.some((f) => f.id === p[3]) || p[3] === 'custom' ? p[3] : 'gold',
      foilCustom: /^[0-9a-f]{6}$/i.test(p[4] || '') ? '#' + p[4].toLowerCase() : state.foilCustom,
    },
    titleH: +p[7] > 0 ? +p[7] / 10 : null,
  };
}
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), 1800);
}
function openSheet(title, body) {
  $('#modalTitle').textContent = title;
  const c = $('#modalBody'); c.innerHTML = ''; c.append(...body);
  $('#modal').hidden = false;
}
async function copyLink() {
  const b = currentBook();
  if (b && b.upload) { toast('올린 템플릿은 이 기기에서만 볼 수 있어 링크로 공유되지 않아요'); return; }
  const tok = writeHash();
  const url = location.href.split('#')[0] + '#' + tok;
  try {
    await navigator.clipboard.writeText(url);
    toast('현재 조합 링크를 복사했어요');
  } catch {
    const inp = el('input', { class: 'linkbox', readonly: '', value: url });
    openSheet('현재 조합 링크', [inp, el('p', {}, '링크를 길게 눌러(또는 전체 선택 후) 복사하세요.')]);
    setTimeout(() => { inp.focus(); inp.select(); }, 50);
  }
}
// 레터링 + 가운데 3D 책을 한 장으로
function screenshot() {
  const pr = renderer.getPixelRatio(), W0 = innerWidth, H0 = viewH();
  const vw = Math.round(slot.h * 1.05), vh = Math.round(slot.h * 1.16);
  renderer.setPixelRatio(Math.max(2, pr));
  renderer.setSize(vw, vh, false);
  camera.setViewOffset(W0, H0, W0 / 2 - vw / 2, H0 / 2 - vh / 2, vw, vh);
  renderer.render(scene, camera);
  const src = renderer.domElement;
  const tcv = titleSrc;
  const hasT = !$('.letter', ring).classList.contains('none') && tcv;
  const tH = hasT ? Math.round(src.height * 0.11) : 0;
  const tW = hasT ? Math.round(tH * tcv.width / tcv.height) : 0;
  const pad = Math.round(src.height * 0.08);
  const out = document.createElement('canvas');
  out.width = Math.max(src.width, tW + pad * 2) + pad * 2;
  out.height = src.height + (hasT ? tH + pad : 0) + pad * 2;
  const g = out.getContext('2d');
  g.fillStyle = '#f4f4f2'; g.fillRect(0, 0, out.width, out.height);
  g.imageSmoothingQuality = 'high';
  if (hasT) g.drawImage(tcv, (out.width - tW) / 2, pad, tW, tH);
  g.drawImage(src, (out.width - src.width) / 2, pad + (hasT ? tH + pad : 0));
  renderer.setPixelRatio(pr); resize();

  const b = currentBook(), v = currentVariant();
  const name = `${b ? b.name : 'book'}_${v ? v.name : ''}_${state.foil}.png`;
  const url = out.toDataURL('image/png');
  openSheet('이미지 저장', [
    el('img', { src: url, alt: name, class: 'shot' }),
    el('p', {}, '이미지를 길게 누르거나 우클릭해서 저장할 수 있어요.'),
    el('a', { href: url, download: name, class: 'btn' }, 'PNG 다운로드'),
  ]);
}

// ---------------- 시작 ----------------
(async function init() {
  buildStaticUI();
  try {
    const r = await fetch('data/manifest.json', { cache: 'no-store' });
    manifest = await r.json();
  } catch (e) {
    console.error(e);
  }
  if (DEMO > 1) {
    // 배치 확인용: 첫 시안을 복제 (?demo=7)
    const any = manifest.books.find((b) => b.variants.length);
    for (const b of manifest.books) {
      if (!any) break;
      const v0 = b.variants[0] || any.variants[0];
      b.variants = Array.from({ length: DEMO }, (_, i) => ({ ...v0, id: `${v0.id}_${i}`, name: `시안 ${String.fromCharCode(65 + i)}` }));
    }
  }
  await book.load('assets/book.glb');
  inst = book.instance();
  inst.rotation.y = BOOK_ROT;
  addEventListener('resize', resize);
  addEventListener('keydown', (e) => {
    if (e.target.closest && e.target.closest('input')) return;
    const b = currentBook(); if (!b || b.variants.length < 2) return;
    const i = b.variants.findIndex((v) => v.id === state.variant), n = b.variants.length;
    if (e.key === 'ArrowRight') selectVariant(b.variants[(i + 1) % n].id);
    if (e.key === 'ArrowLeft') selectVariant(b.variants[(i - 1 + n) % n].id);
    if (e.key === 'Escape' && document.body.classList.contains('zoomed')) goView(curView);
  });
  $('#zoomOut').addEventListener('click', () => goView(curView));
  setupSwipe();
  buildBookTabs();
  new ResizeObserver(() => layout()).observe(ring);
  const fromHash = readHash();
  if (fromHash) {
    Object.assign(state, fromHash.look);
    await selectBook(fromHash.book);
    if (fromHash.variant) await selectVariant(fromHash.variant);
    if (fromHash.titleH && titleOrig()) { state.titleH = fromHash.titleH; apply(); }
  } else {
    const first = manifest.books.find((b) => b.variants.length) || manifest.books[0];
    if (first) await selectBook(first.id);
  }
  goView('home', true);
  document.body.classList.add('ready');
  // 나머지 시안(다른 책 포함)을 미리 받아 둠 → 시안·책 전환 때 기다리지 않음
  setTimeout(async () => {
    for (const b of manifest.books) {
      for (const v of b.variants) {
        const q = v.mtime ? '?' + v.mtime : '';
        for (const f of Object.values(v.faces || {})) {
          if (f.mask) book.tex(f.mask + q, false);
          if (f.title) book.tex(f.title.mask + q, false);
        }
        const k = b.id + "/" + v.id; if (!fronts.has(k)) { try { fronts.set(k, await loadFront(v)); } catch { /* 다음에 다시 */ } }
      }
    }
  }, 400);
})();

// ---------------- 시안 원호 스와이프 ----------------
// 카드 영역을 가로로 끌면 회전목마처럼 한 칸씩 넘어감 (왼쪽으로 끌면 다음 시안)
let dragMoved = false;
function setupSwipe() {
  let x0 = null, y0 = 0, acc = 0, pid = null, horiz = false;
  const step = (d) => {
    const b = currentBook(); if (!b || b.variants.length < 2) return;
    const n = b.variants.length, i = b.variants.findIndex((v) => v.id === state.variant);
    selectVariant(b.variants[(i + d + n) % n].id);
  };
  cardsBox.addEventListener('pointerdown', (e) => {
    if (e.button > 0) return;
    x0 = e.clientX; y0 = e.clientY; acc = 0; pid = e.pointerId; horiz = false; dragMoved = false;
  });
  cardsBox.addEventListener('pointermove', (e) => {
    if (x0 == null || e.pointerId !== pid) return;
    const dx = e.clientX - x0, dy = e.clientY - y0;
    if (!horiz) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      if (Math.abs(dy) > Math.abs(dx)) { x0 = null; return; }   // 세로 스크롤은 그대로
      horiz = true; dragMoved = true;
      try { cardsBox.setPointerCapture(pid); } catch { /* */ }
    }
    acc += dx; x0 = e.clientX; y0 = e.clientY;
    const thr = Math.max(50, ring.clientWidth * (geo && geo.mobile ? 0.14 : 0.09));
    while (acc <= -thr) { acc += thr; step(1); }
    while (acc >= thr) { acc -= thr; step(-1); }
  });
  const end = (e) => {
    if (e.pointerId !== pid) return;
    if (horiz && Math.abs(acc) > 24) step(acc < 0 ? 1 : -1);    // 짧게 휙 넘긴 경우
    x0 = null; pid = null;
    setTimeout(() => { dragMoved = false; }, 0);
  };
  cardsBox.addEventListener('pointerup', end);
  cardsBox.addEventListener('pointercancel', end);
}
