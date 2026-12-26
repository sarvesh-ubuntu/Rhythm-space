import glob
import os
import re
import shutil
import subprocess
import tempfile
import threading
import uuid
import zipfile
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from typing import Any, Dict

import gradio as gr
import requests
import uvicorn
from fastapi import FastAPI, File, HTTPException, UploadFile

from omr_consensus import compare_engine_results

try:
    from pdf2image import convert_from_path
except ImportError:
    convert_from_path = None

try:
    from PIL import Image
except ImportError:
    Image = None

OMR_RASTER_DPI = 500
_MIN_HEIGHT_PX = 2200
_MAX_HEIGHT_PX = 4400


def _find_audiveris_bin() -> str:
    env_bin = os.environ.get("AUDIVERIS_BIN")
    if env_bin and os.path.isfile(env_bin):
        return env_bin
    if os.path.exists("/opt/audiveris/BIN_PATH"):
        try:
            with open("/opt/audiveris/BIN_PATH") as f:
                p = f.read().strip()
                if os.path.isfile(p):
                    return p
        except Exception:
            pass
    if os.path.isfile("/opt/audiveris/app/bin/Audiveris"):
        return "/opt/audiveris/app/bin/Audiveris"
    return shutil.which("Audiveris") or "Audiveris"


AUDIVERIS_BIN = _find_audiveris_bin()


def _summarize_failure(out: str, code: int | None = None) -> str:
    txt = out or ""
    if "No installed OCR languages" in txt:
        return (
            "Audiveris cannot see Tesseract OCR language data. "
            "Rebuild the OMR Docker image so tessdata is copied into the runtime image."
        )
    if "Error in reaching step PAGE" in txt or "Error processing stub" in txt:
        if "too low interline" in txt or "resolution is too low" in txt:
            return (
                "Audiveris could not recognize this page: the image resolution is too low "
                "(staff lines are too close together in pixels). Try scanning at 300 DPI or higher."
            )
        return (
            "Audiveris could not recognize this page. Try a clean printed score "
            "image/PDF; check the OMR container logs for the Java details."
        )
    if code is not None:
        return f"Audiveris failed with exit code {code}. Check the OMR container logs for details."
    return "Audiveris failed. Check the OMR container logs for details."


def _extract_mxl(mxl: str, out_xml: str) -> None:
    with zipfile.ZipFile(mxl) as zf:
        xmls = [n for n in zf.namelist() if n.lower().endswith(".xml") and not n.startswith("META-INF/")]
        if not xmls:
            raise RuntimeError(f"'{mxl}' has no MusicXML entry.")
        chosen = max(xmls, key=lambda n: zf.getinfo(n).file_size)
        with zf.open(chosen) as src, open(out_xml, "wb") as dst:
            shutil.copyfileobj(src, dst)


def _merge_xml_pages(paths: list[str]) -> str:
    if len(paths) == 1:
        with open(paths[0], "r", encoding="utf-8") as f:
            return f.read()

    trees = []
    for p in paths:
        try:
            trees.append(ET.parse(p))
        except ET.ParseError as exc:
            print(f"[omr] skipping unparseable page export {p}: {exc}")

    if not trees:
        raise RuntimeError("Audiveris produced multiple page exports, but none parsed as valid MusicXML.")

    base = trees[0].getroot()
    parts0 = base.findall("part")

    for tree in trees[1:]:
        parts = tree.getroot().findall("part")
        if len(parts) != len(parts0):
            print(f"[omr] page has {len(parts)} part(s), expected {len(parts0)}; skipping merge.")
            continue
        for dst, src in zip(parts0, parts):
            for m in src.findall("measure"):
                dst.append(m)

    for part in parts0:
        for i, m in enumerate(part.findall("measure"), start=1):
            m.set("number", str(i))

    ver = base.get("version", "4.0")
    return (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<!DOCTYPE score-partwise PUBLIC\n'
        f'  "-//Recordare//DTD MusicXML {ver} Partwise//EN"\n'
        '  "http://www.musicxml.org/dtds/partwise.dtd">\n'
        + ET.tostring(base, encoding="unicode")
    )


