// 책 모델 + 표지/내지/가름끈/머리띠 재질
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { makeCanvasFabric, makeVelvetFabric, makePageLines } from './fabric.js';

const HALF = new THREE.Vector3(135, 195, 20); // 모델 단위 (0.5mm)

function blankTex(rgb = [0, 0, 0]) {
  const t = new THREE.DataTexture(new Uint8Array([...rgb, 255]), 1, 1, THREE.RGBAFormat);
  t.needsUpdate = true;
  return t;
}

export class Book {
  constructor(renderer) {
    this.renderer = renderer;
    this.group = new THREE.Group();
    this.maxAniso = renderer.capabilities.getMaxAnisotropy();
    this.fabrics = { canvas: makeCanvasFabric(), velvet: makeVelvetFabric() };
    for (const f of Object.values(this.fabrics)) {
      f.normal.anisotropy = f.albedo.anisotropy = Math.min(8, this.maxAniso);
    }
    const blank = blankTex(), white = blankTex([255, 255, 255]);
    this.blank = blank; this.white = white;
    this.U = {
      uMaskF: { value: blank }, uMaskS: { value: blank }, uMaskB: { value: blank },
      uPhotoF: { value: white }, uPhotoS: { value: white }, uPhotoB: { value: white },
      uHasPhoto: { value: new THREE.Vector3(1, 1, 1) },
      uTitle: { value: blank }, uTitleRect: { value: new THREE.Vector4(0, 0, 1, 1) }, uTitleScale: { value: 1 }, uHasTitle: { value: 0 },
      uFabN: { value: this.fabrics.velvet.normal }, uFabA: { value: this.fabrics.velvet.albedo },
      uFabTile: { value: 60 }, uFabStrength: { value: 0.5 },
      uFoilColor: { value: new THREE.Color('#dcb064') },
      uFoilMetal: { value: 1 }, uFoilRough: { value: 0.22 }, uFoilOn: { value: 1 },
      uDeboss: { value: 3 }, uVelvet: { value: 1 },
      uHalf: { value: HALF },
    };
    this.coverMat = this.makeCoverMaterial();
    this.pageMat = this.makePageMaterial();
    this.texCache = new Map();
    this.loader = new THREE.TextureLoader();
  }

  async load(url) {
    let gltf;
    if (url.endsWith('.json')) {
      // 호스팅용: GLB를 base64로 담은 JSON (추가 네트워크 요청 없이 파싱)
      const { glb } = await (await fetch(url)).json();
      const bin = Uint8Array.from(atob(glb), (c) => c.charCodeAt(0));
      gltf = await new GLTFLoader().parseAsync(bin.buffer, '');
    } else {
      gltf = await new GLTFLoader().loadAsync(url);
    }
    const meshes = [];
    gltf.scene.traverse((o) => { if (o.isMesh) meshes.push(o); });
    let pagesBox = new THREE.Box3();
    for (const m of meshes) {
      const name = (m.material && m.material.name) || '';
      m.geometry.computeBoundingBox();
      if (name === 'Pages') { m.material = this.pageMat; pagesBox.union(m.geometry.boundingBox); }
      else m.material = this.coverMat;
      m.castShadow = true; m.receiveShadow = true;
    }
    // 책 한 권 = 모델 + 머리띠. 같은 재질을 공유하는 복제본으로 여러 권 배치
    this.model = new THREE.Group();
    this.model.add(gltf.scene);
    this.pagesBox = pagesBox;
    this.addHeadbands(pagesBox, this.model);
  }

  instance() {
    const g = this.model.clone(true);
    this.group.add(g);
    return g;
  }

