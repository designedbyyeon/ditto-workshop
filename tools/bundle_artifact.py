"""
site/  ->  dist/  (호스팅용 단일 페이지 묶음)
  - CSS/JS를 index.html 안에 넣고, three.js는 jsDelivr CDN에서 불러옵니다.
  - 데이터 경로를 영문으로 바꿔 복사합니다.
사용법: python tools/build_templates.py && python tools/bundle_artifact.py
"""
import json, re, shutil, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SITE = ROOT / "site"
DIST = ROOT / "docs"   # GitHub Pages(/docs)와 Artifact 둘 다 이 폴더를 사용
CDN = "https://cdn.jsdelivr.net/npm/three@0.170.0/"


def main():
    DIST.mkdir(exist_ok=True)
    for sub in ("data", "assets"):
        (DIST / sub).mkdir(exist_ok=True)
        pass
    # .glb는 호스팅에서 서빙되지 않으므로 base64로 JSON에 담음
    import base64
    glb = (SITE / "assets" / "book.glb").read_bytes()
    (DIST / "assets" / "book.json").write_text(json.dumps({"glb": base64.b64encode(glb).decode()}), encoding="utf-8")

    # 데이터: 영문 경로로 복사
    man = json.loads((SITE / "data" / "manifest.json").read_text(encoding="utf-8"))
    files = ["assets/book.json"]

    def cp(rel, new):
        if not rel:
            return rel
        dst = DIST / new
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(SITE / rel, dst)
        files.append(new)
        return new

    for bi, b in enumerate(man["books"]):
        for vi, v in enumerate(b["variants"]):
            base = f"data/b{bi}/v{vi}/"
            v["thumb"] = cp(v["thumb"], base + "thumb.jpg")
            for face, f in v["faces"].items():
                f["mask"] = cp(f["mask"], base + Path(f["mask"]).name)
                f["photo"] = cp(f["photo"], base + Path(f["photo"]).name) if f["photo"] else None
                if f.get("title"):
                    f["title"]["mask"] = cp(f["title"]["mask"], base + "title_mask.png")
    (DIST / "data").mkdir(exist_ok=True)
    (DIST / "data" / "manifest.json").write_text(json.dumps(man, ensure_ascii=False), encoding="utf-8")
    files.append("data/manifest.json")

    # JS 합치기
    imports, bodies = [], []
    for name in ("fabric.js", "book.js", "lettering.js", "upload.js", "app.js"):
        src = (SITE / "js" / name).read_text(encoding="utf-8")
        out = []
        for line in src.splitlines():
            if line.startswith("import "):
                if "from './" not in line and line not in imports:
                    imports.append(line)
                continue
            out.append(re.sub(r"^export (async function|class|function|const)", r"\1", line))
        bodies.append(f"// ---- {name} ----\n" + "\n".join(out))
    js = "\n".join(imports) + "\n\n" + "\n\n".join(bodies)

    js = js.replace("'assets/book.glb'", "'assets/book.json'")
    html = (SITE / "index.html").read_text(encoding="utf-8")
    css = (SITE / "css" / "style.css").read_text(encoding="utf-8")
    title = re.search(r"<title>.*?</title>", html, re.S).group(0)
    body = re.search(r"<body>(.*)</body>", html, re.S).group(1)
    body = re.sub(r'<script type="module" src="js/app.js"></script>', "", body)
    importmap = json.dumps({"imports": {"three": CDN + "build/three.module.js", "three/addons/": CDN + "examples/jsm/"}})
    font = "\n".join(re.findall(r'<link rel="stylesheet" href="https://fonts\.googleapis\.com[^>]*>', html))
    page = f"""<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
{title}
{font}
<style>
{css}
</style>
<script type="importmap">{importmap}</script>
{body}
<script type="module">
{js}
</script>
"""
    (DIST / "index.html").write_text(page, encoding="utf-8")
    (DIST / "files.json").write_text(json.dumps(files, ensure_ascii=False), encoding="utf-8")
    print(f"완료: docs/index.html + {len(files)}개 파일")


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()