def _prep_image(src: str, dest_dir: str) -> str:
    if Image is None:
        return src

    img = Image.open(src)
    w, h = img.size
    if img.mode not in ("L", "RGB", "RGBA"):
        img = img.convert("RGB")

    scale = _MIN_HEIGHT_PX / h if h < _MIN_HEIGHT_PX else (_MAX_HEIGHT_PX / h if h > _MAX_HEIGHT_PX else 1.0)
    if scale != 1.0:
        img = img.resize((int(round(w * scale)), int(round(h * scale))), Image.LANCZOS)

    base = os.path.splitext(os.path.basename(src))[0]
    out = os.path.join(dest_dir, f"{base}_prepared.png")
    img.save(out, format="PNG", dpi=(300, 300))
    return out


def _run_audiveris(img_path: str, out_xml: str) -> None:
    scratch = os.path.join(os.path.dirname(out_xml), "_audiveris_out")
    os.makedirs(scratch, exist_ok=True)

    # Omit -force: Audiveris hits an internal Enum NPE on initial processing when latestStep is null.
    cmd = [AUDIVERIS_BIN, "-batch", "-transcribe", "-export", "-output", scratch, "--", img_path]
    env = os.environ.copy()
    env.setdefault("JAVA_TOOL_OPTIONS", "-Djava.awt.headless=true")

    try:
        res = subprocess.run(cmd, capture_output=True, text=True, timeout=900, env=env)
    except FileNotFoundError as exc:
        raise RuntimeError(f"Audiveris binary not found at '{AUDIVERIS_BIN}'.") from exc
    except subprocess.TimeoutExpired as exc:
        raise RuntimeError(f"OMR timed out (>900s): {exc}") from exc

    combined = (res.stderr or "") + (res.stdout or "")
    if res.returncode != 0:
        print(f"[omr] Audiveris failed (exit {res.returncode}). Tail:\n{combined[-4000:]}")
        raise RuntimeError(_summarize_failure(combined, res.returncode))

    files = sorted(
        glob.glob(os.path.join(scratch, "**", "*.mxl"), recursive=True)
        + glob.glob(os.path.join(scratch, "**", "*.xml"), recursive=True)
    )
    if not files:
        print(f"[omr] Audiveris produced no score files. Tail:\n{combined[-4000:]}")
        raise RuntimeError(f"{_summarize_failure(combined)} (No .mxl/.xml output produced in {scratch})")

    # Sort by mtime ascending so multi-page exports merge in page order.
    files.sort(key=os.path.getmtime)

    xmls = []
    for i, path in enumerate(files):
        page_xml = os.path.join(scratch, f"_page_{i}.xml")
        if path.lower().endswith(".mxl"):
            _extract_mxl(path, page_xml)
        else:
            shutil.copyfile(path, page_xml)
        xmls.append(page_xml)

    with open(out_xml, "w", encoding="utf-8") as f:
        f.write(_merge_xml_pages(xmls))


def _prep_engine_page(img_path: str, page_idx: int, tmp_dir: str) -> str:
    if Image is None:
        raise RuntimeError("Pillow is required to prepare comparison-engine images.")

    img = Image.open(img_path).convert("RGB")
    w, h = img.size
    max_px = 4_000_000
    if w * h > max_px:
        scale = (max_px / (w * h)) ** 0.5
        img = img.resize((max(1, round(w * scale)), max(1, round(h * scale))), Image.LANCZOS)
    out = os.path.join(tmp_dir, f"_engine_page_{page_idx:03d}.png")
    img.save(out, format="PNG")
    return out


def _merge_engine_results(xmls: list[str], engine: str, tmp_dir: str) -> str:
    if not xmls:
        raise RuntimeError(f"{engine} returned no MusicXML results.")
    paths = []
    exp_parts = None
    for idx, xml in enumerate(xmls, start=1):
        p = os.path.join(tmp_dir, f"_{engine}_page_{idx:03d}.xml")
        with open(p, "w", encoding="utf-8") as f:
            f.write(xml)
        try:
            root = ET.parse(p).getroot()
        except ET.ParseError as exc:
            raise RuntimeError(f"{engine} returned invalid page MusicXML: {exc}") from exc

        parts = [el for el in root if el.tag.rsplit("}", 1)[-1] == "part"]
        if not parts:
            raise RuntimeError(f"{engine} page {idx} contains no MusicXML parts.")
        if len(xmls) > 1 and any(part.tag != "part" for part in parts):
            raise RuntimeError(f"{engine} page {idx} uses namespaced MusicXML that cannot be merged safely.")
        if exp_parts is None:
            exp_parts = len(parts)
        elif len(parts) != exp_parts:
            raise RuntimeError(
                f"{engine} page {idx} contains {len(parts)} parts; expected {exp_parts}. Pages were not merged."
            )
        paths.append(p)
    return _merge_xml_pages(paths)