  // ---------- 표지 셰이더 ----------
  makeCoverMaterial() {
    const mat = new THREE.MeshPhysicalMaterial({
      color: '#5e1630', roughness: 0.95, metalness: 0, sheen: 1, sheenRoughness: 0.4,
      sheenColor: new THREE.Color('#c0607a'), envMapIntensity: 1,
    });
    const U = this.U;
    mat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, U);
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vPos;\nvarying vec3 vONormal;\nvarying vec3 vNX;\nvarying vec3 vNY;\nvarying vec3 vNZ;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvPos = position;\nvONormal = normal;\nvNX = normalMatrix * vec3(1.0, 0.0, 0.0);\nvNY = normalMatrix * vec3(0.0, 1.0, 0.0);\nvNZ = normalMatrix * vec3(0.0, 0.0, 1.0);');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', `#include <common>
varying vec3 vPos;
varying vec3 vONormal;
varying vec3 vNX;
varying vec3 vNY;
varying vec3 vNZ;
uniform sampler2D uMaskF, uMaskS, uMaskB, uPhotoF, uPhotoS, uPhotoB, uFabN, uFabA;
uniform vec3 uHasPhoto, uFoilColor, uHalf;
uniform sampler2D uTitle;
uniform vec4 uTitleRect;
uniform float uTitleScale, uHasTitle;
uniform float uFabTile, uFabStrength, uFoilMetal, uFoilRough, uFoilOn, uDeboss, uVelvet;
vec3 sampleMask(sampler2D s, vec2 uv, out vec2 g) {
  vec2 ts = 1.0 / vec2(textureSize(s, 0));
  vec3 c = texture2D(s, uv).rgb;
  float hx1 = texture2D(s, uv + vec2(ts.x, 0.0)).g, hx0 = texture2D(s, uv - vec2(ts.x, 0.0)).g;
  float hy1 = texture2D(s, uv + vec2(0.0, ts.y)).g, hy0 = texture2D(s, uv - vec2(0.0, ts.y)).g;
  g = vec2(hx1 - hx0, hy1 - hy0) * 0.5;
  return c;
}`)
        .replace('#include <color_fragment>', `#include <color_fragment>
  vec3 on = normalize(vONormal);
  vec3 an = abs(on);
  vec3 pT, pB;
  if (an.z >= an.x && an.z >= an.y) { pT = vec3(sign(on.z), 0.0, 0.0); pB = vec3(0.0, 1.0, 0.0); }
  else if (an.x >= an.y) { pT = vec3(0.0, 0.0, -sign(on.x)); pB = vec3(0.0, 1.0, 0.0); }
  else { pT = vec3(1.0, 0.0, 0.0); pB = vec3(0.0, 0.0, -sign(on.y)); }
  vec2 puv = vec2(dot(vPos, pT), dot(vPos, pB));
  vec3 cT = normalize(pT - on * dot(on, pT));
  vec3 cB = normalize(cross(on, cT));
  vec2 fuv = puv / uFabTile;
  vec3 fabN = texture2D(uFabN, fuv).xyz * 2.0 - 1.0;
  float fabA = texture2D(uFabA, fuv).r * 1.5;

  // 앞표지 / 책등 / 뒤표지 영역
  vec2 uvF = vec2((vPos.x + uHalf.x) / (2.0 * uHalf.x), (vPos.y + uHalf.y) / (2.0 * uHalf.y));
  vec2 uvB = vec2((uHalf.x - vPos.x) / (2.0 * uHalf.x), uvF.y);
  vec2 uvS = vec2((vPos.z + uHalf.z) / (2.0 * uHalf.z), uvF.y);
  float wF = step(0.35, on.z) * step(uHalf.z * 0.7, vPos.z);
  float wB = step(0.35, -on.z) * step(uHalf.z * 0.7, -vPos.z);
  float wS = step(0.5, -on.x) * step(vPos.x, -uHalf.x + 8.0) * (1.0 - wF) * (1.0 - wB);
  vec2 gF, gS, gB;
  vec3 mF = sampleMask(uMaskF, clamp(uvF, 0.0, 1.0), gF);
  // 제목 레터링 (크기 조절 레이어)
  vec2 tuv = (uvF - uTitleRect.xy) / uTitleRect.zw;
  float tin = uHasTitle * step(0.0, tuv.x) * step(tuv.x, 1.0) * step(0.0, tuv.y) * step(tuv.y, 1.0);
  vec2 gT;
  vec3 mT = sampleMask(uTitle, clamp(tuv, 0.0, 1.0), gT) * tin;
  mF.rg = max(mF.rg, mT.rg);
  gF += gT * tin / uTitleScale;
  vec3 mS = sampleMask(uMaskS, clamp(uvS, 0.0, 1.0), gS);
  vec3 mB = sampleMask(uMaskB, clamp(uvB, 0.0, 1.0), gB);
  vec3 pF = texture2D(uPhotoF, uvF).rgb, pS = texture2D(uPhotoS, uvS).rgb, pBk = texture2D(uPhotoB, uvB).rgb;
  vec3 msk = mF * wF + mS * wS + mB * wB;
  vec2 grad = gF * wF + gS * wS + gB * wB;
  vec3 photo = pF * wF + pS * wS + pBk * wB;
  float hasP = uHasPhoto.x * wF + uHasPhoto.y * wS + uHasPhoto.z * wB;

  float fK = msk.r * uFoilOn;
  float hgt = msk.g;
  float photoK = msk.b * hasP;

  float fabK = uFabStrength * (1.0 - photoK) * mix(1.0, 0.3, fK);
  vec3 tn = normalize(vec3(fabN.xy * fabK + uDeboss * grad, 1.0));
  vec3 objN = normalize(cT * tn.x + cB * tn.y + on * tn.z);

  vec3 base = diffuseColor.rgb * mix(1.0, fabA, 1.0 - photoK);
  base *= 1.0 - hgt * mix(0.10, 0.32, uVelvet) * (1.0 - fK) * (1.0 - photoK);
  vec3 col = mix(base, uFoilColor, fK);
  col = mix(col, photo * 0.92, photoK);
  diffuseColor.rgb = col;`)
        .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
  roughnessFactor = mix(roughnessFactor, roughnessFactor * 0.62, hgt * uVelvet * (1.0 - fK));
  roughnessFactor = mix(roughnessFactor, uFoilRough, fK);
  roughnessFactor = mix(roughnessFactor, 0.48, photoK);`)
        .replace('#include <metalnessmap_fragment>', `#include <metalnessmap_fragment>
  metalnessFactor = mix(metalnessFactor, uFoilMetal, fK) * (1.0 - photoK);`)
        .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
  normal = normalize(mat3(normalize(vNX), normalize(vNY), normalize(vNZ)) * objN);`)
        .replace('#include <lights_physical_fragment>', `#include <lights_physical_fragment>
  #ifdef USE_SHEEN
  material.sheenColor *= (1.0 - fK) * (1.0 - photoK) * (1.0 - 0.65 * hgt * uVelvet);
  #endif`);
    };
    mat.customProgramCacheKey = () => 'cover-v3';
    return mat;
  }

  makePageMaterial() {
    const mat = new THREE.MeshStandardMaterial({ color: '#efe8d8', roughness: 0.92 });
    const lines = makePageLines();
    mat.onBeforeCompile = (sh) => {
      sh.uniforms.uLines = { value: lines };
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vPos;\nvarying vec3 vONormal;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvPos = position;\nvONormal = normal;');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vPos;\nvarying vec3 vONormal;\nuniform sampler2D uLines;')
        .replace('#include <color_fragment>', `#include <color_fragment>
  vec3 on = normalize(vONormal);
  float side = clamp(step(0.5, abs(on.y)) + step(0.5, on.x), 0.0, 1.0);
  float t = texture2D(uLines, vec2(0.5, (vPos.z + 16.0) / 32.0)).r;
  diffuseColor.rgb *= mix(1.0, 0.9 + 0.1 * t, side);
  diffuseColor.rgb *= mix(0.78, 1.0, smoothstep(15.6, 12.5, abs(vPos.z)));`);
    };
    mat.customProgramCacheKey = () => 'pages-v1';
    return mat;
  }

  addHeadbands(pb, target) {
    const c = document.createElement('canvas'); c.width = 64; c.height = 8;
    const g = c.getContext('2d');
    for (let i = 0; i < 16; i++) { g.fillStyle = i % 2 ? '#f1ead8' : '#8a2a2a'; g.fillRect(i * 4, 0, 4, 8); }
    this.headTex = new THREE.CanvasTexture(c);
    this.headTex.colorSpace = THREE.SRGBColorSpace;
    this.headTex.wrapS = THREE.RepeatWrapping; this.headTex.repeat.set(4, 1);
    const len = (pb.max.z - pb.min.z) - 1;
    const geo = new THREE.CylinderGeometry(1.5, 1.5, len, 16, 1);
    geo.rotateX(Math.PI / 2);
    this.headMat = new THREE.MeshStandardMaterial({ map: this.headTex, roughness: 0.55 });
    for (const y of [pb.max.y + 0.4, pb.min.y - 0.4]) {
      const m = new THREE.Mesh(geo, this.headMat);
      m.position.set(pb.min.x + 1.6, y, (pb.max.z + pb.min.z) / 2);
      m.castShadow = true;
      target.add(m);
    }
  }

  // ---------- 시안 텍스처 ----------
  tex(url, srgb) {
    if (!url) return Promise.resolve(null);
    if (this.texCache.has(url)) return this.texCache.get(url);
    const p = this.loader.loadAsync(encodeURI(url)).then((t) => {
      t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      t.anisotropy = Math.min(8, this.maxAniso);
      t.minFilter = THREE.LinearMipmapLinearFilter;
      t.generateMipmaps = true;
      return t;
    });
    this.texCache.set(url, p);
    return p;
  }

  async setVariant(v) {
    const U = this.U;
    const faces = (v && v.faces) || {};
    const keys = [['front', 'F', 'x'], ['spine', 'S', 'y'], ['back', 'B', 'z']];
    const loaded = await Promise.all(keys.map(async ([k]) => {
      const f = faces[k];
      if (!f) return [null, null];
      const q = '?' + (v.mtime || '');
      return Promise.all([this.tex(f.mask && f.mask + q, false), f.photo ? this.tex(f.photo + q, true) : null]);
    }));
    keys.forEach(([, s, c], i) => {
      const [m, p] = loaded[i];
      U['uMask' + s].value = m || this.blank;
      U['uPhoto' + s].value = p || this.white; // 사진이 없으면 흰 사각형
    });
    const t = faces.front && faces.front.title;
    this.title = t || null;
    U.uHasTitle.value = t ? 1 : 0;
    U.uTitle.value = t ? await this.tex(t.mask + '?' + (v.mtime || ''), false) : this.blank;
    this.setTitleScale(this.titleScale || 1);
  }

  // ---------- 재질/색 ----------
  setCover(materialType, hex) {
    const m = this.coverMat, U = this.U;
    const c = new THREE.Color(hex);
    const f = this.fabrics[materialType];
    U.uFabN.value = f.normal; U.uFabA.value = f.albedo;
    U.uFabTile.value = f.tile; U.uFabStrength.value = f.strength;
    if (materialType === 'velvet') {
      U.uVelvet.value = 1;
      m.color.copy(c).multiplyScalar(0.62);
      m.roughness = 0.96;
      m.sheen = 1; m.sheenRoughness = 0.38;
      const hsl = {}; c.getHSL(hsl);
      m.sheenColor.setHSL(hsl.h, Math.min(1, hsl.s * 0.85), Math.min(0.88, hsl.l * 1.4 + 0.24));
    } else {
      U.uVelvet.value = 0;
      m.color.copy(c);
      m.roughness = 0.82;
      m.sheen = 0.35; m.sheenRoughness = 0.6;
      m.sheenColor.copy(c).lerp(new THREE.Color(1, 1, 1), 0.5).multiplyScalar(0.35);
    }
    // 머리띠 색도 표지에 맞춤
    if (this.headTex) {
      const g = this.headTex.image.getContext('2d');
      for (let i = 0; i < 16; i++) { g.fillStyle = i % 2 ? '#f1ead8' : hex; g.fillRect(i * 4, 0, 4, 8); }
      this.headTex.needsUpdate = true;
    }
  }

  setFoil({ color, metal, rough, on }) {
    const U = this.U;
    U.uFoilColor.value.set(color);
    U.uFoilMetal.value = metal;
    U.uFoilRough.value = rough;
    U.uFoilOn.value = on ? 1 : 0;
  }

  // 제목 크기: s = 원래 높이 대비 배율. 원래 영역의 중심을 기준으로 확대/축소
  setTitleScale(s) {
    this.titleScale = s;
    const t = this.title, U = this.U;
    U.uTitleScale.value = s;
    if (!t) return;
    const [x, yTop, w, h] = t.rect;
    const cx = x + w / 2, cy = 1 - yTop - h / 2;
    U.uTitleRect.value.set(cx - (w * s) / 2, cy - (h * s) / 2, w * s, h * s);
  }

  setDeboss(mm) { this.U.uDeboss.value = mm * 10; } // 10px/mm 마스크 기준


}
