"""
templates/<책 이름>/<시안 이름>.ai  ->  site/data/...  + site/data/manifest.json

AI 파일 규칙 (PDF 호환 저장 필수)
  - 대지 1 : 앞표지   (135 x 195 mm)
  - 대지 2 : 책등     (20 x 195 mm)
  - 대지 3 : 뒤표지   (135 x 195 mm)
  - 텍스트/벡터(배경 없음) = 형압 + 박
  - 배치된 이미지          = 표지에 붙이는 사진(인쇄물), 살짝 눌러 앉힌 형태로 표현
레터링 시안 (선택)
  - title design/<책 이름>_title.ai : 대지 하나에 "A", "B-1" 같은 라벨 + 그 아래 레터링
  - 라벨마다 시안 하나가 됨: 표지 템플릿의 제목 자리를 그 레터링으로 바꿔 끼움
  - 표지 템플릿: 루트의 "template - <책 이름>.ai" → 없으면 templates/<책 이름>/ 의 첫 파일
사용법:  python tools/build_templates.py   (또는 build.bat 더블클릭)
"""
import json, re, shutil, sys, warnings
from pathlib import Path

warnings.filterwarnings("ignore")
import numpy as np
import pymupdf
from PIL import Image
from scipy.ndimage import gaussian_filter

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "templates"
TITLES = ROOT / "title design"
OUT = ROOT / "site" / "data"
PX_PER_MM = 10            # 텍스처 해상도
MM = 72 / 25.4            # pt per mm
BOOK_ORDER = ["춘향전", "낯선 여인의 키스"]
TITLE_H = {"춘향전": 15, "낯선 여인의 키스": 12}       # 레터링 시안 기본 높이 (mm)
CREDIT_FIX = {"춘향전"}          # 앞표지 아래 저자/역자 줄: 중복 항목을 빼고 가운데로 다시 배치
CREDIT_GAP_MM = 9.0                # 항목 사이 간격 (낯선 여인의 키스와 같은 리듬)
PHOTO_FROM = {"춘향전": "낯선 여인의 키스"}            # 사진 자리를 다른 책 템플릿과 같은 위치·크기로


def natural_key(s):
    return [int(t) if t.isdigit() else t for t in re.split(r"(\d+)", s)]


def slug(s):
    return re.sub(r"[^0-9A-Za-z가-힣_-]+", "_", s).strip("_") or "x"


def find_title_rect(page):
    """앞표지 제목(레터링) 영역: 아웃라인된 벡터가 있으면 그 묶음, 없으면 가장 큰 글자 줄."""
    rects = [pymupdf.Rect(d["rect"]) for d in page.get_drawings() if d.get("fill") is not None and d["rect"].width < page.rect.width * 0.95]
    spans = [s for b in page.get_text("dict")["blocks"] for l in b.get("lines", []) for s in l["spans"] if s["text"].strip()]
    max_txt = max([s["size"] for s in spans], default=0)
    if rects:
        u = pymupdf.Rect(rects[0])
        for r in rects[1:]:
            u |= r
        if u.height > max_txt * 1.2:
            return u
    if spans:
        big = max(spans, key=lambda s: s["size"])
        u = pymupdf.Rect(big["bbox"])
        for s in spans:  # 같은 줄의 같은 크기 글자 묶기
            r = pymupdf.Rect(s["bbox"])
            if abs(s["size"] - big["size"]) < 0.5 and abs(r.y0 - u.y0) < big["size"] * 0.5:
                u |= r
        return u
    return None


def deboss_height(foil, panel):
    height = np.clip(gaussian_filter(foil, 1.1) * 1.15, 0, 1)
    return np.maximum(height, gaussian_filter(panel, 1.6) * 0.75)


def save_rgb(arr3, path):
    Image.fromarray((np.clip(arr3, 0, 1) * 255 + 0.5).astype(np.uint8), "RGB").save(path, optimize=True)