def _run_comparison_engine(engine: str, img_paths: list[str], tmp_dir: str) -> dict[str, Any]:
    defaults = {
        "oemer": "http://omr-oemer:7861/predict",
        "homr": "http://omr-homr:7861/predict",
    }
    url = os.environ.get(f"OMR_{engine.upper()}_URL", defaults[engine])
    try:
        with ExitStack() as stack:
            files = [
                ("files", (os.path.basename(p), stack.enter_context(open(p, "rb")), "image/png"))
                for p in img_paths
            ]
            res = requests.post(url, files=files, timeout=(15, 10800))

        if not res.ok:
            try:
                detail = res.json().get("detail")
            except ValueError:
                detail = res.text[:1000]
            raise RuntimeError(f"Engine service returned {res.status_code}: {detail}")

        payload = res.json()
        if payload.get("engine") != engine or not isinstance(payload.get("results"), list):
            raise RuntimeError("Engine service returned an unexpected response.")

        return {
            "status": "done",
            "result": _merge_engine_results(payload["results"], engine, tmp_dir),
            "cudaAvailable": bool(payload.get("cudaAvailable")),
        }
    except Exception as exc:
        print(f"[omr] {engine} comparison failed: {exc}")
        return {"status": "error", "error": str(exc)}


def _run_omr(file_obj, progress, compare: bool):
    if file_obj is None:
        raise gr.Error("No file provided.")

    src = file_obj if isinstance(file_obj, str) else file_obj.name
    ext = os.path.splitext(src)[1].lower()
    if ext not in (".png", ".jpg", ".jpeg", ".pdf"):
        raise gr.Error("Only PNG, JPG, or PDF files are supported.")

    base = re.sub(r"[^\w\s-]", "", os.path.splitext(os.path.basename(src))[0]).strip() or "score"
    tmp_dir = tempfile.mkdtemp(prefix="rym-omr-")

    try:
        eng_pages = []
        if ext == ".pdf":
            if convert_from_path is None:
                raise gr.Error("PDF support isn't available (pdf2image/poppler missing).")
            progress(0.0, desc="Extracting PDF pages…")
            imgs = convert_from_path(src, dpi=OMR_RASTER_DPI)
            if not imgs:
                raise gr.Error("Could not extract any pages from this PDF.")

            target = os.path.join(tmp_dir, f"{base}.tiff")
            imgs[0].save(
                target,
                format="TIFF",
                save_all=len(imgs) > 1,
                append_images=imgs[1:],
                dpi=(OMR_RASTER_DPI, OMR_RASTER_DPI),
            )
            if compare:
                for i, img in enumerate(imgs, start=1):
                    page_src = os.path.join(tmp_dir, f"_engine_source_{i:03d}.png")
                    img.save(page_src, format="PNG")
                    eng_pages.append(_prep_engine_page(page_src, i, tmp_dir))
        else:
            target = os.path.join(tmp_dir, f"{base}{ext}")
            shutil.copyfile(src, target)
            target = _prep_image(target, tmp_dir)
            if compare:
                eng_pages = [_prep_engine_page(target, 1, tmp_dir)]

        progress(0.5, desc="Running Audiveris (this may take a few minutes)…")
        out_xml = os.path.join(tmp_dir, f"{base}_out.xml")
        results: dict[str, dict[str, Any]] = {}

        try:
            _run_audiveris(target, out_xml)
        except Exception as exc:
            if not compare:
                raise gr.Error(f"OMR failed: {exc}") from exc
            results["audiveris"] = {"status": "error", "error": str(exc)}
            print(f"[omr] Audiveris comparison failed: {exc}")
        else:
            with open(out_xml, "r", encoding="utf-8") as f:
                results["audiveris"] = {"status": "done", "result": f.read(), "cudaAvailable": False}

        if compare:
            for eng in ("oemer", "homr"):
                progress(0.7, desc=f"Comparing with {eng}…")
                results[eng] = _run_comparison_engine(eng, eng_pages, tmp_dir)

        comp = compare_engine_results(results) if compare else None
        done = [eng for eng, res in results.items() if res["status"] == "done"]
        if not done:
            errs = "; ".join(f"{eng}: {res.get('error', 'no result')}" for eng, res in results.items())
            raise gr.Error(f"All OMR engines failed. {errs}")

        primary = "audiveris" if results["audiveris"]["status"] == "done" else done[0]
        xml_str = comp["synthesis"]["result"] if comp and comp["synthesis"] else results[primary]["result"]

        dl_fd, dl_path = tempfile.mkstemp(prefix=f"{base}-", suffix=".musicxml")
        with os.fdopen(dl_fd, "w", encoding="utf-8") as f:
            f.write(xml_str)

        progress(1.0, desc="Done")
        if compare:
            return xml_str, dl_path, {"engines": results, "comparison": comp, "primaryEngine": primary}
        return xml_str, dl_path
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def run_omr(file_obj, progress=gr.Progress()):
    return _run_omr(file_obj, progress, compare=False)


