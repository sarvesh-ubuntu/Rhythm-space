# OMR engines

The asynchronous scan API runs Audiveris, Oemer, and homr on the same
page images. Audiveris remains the default selection; the editor presents
every successful result and the comparison warnings before importing.
Engine failures are reported individually, so one unavailable recognizer
does not discard the others' results.

Oemer and homr run in separate Python 3.12 containers to isolate their
ONNX Runtime dependencies. The Compose file requests all NVIDIA GPUs for
both containers. They use CUDA when the CUDA execution provider is
available and retain the CPU execution provider as a fallback. Audiveris
continues to run on the CPU.

The comparison aligns note-event sequences within same-labeled,
single-voice measures. It reports pitch and duration agreement separately,
and counts inserted or omitted note groups separately from disagreements.
Measures whose labels cannot be aligned are reported as unaligned. Rhythm
checks identify why a measure was skipped (for example, multiple voices or
a missing time signature).

The asynchronous API's default result starts with Audiveris and applies a
note-group pitch or duration only when at least two aligned engines agree
on both. This can correct a double-stop when the event sequence still
aligns. Inserted or omitted events, ambiguous events, tied events whose
duration or chord size would change, polyphonic measures, and measures
that cannot be aligned remain as they were in the base result. This
conservative combination is a starting point, not a guarantee of
correctness; the original engine results remain available for review. The
Gradio interface continues to use Audiveris alone.

## Engine versions and licenses

- Audiveris 5.10.2 — GPL-3.0-or-later
- Oemer 0.1.8 with OpenCV 4.12.0.88 and NumPy 2.2.x — MIT
- homr source revision `2d7e8c3` — AGPL-3.0

Oemer and homr use different recognition stages, but homr adapts Oemer's
segmentation models, so their errors are not fully independent. Review
each engine's license and model-weight terms before redistributing the
container images or operating a public service.

## GPU requirement

The root `docker-compose.yml` uses Compose's `gpus: all` setting for
Oemer and homr. Docker must have NVIDIA GPU passthrough configured
(Docker Desktop with its WSL2 GPU support on Windows, or NVIDIA Container
Toolkit on Linux). Verify it with:

```powershell
docker run --rm --gpus all nvidia/cuda:12.9.0-base-ubuntu22.04 nvidia-smi
```

Rebuild and deploy the OMR services with:

```powershell
docker compose build omr-backend omr-oemer omr-homr
docker compose up -d --no-deps omr-backend omr-oemer omr-homr
```