def page_panel(page, zoom):
    """페이지의 사진 자리(실제로 보이는 부분, 클리핑 반영) 마스크와, 사진을 뺀 박 알파. 페이지에서 이미지는 지워짐."""
    mat = pymupdf.Matrix(zoom, zoom)
    rects = []
    for info in page.get_image_info():
        r = pymupdf.Rect(info["bbox"]) & page.rect
        if not r.is_empty and r.width > 2 and r.height > 2:
            rects.append(r)
    full_alpha = None
    if rects:
        pix = page.get_pixmap(matrix=mat, alpha=True)
        full_alpha = np.frombuffer(pix.samples, np.uint8).reshape(pix.height, pix.width, pix.n)[..., -1].astype(np.float32) / 255.0
    for x in {i[0] for i in page.get_images(full=True)}:
        try:
            page.delete_image(x)
        except Exception:
            pass
    pix = page.get_pixmap(matrix=mat, alpha=True)
    foil = np.frombuffer(pix.samples, np.uint8).reshape(pix.height, pix.width, pix.n)[..., -1].astype(np.float32) / 255.0
    h, w = foil.shape
    panel = np.zeros_like(foil)
    if full_alpha is not None:
        box = np.zeros_like(foil)
        for r in rects:
            x0, y0, x1, y1 = [int(round(v * zoom)) for v in (r.x0, r.y0, r.x1, r.y1)]
            box[max(0, y0):min(h, y1), max(0, x0):min(w, x1)] = 1.0
        panel = np.clip(full_alpha - foil, 0, 1) * box
        from scipy.ndimage import binary_fill_holes
        panel = binary_fill_holes(panel > 0.5).astype(np.float32)
    return panel, foil


def photo_mask(doc_path):
    """템플릿 앞표지의 사진 자리 마스크 (표지 px, 보이는 부분 그대로)"""
    doc = pymupdf.open(doc_path)
    page = doc[classify_pages(doc)["front"]]
    panel, _ = page_panel(page, PX_PER_MM / MM)
    doc.close()
    return panel if panel.any() else None


def mask_bottom_mm(m):
    return (np.where(m.any(axis=1))[0].max() + 1) / PX_PER_MM


def fix_credits(page, foil, zoom):
    """앞표지 아래 작은 글자 줄(저자·역자)에서 같은 글자 항목을 하나만 남기고, 줄 전체를 가로 가운데로."""
    spans = [s for b in page.get_text("dict")["blocks"] for l in b.get("lines", []) for s in l["spans"]
             if s["text"].strip() and s["size"] < 10 and s["bbox"][1] > page.rect.height * 0.8]
    spans.sort(key=lambda s: s["bbox"][0])
    keep, seen = [], set()
    for sp in spans:
        t = sp["text"].strip()
        if t not in seen:
            seen.add(t); keep.append(sp)
    if not spans:
        return foil
    h, w = foil.shape
    m = 0.8 * PX_PER_MM
    box = lambda sp: [int(round(v * zoom)) for v in sp["bbox"]]
    crops = []
    for sp in keep:
        x0, y0, x1, y1 = box(sp)
        X0, Y0, X1, Y1 = max(0, int(x0 - m)), max(0, int(y0 - m)), min(w, int(x1 + m)), min(h, int(y1 + m))
        crops.append((x0 - X0, x1 - x0, Y0, foil[Y0:Y1, X0:X1].copy()))
    for sp in spans:
        x0, y0, x1, y1 = box(sp)
        foil[max(0, int(y0 - m)):min(h, int(y1 + m)), max(0, int(x0 - m)):min(w, int(x1 + m))] = 0
    gap = CREDIT_GAP_MM * PX_PER_MM
    total = sum(c[1] for c in crops) + gap * (len(crops) - 1)
    x = w / 2 - total / 2
    for off, iw, Y0, cr in crops:
        X0 = int(round(x - off))
        a, b = max(0, X0), min(w, X0 + cr.shape[1])
        foil[Y0:Y0 + cr.shape[0], a:b] = np.maximum(foil[Y0:Y0 + cr.shape[0], a:b], cr[:, a - X0:b - X0])
        x += iw + gap
    print(f"    저자·역자 줄 정리: {' / '.join(s['text'].strip() for s in keep)}")
    return foil


