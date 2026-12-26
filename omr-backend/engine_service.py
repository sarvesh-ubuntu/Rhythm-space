import asyncio
import glob
import os
import shutil
import subprocess
import tempfile
import threading
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

from fastapi import FastAPI, File, HTTPException, UploadFile


ENGINE = os.environ.get("OMR_ENGINE", "")
ENGINE_TIMEOUT_SECONDS = int(os.environ.get("OMR_ENGINE_TIMEOUT_SECONDS", "1800"))
MAX_PAGES = 50
MAX_PAGE_BYTES = 20 * 1024 * 1024
MAX_PAGE_PIXELS = 4_500_000
inference_lock = threading.Lock()

if ENGINE not in ("oemer", "homr"):
    raise RuntimeError("OMR_ENGINE must be set to 'oemer' or 'homr'.")

app = FastAPI(title=f"Rhythm Space {ENGINE} OMR engine")


def _available_providers() -> list[str]:
    import onnxruntime

    return onnxruntime.get_available_providers()


def _validate_score(path: str) -> str:
    try:
        root = ET.parse(path).getroot()
    except (OSError, ET.ParseError) as exc:
        raise RuntimeError(f"{ENGINE} did not produce valid MusicXML: {exc}") from exc
    if not root.tag.endswith("score-partwise"):
        raise RuntimeError(f"{ENGINE} output is not partwise MusicXML.")
    return Path(path).read_text(encoding="utf-8")


def _run_command(command: list[str], work_dir: str) -> None:
    try:
        result = subprocess.run(
            command,
            cwd=work_dir,
            capture_output=True,
            text=True,
            timeout=ENGINE_TIMEOUT_SECONDS,
            check=False,
        )
    except FileNotFoundError as exc:
        raise RuntimeError(f"Could not start the {ENGINE} executable: {exc}") from exc
    except subprocess.TimeoutExpired as exc:
        raise RuntimeError(f"{ENGINE} timed out after {ENGINE_TIMEOUT_SECONDS} seconds.") from exc

    if result.returncode:
        stderr = result.stderr or ""
        stdout = result.stdout or ""
        summary = next(
            (
                line.strip()
                for line in reversed(stderr.splitlines())
                if line.strip().split(":", 1)[0].endswith(("Error", "Exception"))
            ),
            None,
        )
        if not summary:
            summary = next(
                (line.strip() for line in reversed(stderr.splitlines()) if line.strip()),
                next(
                    (line.strip() for line in reversed(stdout.splitlines()) if line.strip()),
                    "No error details were reported.",
                ),
            )
        raise RuntimeError(
            f"{ENGINE} failed with exit code {result.returncode}: {summary}"
        )


def _run_oemer(image_paths: list[str], work_dir: str) -> list[str]:
    results = []
    for index, image_path in enumerate(image_paths, start=1):
        output_path = os.path.join(work_dir, f"page-{index:03d}.musicxml")
        _run_command(
            ["oemer", image_path, "--output-path", output_path],
            work_dir,
        )
        results.append(_validate_score(output_path))
    return results


def _run_homr(image_paths: list[str], work_dir: str) -> list[str]:
    _run_command(
        ["homr", "--gpu", "auto", "--no-title", *image_paths],
        work_dir,
    )
    expected_output = os.path.splitext(image_paths[0])[0] + ".musicxml"
    candidates = glob.glob(os.path.join(work_dir, "*.musicxml"))
    if expected_output not in candidates:
        raise RuntimeError("homr completed without producing its merged MusicXML output.")
    return [_validate_score(expected_output)]


def _run_engine(image_paths: list[str], work_dir: str) -> dict[str, Any]:
    with inference_lock:
        results = (
            _run_oemer(image_paths, work_dir)
            if ENGINE == "oemer"
            else _run_homr(image_paths, work_dir)
        )
    providers = _available_providers()
    return {
        "engine": ENGINE,
        "results": results,
        "cudaAvailable": "CUDAExecutionProvider" in providers,
    }


@app.get("/healthz")
def healthz() -> dict[str, Any]:
    providers = _available_providers()
    return {
        "status": "ok",
        "engine": ENGINE,
        "cudaAvailable": "CUDAExecutionProvider" in providers,
    }


@app.post("/predict")
async def predict(files: list[UploadFile] = File(...)) -> dict[str, Any]:
    if not files or len(files) > MAX_PAGES:
        raise HTTPException(
            status_code=400,
            detail=f"Provide between 1 and {MAX_PAGES} page images.",
        )

    work_dir = tempfile.mkdtemp(prefix=f"rym-{ENGINE}-")
    image_paths = []
    try:
        for index, upload in enumerate(files, start=1):
            image_path = os.path.join(work_dir, f"page-{index:03d}.png")
            size = 0
            with open(image_path, "wb") as target:
                while chunk := await upload.read(1024 * 1024):
                    size += len(chunk)
                    if size > MAX_PAGE_BYTES:
                        raise HTTPException(
                            status_code=413,
                            detail=f"Page {index} exceeds the 20 MB engine input limit.",
                        )
                    target.write(chunk)
            image_paths.append(image_path)

            try:
                from PIL import Image

                with Image.open(image_path) as image:
                    if image.width * image.height > MAX_PAGE_PIXELS:
                        raise HTTPException(
                            status_code=413,
                            detail=f"Page {index} exceeds the engine pixel limit.",
                        )
            except OSError as exc:
                raise HTTPException(
                    status_code=400,
                    detail=f"Page {index} is not a readable image: {exc}",
                ) from exc

        try:
            return await asyncio.to_thread(_run_engine, image_paths, work_dir)
        except RuntimeError as exc:
            raise HTTPException(status_code=500, detail=str(exc)) from exc
    finally:
        for upload in files:
            await upload.close()
        shutil.rmtree(work_dir, ignore_errors=True)
