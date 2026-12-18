"""Local RapidOCR adapter. No network calls are made by this worker."""
import argparse
import ctypes
import json
import os
import sys
import time
from pathlib import Path

# The project-bundled Python ships with an older MSVCP140.dll search priority
# than the one required by ONNX Runtime. Use the already bundled JDK's local
# runtime DLLs for this process only. Nothing is installed into Windows.
_project_root = Path(__file__).resolve().parents[3]
_dll_directory_handles = []
_msvcp_handles = []
for _runtime_dir in (_project_root / ".local" / "toolchains").glob("jdk-*/bin"):
    _runtime_dir = _runtime_dir.resolve()
    _dll_directory_handles.append(os.add_dll_directory(str(_runtime_dir)))
    _msvcp = _runtime_dir / "msvcp140.dll"
    if _msvcp.is_file():
        _msvcp_handles.append(ctypes.WinDLL(str(_msvcp)))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", required=True)
    parser.add_argument("--fps", required=True, type=float)
    parser.add_argument("--timestamps-file")
    parser.add_argument("--region", choices=("lower_third", "lower_half", "full"), default="lower_third")
    parser.add_argument("frames", nargs="*")
    args = parser.parse_args()
    timestamps = []
    if args.timestamps_file:
        with open(args.timestamps_file, encoding="utf-8") as f:
            timestamps = json.load(f)
    load_started = time.perf_counter()
    try:
        from rapidocr import RapidOCR
    except Exception as exc:
        raise SystemExit(f"RapidOCR 本地模块无法加载：{exc}")
    engine = RapidOCR()
    engine_load_ms = round((time.perf_counter() - load_started) * 1000)
    items = []
    previous_signature = None
    previous_items = []
    duplicate_frames_skipped = 0
    skipped_frame_indices = []
    crop_ms = 0
    dedup_ms = 0
    inference_ms = 0
    try:
        import cv2
    except Exception as exc:
        raise SystemExit(f"OpenCV 本地模块无法加载：{exc}")
    for i, path in enumerate(args.frames):
        try:
            crop_started = time.perf_counter()
            image = cv2.imread(path)
            if image is None:
                raise ValueError("image could not be read")
            height = image.shape[0]
            width = image.shape[1]
            crop_top = 0
            if args.region == "lower_third":
                crop_top = (height * 2) // 3
                image = image[crop_top:, :]
            elif args.region == "lower_half":
                crop_top = height // 2
                image = image[crop_top:, :]
            crop_ms += round((time.perf_counter() - crop_started) * 1000)

            dedup_started = time.perf_counter()
            signature = cv2.cvtColor(cv2.resize(image, (128, 128), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2GRAY)
            duplicate = False
            if previous_signature is not None:
                thresholded = cv2.threshold(cv2.absdiff(previous_signature, signature), 32, 255, cv2.THRESH_BINARY)[1]
                changed_ratio = cv2.countNonZero(thresholded) / (signature.shape[0] * signature.shape[1])
                # Conservative threshold protects small or brief text changes from being discarded.
                duplicate = changed_ratio <= 0.00005
            dedup_ms += round((time.perf_counter() - dedup_started) * 1000)

            exact_time = i < len(timestamps)
            timestamp = int(timestamps[i]) if exact_time else round(i * 1000 / args.fps)
            if duplicate:
                duplicate_frames_skipped += 1
                skipped_frame_indices.append(i + 1)
                frame_items = previous_items
            else:
                inference_started = time.perf_counter()
                result = engine(image)
                inference_ms += round((time.perf_counter() - inference_started) * 1000)
                texts = getattr(result, "txts", None) or []
                scores = getattr(result, "scores", None) or []
                boxes = getattr(result, "boxes", None)
                if boxes is None:
                    boxes = []
                frame_items = []
                for j, text in enumerate(texts):
                    text = str(text).strip()
                    if not text:
                        continue
                    score = float(scores[j]) if j < len(scores) and scores[j] is not None else None
                    box = None
                    if j < len(boxes) and boxes[j] is not None:
                        points = boxes[j].tolist() if hasattr(boxes[j], "tolist") else boxes[j]
                        points = [point for point in points if isinstance(point, (list, tuple)) and len(point) >= 2]
                        if points:
                            xs = [float(point[0]) for point in points]
                            ys = [float(point[1]) + crop_top for point in points]
                            box = {"x": max(0.0, min(xs) / width), "y": max(0.0, min(ys) / height),
                                   "width": max(0.0, (max(xs) - min(xs)) / width),
                                   "height": max(0.0, (max(ys) - min(ys)) / height)}
                    frame_items.append({"text": text, "confidence": score, "box": box})
                previous_signature = signature
                previous_items = frame_items
            for found in frame_items:
                items.append({"timestampMs": timestamp, "timeEstimated": not exact_time,
                              "sourceFrameIndex": i + 1, "text": found["text"], "confidence": found["confidence"],
                              "box": found.get("box")})
        except Exception as exc:
            print(f"OCR frame failed ({path}): {exc}", file=sys.stderr)
    with open(args.output, "w", encoding="utf-8") as f:
        json.dump({"items": items, "stats": {"inputFrames": len(args.frames),
                  "ocrFrames": len(args.frames) - duplicate_frames_skipped,
                  "duplicateFramesSkipped": duplicate_frames_skipped,
                  "skippedFrameIndices": skipped_frame_indices,
                  "cropMs": crop_ms, "dedupMs": dedup_ms,
                  "inferenceMs": inference_ms, "engineLoadMs": engine_load_ms,
                  "region": args.region}}, f, ensure_ascii=False)


if __name__ == "__main__":
    main()