def render_face(doc_path, page_no, out_dir, face, extra_panels=None, credit_fix=False):
    """Return dict describing the generated face textures."""
    doc = pymupdf.open(doc_path)
    page = doc[page_no]
    zoom = PX_PER_MM / MM
    mat = pymupdf.Matrix(zoom, zoom)

    # 사진 자리 (사진은 쓰지 않고 흰 사각형 판으로만 표시)
    title_rect = find_title_rect(page) if face == "front" else None
    panel, foil = page_panel(page, zoom)
    h, w = foil.shape
    if credit_fix:
        foil = fix_credits(page, foil.copy(), zoom)
    if extra_panels is not None:   # 다른 템플릿의 사진 자리를 그대로 (같은 위치·크기). 이 템플릿의 사진 자리는 대신함
        assert extra_panels.shape == panel.shape, (extra_panels.shape, panel.shape)
        panel = extra_panels.copy()

    title = None
    if title_rect is not None:
        m = int(2 * PX_PER_MM)
        x0 = max(0, int(title_rect.x0 * zoom) - m); x1 = min(w, int(title_rect.x1 * zoom) + m)
        y0 = max(0, int(title_rect.y0 * zoom) - m); y1 = min(h, int(title_rect.y1 * zoom) + m)
        region = foil[y0:y1, x0:x1].copy()
        ys, xs = np.where(region > 0.05)
        if len(ys):
            iy0, iy1, ix0, ix1 = ys.min() + y0, ys.max() + y0 + 1, xs.min() + x0, xs.max() + x0 + 1
            pad = 6
            cy0, cy1, cx0, cx1 = max(0, iy0 - pad), min(h, iy1 + pad), max(0, ix0 - pad), min(w, ix1 + pad)
            tf = foil[cy0:cy1, cx0:cx1].copy()
            save_rgb(np.stack([tf, deboss_height(tf, np.zeros_like(tf)), np.zeros_like(tf)], -1), out_dir / "title_mask.png")
            foil[cy0:cy1, cx0:cx1] = 0
            title = {
                "mask": "title_mask.png",
                # 앞표지 기준 정규화 좌표 (왼쪽 위 원점)
                "rect": [cx0 / w, cy0 / h, (cx1 - cx0) / w, (cy1 - cy0) / h],
                "ink_mm": [round((ix1 - ix0) / PX_PER_MM, 2), round((iy1 - iy0) / PX_PER_MM, 2)],
            }

    save_rgb(np.stack([foil, deboss_height(foil, panel), panel], -1), out_dir / f"{face}_mask.png")
    doc.close()
    res = {"mask": f"{face}_mask.png", "photo": None, "w": w, "h": h}
    if title:
        res["title"] = title
    return res


TITLE_SS = 3   # 레터링 시안은 표지보다 3배 해상도로 (상단 1도 레터링을 선명하게)
LABEL_RE = re.compile(r"^[A-Za-z]{1,2}(-?\d+)?$")


def title_drafts(book_name):
    """title design/<책>_title.ai -> [(라벨, 레터링 잉크 배열(0~1), 잉크 mm)]"""
    f = next((TITLES / f"{book_name}_title{ext}" for ext in (".ai", ".pdf") if (TITLES / f"{book_name}_title{ext}").exists()), None)
    if not f:
        return []
    doc = pymupdf.open(f)
    out = []
    for page in doc:            # 대지(페이지)마다 시안. 한 대지에 라벨이 여러 개면 라벨 사이 띠로 나눔
        out += _page_drafts(page)
    doc.close()
    return out