def run_ensemble_omr(file_obj, progress):
    return _run_omr(file_obj, progress, compare=True)


with gr.Blocks(title="Rhythm Space — OMR") as demo:
    gr.Markdown(
        "# Rhythm Space — OMR\n"
        "Upload a scanned score (PNG/JPG/PDF). Runs locally via Audiveris "
        "— typeset/printed scores only, no handwritten notation."
    )
    inp = gr.File(label="Sheet music (PNG/JPG/PDF)", file_types=[".png", ".jpg", ".jpeg", ".pdf"])
    btn = gr.Button("Run OMR", variant="primary")
    out = gr.Textbox(label="MusicXML output", lines=20, show_copy_button=True)
    out_file = gr.File(label="Download .musicxml")
    btn.click(fn=run_omr, inputs=inp, outputs=[out, out_file], api_name="run_omr")

api = FastAPI(title="Rhythm Space OMR API")
tasks: Dict[str, Dict[str, Any]] = {}
tasks_lock = threading.Lock()
executor = ThreadPoolExecutor(max_workers=int(os.environ.get("OMR_MAX_WORKERS", "1")))


def _async_process_omr(task_id: str, file_path: str):
    with tasks_lock:
        if task_id in tasks:
            tasks[task_id]["status"] = "processing"
            tasks[task_id]["message"] = "Processing sheet music with OMR engines..."

    tmp_dir = os.path.dirname(file_path)
    try:
        class _Progress:
            def __call__(self, val, desc=None):
                with tasks_lock:
                    if task_id in tasks:
                        tasks[task_id]["message"] = desc or f"Progress: {int(val * 100)}%"

        xml_str, _, comp_data = run_ensemble_omr(file_path, progress=_Progress())
        with tasks_lock:
            if task_id in tasks:
                tasks[task_id].update({
                    "status": "done",
                    "result": xml_str,
                    "engines": comp_data["engines"],
                    "comparison": comp_data["comparison"],
                    "primaryEngine": comp_data["primaryEngine"],
                })
    except Exception as exc:
        with tasks_lock:
            if task_id in tasks:
                tasks[task_id]["status"] = "error"
                tasks[task_id]["error"] = str(exc)
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


@api.post("/predict")
async def predict_endpoint(file: UploadFile = File(...)):
    ext = os.path.splitext(file.filename or "")[1].lower()
    if ext not in (".png", ".jpg", ".jpeg", ".pdf"):
        raise HTTPException(status_code=400, detail="Only PNG, JPG, or PDF files are supported.")

    task_id = str(uuid.uuid4())
    tmp_dir = tempfile.mkdtemp(prefix="api-omr-")
    in_path = os.path.join(tmp_dir, f"input{ext}")

    with open(in_path, "wb") as buf:
        shutil.copyfileobj(file.file, buf)

    with tasks_lock:
        tasks[task_id] = {"status": "queued", "message": "Queued", "result": None, "error": None}

    executor.submit(_async_process_omr, task_id, in_path)
    return {"task_id": task_id}


@api.get("/status/{task_id}")
async def status_endpoint(task_id: str):
    with tasks_lock:
        task = tasks.get(task_id)
        if not task:
            raise HTTPException(status_code=404, detail="Task not found")
        snap = dict(task)
        if snap["status"] in ("done", "error"):
            tasks.pop(task_id, None)

    return {
        "status": snap["status"],
        "result": snap.get("result"),
        "engines": snap.get("engines"),
        "comparison": snap.get("comparison"),
        "primaryEngine": snap.get("primaryEngine"),
        "error": snap.get("error"),
        "message": snap.get("message"),
    }


demo.queue(max_size=32, default_concurrency_limit=1)
app = gr.mount_gradio_app(api, demo, path="/gradio")

if __name__ == "__main__":
    uvicorn.run(app, host="0.0.0.0", port=7860)