def _page_drafts(page):
    spans = [s for b in page.get_text("dict")["blocks"] for l in b.get("lines", []) for s in l["spans"] if s["text"].strip()]
    labels = sorted([s for s in spans if LABEL_RE.match(s["text"].strip()) and s["size"] <= 16], key=lambda s: s["bbox"][1])
    big = [pymupdf.Rect(s["bbox"]) for s in spans if s not in labels]
    draws = [pymupdf.Rect(d["rect"]) for d in page.get_drawings() if d["rect"].width < page.rect.width * 0.95]
    bands = []
    for i, lb in enumerate(labels):
        y0 = lb["bbox"][1]
        y1 = labels[i + 1]["bbox"][1] if i + 1 < len(labels) else page.rect.y1
        rs = [r for r in draws + big if y0 <= (r.y0 + r.y1) / 2 < y1]
        if rs:
            u = pymupdf.Rect(rs[0])
            for r in rs[1:]:
                u |= r
            bands.append((lb["text"].strip(), u))
    for lb in labels:   # 라벨 글자는 지우고 레터링만 남김
        page.add_redact_annot(pymupdf.Rect(lb["bbox"]))
    page.apply_redactions(images=0, graphics=0)
    zoom = PX_PER_MM * TITLE_SS / MM
    out = []
    for name, u in bands:
        clip = pymupdf.Rect(u.x0 - 2 * MM, u.y0 - 2 * MM, u.x1 + 2 * MM, u.y1 + 2 * MM) & page.rect
        pix = page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), clip=clip, alpha=True)
        a = np.frombuffer(pix.samples, np.uint8).reshape(pix.height, pix.width, pix.n)[..., -1].astype(np.float32) / 255.0
        ys, xs = np.where(a > 0.05)
        if not len(ys):
            continue
        a = a[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
        out.append((name, a))
    return out


def put_title(out_dir, face, ink, height_mm=None, top_mm=None):
    """앞표지 제목 자리에 레터링 시안을 끼움: 원래 제목의 왼쪽(가운데 정렬이면 가운데)과 세로 가운데에 맞춤."""
    w, h = face["w"], face["h"]
    pad = 6
    old = face.get("title")
    # 표지 위 크기(px): 기본 높이가 있으면 그 높이로, 없으면 그린 크기 그대로. 마스크는 고해상도 그대로 저장
    ih = height_mm * PX_PER_MM if height_mm else ink.shape[0] / TITLE_SS
    iw = ih * ink.shape[1] / ink.shape[0]
    if old:
        rx, ry, rw, rh = old["rect"]
        ox0, oy0 = rx * w + pad, ry * h + pad
        ow, oh = rw * w - 2 * pad, rh * h - 2 * pad
        centered = abs((ox0 + ow / 2) - w / 2) < w * 0.04
        ix0 = (ox0 + ow / 2 - iw / 2) if centered else ox0
        iy0 = oy0 + oh / 2 - ih / 2
        if top_mm is not None:   # 사진과의 간격을 다른 책에 맞춘 경우: 위치(윗변) 지정
            iy0 = top_mm * PX_PER_MM
    else:
        ix0, iy0 = (w - iw) / 2, h * 0.3
    k = ink.shape[0] / ih                    # 마스크 px / 표지 px
    pm = int(round(pad * k))
    tf = np.zeros((ink.shape[0] + 2 * pm, ink.shape[1] + 2 * pm), np.float32)
    tf[pm:pm + ink.shape[0], pm:pm + ink.shape[1]] = ink
    pad = pm / k
    hgt = np.clip(gaussian_filter(tf, 1.1 * k) * 1.15, 0, 1)   # 형압 높이: 표지 해상도와 같은 흐림
    save_rgb(np.stack([tf, hgt, np.zeros_like(tf)], -1), out_dir / "title_mask.png")
    face["title"] = {
        "mask": "title_mask.png",
        "rect": [(ix0 - pad) / w, (iy0 - pad) / h, (iw + 2 * pad) / w, (ih + 2 * pad) / h],
        "ink_mm": [round(iw / PX_PER_MM, 2), round(ih / PX_PER_MM, 2)],
        "ink_top_mm": round(iy0 / PX_PER_MM, 2),
    }


def template_for(bdir):
    root = next((ROOT / f"template - {bdir.name}{e}" for e in (".ai", ".pdf") if (ROOT / f"template - {bdir.name}{e}").exists()), None)
    if root:
        return root
    files = sorted([f for f in bdir.iterdir() if f.suffix.lower() in (".ai", ".pdf")], key=lambda f: natural_key(f.stem)) if bdir.exists() else []
    return files[0] if files else None


def make_thumb(out_dir, faces):
    """썸네일: 회색 바탕 + 검은 글자 + 흰 사각형."""
    m = np.asarray(Image.open(out_dir / faces["front"]["mask"]).convert("RGB")).astype(np.float32) / 255
    foil, panel = m[..., 0], m[..., 2]
    t = faces["front"].get("title")
    if t:
        H, W = foil.shape
        x0, y0 = int(round(t["rect"][0] * W)), int(round(t["rect"][1] * H))
        tsz = (max(1, int(round(t["rect"][2] * W))), max(1, int(round(t["rect"][3] * H))))
        tm = np.asarray(Image.open(out_dir / t["mask"]).convert("RGB").resize(tsz, Image.LANCZOS)).astype(np.float32)[..., 0] / 255
        tm = tm[:max(0, H - y0), :max(0, W - x0)]
        foil[y0:y0 + tm.shape[0], x0:x0 + tm.shape[1]] = np.maximum(foil[y0:y0 + tm.shape[0], x0:x0 + tm.shape[1]], tm)
    bg = np.array([0.91, 0.91, 0.9]); ink = np.array([0.08, 0.08, 0.08]); white = np.array([0.99, 0.99, 0.98])
    img = bg * (1 - foil[..., None]) + ink * foil[..., None]
    img = img * (1 - panel[..., None]) + white * panel[..., None]
    im = Image.fromarray((img * 255).astype(np.uint8)).resize((162, 234), Image.LANCZOS)
    im.save(out_dir / "thumb.jpg", quality=88)


def classify_pages(doc):
    """Front / spine / back by page order, spine = narrow page."""
    pages = [(i, p.rect) for i, p in enumerate(doc)]
    narrow = [i for i, r in pages if r.width < r.height * 0.3]
    wide = [i for i, r in pages if r.width >= r.height * 0.3]
    res = {}
    if wide:
        res["front"] = wide[0]
    if len(wide) > 1:
        res["back"] = wide[1]
    if narrow:
        res["spine"] = narrow[0]
    return res


def build():
    OUT.mkdir(parents=True, exist_ok=True)
    books = []
    dirs = [d for d in SRC.iterdir() if d.is_dir()] if SRC.exists() else []
    for b in BOOK_ORDER:   # 템플릿 폴더가 없어도 루트 템플릿 + 레터링 시안이 있으면 포함
        if not any(d.name == b for d in dirs) and (ROOT / f"template - {b}.ai").exists():
            dirs.append(SRC / b)
    order = lambda d: (BOOK_ORDER.index(d.name) if d.name in BOOK_ORDER else 99, natural_key(d.name))
    # 사진 자리를 빌려 오는 책은 원본 책 다음에 처리 (제목-사진 간격을 원본에서 재기 위해)
    dirs.sort(key=lambda d: (d.name in PHOTO_FROM, order(d)))
    gap_mm = {}   # 책 -> 사진 아랫변과 제목 윗변 사이 (mm)
    for bdir in dirs:
        book = {"id": slug(bdir.name), "name": bdir.name, "variants": []}
        drafts = title_drafts(bdir.name)
        tpl = template_for(bdir)
        if drafts and tpl:
            # 템플릿 하나 + 레터링 시안 여러 개
            jobs = [(tpl, f"시안 {name}", ink) for name, ink in drafts]
            print(f"  {bdir.name}: 템플릿 {tpl.name} + 레터링 시안 {len(drafts)}개")
        else:
            files = sorted([f for f in bdir.iterdir() if f.suffix.lower() in (".ai", ".pdf")], key=lambda f: natural_key(f.stem)) if bdir.exists() else []
            jobs = [(f, f.stem, None) for f in files]
        extra = photo_mask(template_for(SRC / PHOTO_FROM[bdir.name])) if bdir.name in PHOTO_FROM and template_for(SRC / PHOTO_FROM[bdir.name]) else None
        top_mm = None
        if extra is not None and PHOTO_FROM[bdir.name] in gap_mm:
            top_mm = mask_bottom_mm(extra) + gap_mm[PHOTO_FROM[bdir.name]]
        for f, vname, ink in jobs:
            vid = slug(vname)
            out_dir = OUT / book["id"] / vid
            out_dir.mkdir(parents=True, exist_ok=True)
            try:
                doc = pymupdf.open(f)
                pages = classify_pages(doc)
                info = doc[pages["front"]].rect
                doc.close()
            except Exception as e:
                print(f"  ! {f.name}: 열 수 없음 (PDF 호환 저장 확인) - {e}")
                continue
            faces = {}
            for face, pno in pages.items():
                faces[face] = render_face(f, pno, out_dir, face, extra if face == "front" else None,
                                          face == "front" and bdir.name in CREDIT_FIX)
            if ink is not None and "front" in faces:
                put_title(out_dir, faces["front"], ink, TITLE_H.get(bdir.name), top_mm)
            make_thumb(out_dir, faces)
            for old in out_dir.glob("*_photo.jpg"):
                old.unlink(missing_ok=True)
            base = f"data/{book['id']}/{vid}/"
            for v in faces.values():
                v["mask"] = base + v["mask"]
                if v.get("title"):
                    v["title"]["mask"] = base + v["title"]["mask"]
            book["variants"].append({
                "id": vid, "name": vname, "thumb": base + "thumb.jpg",
                "size_mm": [round(info.width / MM, 1), round(info.height / MM, 1)],
                "faces": faces,
                "mtime": int(f.stat().st_mtime),
            })
            print(f"  + {bdir.name} / {vname}  ({', '.join(faces)})")
        books.append(book)
        tpl = template_for(bdir)
        if tpl and book["variants"] and "title" in book["variants"][0]["faces"].get("front", {}):
            ph = photo_mask(tpl)
            t = book["variants"][0]["faces"]["front"]["title"]
            if ph is not None and "ink_top_mm" in t:
                gap_mm[bdir.name] = t["ink_top_mm"] - mask_bottom_mm(ph)
                print(f"    사진-제목 간격 {gap_mm[bdir.name]:.1f}mm")
    # 삭제된 시안 폴더 정리
    keep = {(b["id"], v["id"]) for b in books for v in b["variants"]}
    for bd in [d for d in OUT.iterdir() if d.is_dir()]:
        for vd in [d for d in bd.iterdir() if d.is_dir()]:
            if (bd.name, vd.name) not in keep:
                shutil.rmtree(vd, ignore_errors=True)
        if not any(bd.iterdir()):
            shutil.rmtree(bd, ignore_errors=True)
    books.sort(key=lambda b: order(SRC / b["name"]))
    (OUT / "manifest.json").write_text(json.dumps({"books": books}, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"완료: {sum(len(b['variants']) for b in books)}개 시안 -> {OUT}")



# ── 최종안 (261214_탬플릿) ─────────────────────────────────────────────
# 템플릿 파일 하나에 시안별로 대지 3개씩 (책등, 앞표지, 뒤표지). 시안 번호는 일러스트레이터 캔버스의
# 대지 위 라벨에만 있어 PDF로 읽히지 않으므로, 대지 순서대로 여기 적어 둠 (낯선 여인의 키스는 D-2가 D-1보다 앞).
FINAL = ROOT / "261214_탬플릿"
FINAL_SETS = {
    "춘향전": ("춘향전_탬플릿.ai", ["C", "D", "A", "B"]),
    "낯선 여인의 키스": ("낯선여인의키스_탬플릿.ai", ["A", "B-1", "B-2", "C", "D-2", "D-1"]),
}
SPINE_MM = 20            # 3D 모델 책등 폭
FINAL_PHOTO = {"낯선 여인의 키스": "낯선 여인의 키스_사진.jpg"}   # 앞표지 사진 자리에 넣을 사진 (없으면 흰 판)
EDGE_MM = 0.8            # 대지 가장자리 재단·접지 선 지움
TITLE_GAP_MM = 1.2       # 제목 줄 묶음: 이보다 좁은 빈 줄은 같은 줄


def _alpha(page, zoom, clip=None):
    pix = page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), alpha=True, clip=clip)
    return np.frombuffer(pix.samples, np.uint8).reshape(pix.height, pix.width, pix.n)[..., -1].astype(np.float32) / 255.0


def _boxes(page):
    """선만 있는 사각형(사진 자리 X 상자, 바코드 자리) - 대지 안쪽에 있는 것만"""
    W, H = page.rect.width, page.rect.height
    out = []
    for d in page.get_drawings():
        r = d["rect"]
        if d["type"] == "s" and r.width > 8 * MM and r.height > 8 * MM and r.x0 >= 0 and r.y0 >= 0 and r.x1 <= W and r.y1 <= H:
            if not any(abs(r.x0 - o.x0) < 1 and abs(r.y0 - o.y0) < 1 and abs(r.x1 - o.x1) < 1 and abs(r.y1 - o.y1) < 1 for o in out):
                out.append(pymupdf.Rect(r))
    return out


def final_face(doc, page_no, out_dir, face):
    page = doc[page_no]
    zoom = PX_PER_MM / MM
    foil = _alpha(page, zoom).copy()
    h, w = foil.shape
    e = int(round(EDGE_MM * PX_PER_MM))
    foil[:e, :] = 0; foil[-e:, :] = 0; foil[:, :e] = 0; foil[:, -e:] = 0
    panel = np.zeros_like(foil)
    for r in _boxes(page):
        x0, y0, x1, y1 = [int(round(v * zoom)) for v in (r.x0, r.y0, r.x1, r.y1)]
        m = int(round(0.6 * PX_PER_MM))
        foil[max(0, y0 - m):y1 + m, max(0, x0 - m):x1 + m] = 0      # 상자 선과 X 지움
        panel[y0:y1, x0:x1] = 1.0
    if face == "spine" and w > SPINE_MM * PX_PER_MM:
        sw = SPINE_MM * PX_PER_MM
        a = (w - sw) // 2
        lost = foil[:, :a].sum() + foil[:, a + sw:].sum()
        if lost > 1:
            print(f"    ! 책등 {w / PX_PER_MM:.1f}mm → {SPINE_MM}mm: 바깥 잉크 {lost:.0f}px 잘림")
        foil, panel = foil[:, a:a + sw].copy(), panel[:, a:a + sw].copy()
        h, w = foil.shape
    res = {"mask": f"{face}_mask.png", "photo": None, "w": w, "h": h}
    title = None
    if face == "front":
        pb = int(np.where(panel.any(axis=1))[0].max()) + 1 if panel.any() else int(h * 0.3)
        rows = foil[pb:int(h * 0.9)].max(axis=1) > 0.05
        bands, start, gap = [], None, 0
        for i, on in enumerate(rows):
            if on:
                if start is None:
                    start = i
                gap, end = 0, i
            elif start is not None:
                gap += 1
                if gap > TITLE_GAP_MM * PX_PER_MM:
                    bands.append((start, end + 1)); start = None
        if start is not None:
            bands.append((start, end + 1))
        if bands:
            b0, b1 = max(bands, key=lambda b: b[1] - b[0])
            y0, y1 = pb + b0, pb + b1
            xs = np.where(foil[y0:y1].max(axis=0) > 0.05)[0]
            x0, x1 = int(xs.min()), int(xs.max()) + 1
            m = 4
            clip = pymupdf.Rect((x0 - m) / zoom, (y0 - m) / zoom, (x1 + m) / zoom, (y1 + m) / zoom)
            ink = _alpha(page, zoom * TITLE_SS, clip)
            ys2, xs2 = np.where(ink > 0.05)
            ink = ink[ys2.min():ys2.max() + 1, xs2.min():xs2.max() + 1]
            foil[y0 - m:y1 + m, x0 - m:x1 + m] = 0
            pad = 6
            res["title"] = {"rect": [(x0 - pad) / w, (y0 - pad) / h, (x1 - x0 + 2 * pad) / w, (y1 - y0 + 2 * pad) / h]}
            title = (ink, (y1 - y0) / PX_PER_MM, y0 / PX_PER_MM)
    save_rgb(np.stack([foil, deboss_height(foil, panel), panel], -1), out_dir / f"{face}_mask.png")
    return res, title


def put_photo(out_dir, face, src):
    """앞표지 크기의 사진 텍스처: 사진 자리(마스크 B)에 사진을 꽉 채워(가운데 맞춤) 넣고 나머지는 흰색"""
    m = np.asarray(Image.open(out_dir / face["mask"]).convert("RGB"))[..., 2] > 127
    ys, xs = np.where(m)
    x0, y0, x1, y1 = xs.min(), ys.min(), xs.max() + 1, ys.max() + 1
    S = 2   # 표지보다 2배 해상도
    W, H = face["w"] * S, face["h"] * S
    bw, bh = (x1 - x0) * S, (y1 - y0) * S
    im = Image.open(src).convert("RGB")
    k = max(bw / im.width, bh / im.height)
    im = im.resize((max(bw, round(im.width * k)), max(bh, round(im.height * k))), Image.LANCZOS)
    l, t = (im.width - bw) // 2, (im.height - bh) // 2
    out = Image.new("RGB", (W, H), (255, 255, 255))
    out.paste(im.crop((l, t, l + bw, t + bh)), (x0 * S, y0 * S))
    out.save(out_dir / "front_photo.jpg", quality=90)
    return "front_photo.jpg"


def build_final():
    OUT.mkdir(parents=True, exist_ok=True)
    books = []
    for name in BOOK_ORDER:
        fname, labels = FINAL_SETS[name]
        f = FINAL / fname
        doc = pymupdf.open(f)
        assert doc.page_count == 3 * len(labels), (f.name, doc.page_count, labels)
        book = {"id": slug(name), "name": name, "variants": []}
        for k, lab in sorted(enumerate(labels), key=lambda t: natural_key(t[1])):
            vname = f"시안 {lab}"
            vid = slug(vname)
            out_dir = OUT / book["id"] / vid
            out_dir.mkdir(parents=True, exist_ok=True)
            pages = {"spine": 3 * k, "front": 3 * k + 1, "back": 3 * k + 2}
            for face, pno in pages.items():   # 대지 크기로 확인: 책등은 좁은 대지
                r = doc[pno].rect
                assert (r.width < r.height * 0.3) == (face == "spine"), (vname, face, pno)
            faces, title = {}, None
            for face, pno in pages.items():
                faces[face], t = final_face(doc, pno, out_dir, face)
                title = title or t
            if title:
                ink, hmm, top = title
                put_title(out_dir, faces["front"], ink, hmm, top)
            ph = FINAL / FINAL_PHOTO[name] if name in FINAL_PHOTO else None
            if ph and ph.exists():
                faces["front"]["photo"] = put_photo(out_dir, faces["front"], ph)
            make_thumb(out_dir, faces)
            base = f"data/{book['id']}/{vid}/"
            for v in faces.values():
                v["mask"] = base + v["mask"]
                if v.get("title"):
                    v["title"]["mask"] = base + v["title"]["mask"]
                if v.get("photo"):
                    v["photo"] = base + v["photo"]
            for old in out_dir.glob("*_photo.jpg"):
                if not faces["front"].get("photo"):
                    old.unlink(missing_ok=True)
            fr = doc[pages["front"]].rect
            book["variants"].append({
                "id": vid, "name": vname, "thumb": base + "thumb.jpg",
                "size_mm": [round(fr.width / MM, 1), round(fr.height / MM, 1)],
                "faces": faces, "mtime": int(f.stat().st_mtime),
            })
            print(f"  + {name} / {vname}  (대지 {3 * k + 1}-{3 * k + 3})")
        doc.close()
        books.append(book)
    keep = {(b["id"], v["id"]) for b in books for v in b["variants"]}
    for bd in [d for d in OUT.iterdir() if d.is_dir()]:
        for vd in [d for d in bd.iterdir() if d.is_dir()]:
            if (bd.name, vd.name) not in keep:
                shutil.rmtree(vd, ignore_errors=True)
        if not any(bd.iterdir()):
            shutil.rmtree(bd, ignore_errors=True)
    (OUT / "manifest.json").write_text(json.dumps({"books": books}, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"완료: {sum(len(b['variants']) for b in books)}개 시안 -> {OUT}")


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    build_final() if FINAL.exists() else build()
