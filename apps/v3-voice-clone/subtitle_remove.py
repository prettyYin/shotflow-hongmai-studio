#!/usr/bin/env python3
"""Detect subtitle text inside a user-approved region and inpaint only OCR boxes."""

import argparse
import json
import os
import subprocess
import sys
import tempfile

import cv2
import numpy as np
import onnxruntime as ort
from rapidocr_onnxruntime import RapidOCR


# This script is intended to run beside the desktop UI. Keep it responsive by
# lowering its scheduler priority and preventing OpenCV/ONNX from occupying all
# CPU cores on 8 GB machines.
try:
    os.nice(10)
except (AttributeError, OSError):
    pass
cv2.setNumThreads(2)


def parse_args():
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--ffmpeg", default="ffmpeg")
    parser.add_argument("--model", default="")
    parser.add_argument("--engine", choices=("telea", "lama"), default="telea")
    parser.add_argument("--start", type=float, default=0.0)
    parser.add_argument("--duration", type=float, default=0.0)
    parser.add_argument("--x", type=float, required=True)
    parser.add_argument("--y", type=float, required=True)
    parser.add_argument("--width", type=float, required=True)
    parser.add_argument("--height", type=float, required=True)
    parser.add_argument("--strength", choices=("soft", "balanced", "strong"), default="balanced")
    return parser.parse_args()


def clipped_region(frame_width, frame_height, args):
    x = max(0, min(frame_width - 2, round(frame_width * args.x / 100)))
    y = max(0, min(frame_height - 2, round(frame_height * args.y / 100)))
    width = max(8, min(frame_width - x, round(frame_width * args.width / 100)))
    height = max(8, min(frame_height - y, round(frame_height * args.height / 100)))
    return x, y, width, height


def ocr_mask(engine, roi, strength, expected_line=None):
    result, _ = engine(roi)
    mask = np.zeros(roi.shape[:2], dtype=np.uint8)
    candidates = []
    min_score = {"soft": 0.62, "balanced": 0.48, "strong": 0.34}[strength]
    padding = {"soft": 2, "balanced": 4, "strong": 7}[strength]
    for item in result or []:
        if len(item) < 3 or float(item[2]) < min_score:
            continue
        points = np.asarray(item[0], dtype=np.int32)
        if points.size < 8:
            continue
        min_x = max(0, int(points[:, 0].min()) - padding)
        max_x = min(roi.shape[1] - 1, int(points[:, 0].max()) + padding)
        min_y = max(0, int(points[:, 1].min()) - padding)
        max_y = min(roi.shape[0] - 1, int(points[:, 1].max()) + padding)
        if max_x - min_x < 5 or max_y - min_y < 5:
            continue
        candidates.append({"text": str(item[1]), "score": round(float(item[2]), 3), "box": [min_x, min_y, max_x, max_y]})
    detected = []
    if candidates:
        roi_width = roi.shape[1]
        wide = [entry for entry in candidates if entry["box"][2] - entry["box"][0] >= roi_width * 0.18]
        if wide:
            anchor = max(wide, key=lambda entry: entry["box"][2] - entry["box"][0])
            anchor_center = (anchor["box"][1] + anchor["box"][3]) / 2
            anchor_height = max(8, anchor["box"][3] - anchor["box"][1])
            detected = [
                entry for entry in candidates
                if abs((entry["box"][1] + entry["box"][3]) / 2 - anchor_center)
                <= max(anchor_height, entry["box"][3] - entry["box"][1]) * 0.72
            ]
        elif expected_line is not None:
            expected_center, expected_height = expected_line
            detected = [
                entry for entry in candidates
                if abs((entry["box"][1] + entry["box"][3]) / 2 - expected_center)
                <= max(expected_height, entry["box"][3] - entry["box"][1]) * 0.82
                and abs((entry["box"][0] + entry["box"][2]) / 2 - roi_width / 2) <= roi_width * 0.34
            ]
        # A small isolated package label is not a subtitle.  The first reliable
        # sample must be a sufficiently wide, centered line.
        if expected_line is None and detected:
            union_left = min(entry["box"][0] for entry in detected)
            union_right = max(entry["box"][2] for entry in detected)
            union_center = (union_left + union_right) / 2
            if union_right - union_left < roi_width * 0.18 or abs(union_center - roi_width / 2) > roi_width * 0.23:
                detected = []
    # OCR boxes describe the whole line, but filling that rectangle produces the
    # obvious colour block seen in earlier builds. Build a stroke mask instead:
    # keep only locally high-contrast glyph pixels inside each OCR line.
    if detected:
        gray = cv2.cvtColor(roi, cv2.COLOR_BGR2GRAY)
        local_mean = cv2.GaussianBlur(gray, (0, 0), 3.0)
        bright_delta = cv2.subtract(gray, local_mean)
        dark_delta = cv2.subtract(local_mean, gray)
        bright_limit = {"soft": 205, "balanced": 185, "strong": 160}[strength]
        contrast_limit = {"soft": 24, "balanced": 18, "strong": 12}[strength]
        bright_strokes = ((gray >= bright_limit) & (bright_delta >= contrast_limit)).astype(np.uint8) * 255
        dark_strokes = ((gray <= 135) & (dark_delta >= contrast_limit)).astype(np.uint8) * 255
        # Only accept dark outline pixels close to a bright caption fill. This
        # avoids erasing hair, product edges and facial detail in the same region.
        bright_near = cv2.dilate(bright_strokes, np.ones((11, 11), np.uint8), iterations=1)
        glyph_pixels = cv2.bitwise_or(bright_strokes, cv2.bitwise_and(dark_strokes, bright_near))
        lines = []
        for entry in sorted(detected, key=lambda value: (value["box"][1] + value["box"][3]) / 2):
            box = entry["box"]
            center_y = (box[1] + box[3]) / 2
            box_height = max(6, box[3] - box[1])
            matched = None
            for line in lines:
                if abs(center_y - line["center_y"]) <= max(box_height, line["height"]) * 0.72:
                    matched = line
                    break
            if matched is None:
                matched = {"boxes": [], "center_y": center_y, "height": box_height}
                lines.append(matched)
            matched["boxes"].append(box)
            matched["center_y"] = sum((item[1] + item[3]) / 2 for item in matched["boxes"]) / len(matched["boxes"])
            matched["height"] = max(item[3] - item[1] for item in matched["boxes"])
        for line in lines:
            line_height = max(8, int(line["height"]))
            line_left = min(item[0] for item in line["boxes"])
            line_right = max(item[2] for item in line["boxes"])
            line_top = min(item[1] for item in line["boxes"])
            line_bottom = max(item[3] for item in line["boxes"])
            horizontal_margin = int(line_height * {"soft": 0.25, "balanced": 0.4, "strong": 0.65}[strength])
            search_left = max(0, line_left - horizontal_margin)
            search_right = min(roi.shape[1], line_right + horizontal_margin)
            search_top = max(0, line_top - int(line_height * 0.35))
            search_bottom = min(roi.shape[0], line_bottom + int(line_height * 0.35))
            search = np.zeros_like(glyph_pixels)
            search[search_top:search_bottom, search_left:search_right] = glyph_pixels[search_top:search_bottom, search_left:search_right]
            mask[search > 0] = 255
        mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))
        # OCR boxes are usually fitted to the bright glyph fill and can leave the
        # outer black stroke/shadow behind.  Grow the final mask far enough to
        # include that outline; this is what prevents isolated black fragments.
        # Include the complete black outline/shadow. If this is too small,
        # Telea samples the remaining white stroke and creates a pale block.
        outline_radius = {"soft": 4, "balanced": 6, "strong": 8}[strength]
        outline_kernel = cv2.getStructuringElement(
            cv2.MORPH_ELLIPSE, (outline_radius * 2 + 1, outline_radius * 2 + 1)
        )
        if np.any(mask):
            mask = cv2.dilate(mask, outline_kernel, iterations=1)
    line_state = None
    if detected:
        line_top = min(entry["box"][1] for entry in detected)
        line_bottom = max(entry["box"][3] for entry in detected)
        line_state = ((line_top + line_bottom) / 2, max(8, line_bottom - line_top))
    return mask, detected, line_state


def warp_previous_repair(previous_raw_gray, current_raw_gray, previous_clean, previous_mask):
    """Carry an inpainted area to the next frame using backward optical flow."""
    flow = cv2.calcOpticalFlowFarneback(
        current_raw_gray, previous_raw_gray, None,
        0.5, 3, 21, 3, 5, 1.2, 0
    )
    grid_x, grid_y = np.meshgrid(
        np.arange(current_raw_gray.shape[1], dtype=np.float32),
        np.arange(current_raw_gray.shape[0], dtype=np.float32)
    )
    map_x = grid_x + flow[..., 0]
    map_y = grid_y + flow[..., 1]
    clean = cv2.remap(previous_clean, map_x, map_y, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REFLECT)
    mask = cv2.remap(previous_mask, map_x, map_y, cv2.INTER_NEAREST, borderMode=cv2.BORDER_CONSTANT)
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))
    return clean, mask


def lama_inpaint(frame, full_mask, session):
    points = cv2.findNonZero(full_mask)
    if points is None:
        return frame
    x, y, width, height = cv2.boundingRect(points)
    context = max(width, height) * 1.45
    side = max(96, int(context))
    center_x = x + width // 2
    center_y = y + height // 2
    left = max(0, center_x - side // 2)
    top = max(0, center_y - side // 2)
    right = min(frame.shape[1], left + side)
    bottom = min(frame.shape[0], top + side)
    left = max(0, right - side)
    top = max(0, bottom - side)
    crop = frame[top:bottom, left:right]
    crop_mask = full_mask[top:bottom, left:right]
    model_size = 256
    image_256 = cv2.resize(cv2.cvtColor(crop, cv2.COLOR_BGR2RGB), (model_size, model_size), interpolation=cv2.INTER_AREA).astype(np.float32) / 255.0
    mask_256 = cv2.resize(crop_mask, (model_size, model_size), interpolation=cv2.INTER_NEAREST).astype(np.float32) / 255.0
    mask_256 = np.where(mask_256 > 0.15, 1.0, 0.0).astype(np.float32)
    masked = image_256 * (1.0 - mask_256[..., None])
    tensor = np.concatenate((masked.transpose(2, 0, 1), mask_256[None, ...]), axis=0)[None, ...].astype(np.float32)
    output = session.run(None, {session.get_inputs()[0].name: tensor})[0][0]
    output = np.clip(output.transpose(1, 2, 0) * 255.0, 0, 255).astype(np.uint8)
    output = cv2.cvtColor(output, cv2.COLOR_RGB2BGR)
    output = cv2.resize(output, (crop.shape[1], crop.shape[0]), interpolation=cv2.INTER_CUBIC)
    alpha = cv2.GaussianBlur(crop_mask, (0, 0), 1.2).astype(np.float32) / 255.0
    repaired_crop = (output.astype(np.float32) * alpha[..., None] + crop.astype(np.float32) * (1.0 - alpha[..., None])).astype(np.uint8)
    repaired = frame.copy()
    repaired[top:bottom, left:right] = repaired_crop
    return repaired


def fast_inpaint(frame, full_mask, strength):
    """Repair only the detected glyph pixels using nearby real image pixels."""
    radius = {"soft": 3, "balanced": 5, "strong": 7}[strength]
    return cv2.inpaint(frame, full_mask, radius, cv2.INPAINT_TELEA)


def main():
    args = parse_args()
    capture = cv2.VideoCapture(args.input)
    if not capture.isOpened():
        raise RuntimeError("无法读取输入视频")
    fps = float(capture.get(cv2.CAP_PROP_FPS) or 25.0)
    frame_width = int(capture.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
    frame_height = int(capture.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)
    total_frames = int(capture.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
    if frame_width < 16 or frame_height < 16:
        raise RuntimeError("无法读取视频画幅")
    start_frame = max(0, min(total_frames - 1 if total_frames else 0, round(max(0, args.start) * fps)))
    capture.set(cv2.CAP_PROP_POS_FRAMES, start_frame)
    requested_frames = round(args.duration * fps) if args.duration > 0 else max(0, total_frames - start_frame)
    max_frames = max(1, requested_frames)
    region = clipped_region(frame_width, frame_height, args)
    x, y, width, height = region
    # Four OCR samples per second keep sentence changes accurate while optical
    # flow carries the clean pixels between samples.
    detect_interval = max(1, round(fps / 4.0))
    engine = RapidOCR()
    inpaint_session = None
    if args.engine == "lama":
        if not os.path.isfile(args.model):
            raise RuntimeError("找不到本地 LaMa 画面补全模型")
        session_options = ort.SessionOptions()
        session_options.intra_op_num_threads = 2
        session_options.inter_op_num_threads = 1
        session_options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
        inpaint_session = ort.InferenceSession(
            args.model,
            sess_options=session_options,
            providers=["CPUExecutionProvider"],
        )
    os.makedirs(os.path.dirname(os.path.abspath(args.output)), exist_ok=True)
    raw_fd, raw_path = tempfile.mkstemp(prefix="shotflow-subtitle-", suffix=".mp4", dir=os.path.dirname(os.path.abspath(args.output)))
    os.close(raw_fd)
    writer = cv2.VideoWriter(raw_path, cv2.VideoWriter_fourcc(*"mp4v"), fps, (frame_width, frame_height))
    if not writer.isOpened():
        raise RuntimeError("无法创建字幕消除临时视频")
    frame_index = 0
    previous_raw_gray = None
    previous_clean_roi = None
    previous_flow_mask = None
    missed_keyframes = 0
    detected_samples = []
    detected_frames = 0
    expected_line = None
    last_text_signature = ""
    try:
        while frame_index < max_frames:
            ok, frame = capture.read()
            if not ok:
                break
            roi = frame[y:y + height, x:x + width]
            current_gray = cv2.cvtColor(roi, cv2.COLOR_BGR2GRAY)
            warped_clean = None
            warped_mask = None
            if previous_raw_gray is not None and previous_clean_roi is not None and previous_flow_mask is not None:
                warped_clean, warped_mask = warp_previous_repair(
                    previous_raw_gray, current_gray, previous_clean_roi, previous_flow_mask
                )
            is_keyframe = frame_index % detect_interval == 0
            if is_keyframe:
                detected_mask, detected, detected_line = ocr_mask(engine, roi, args.strength, expected_line)
                if np.any(detected_mask):
                    expected_line = detected_line or expected_line
                    missed_keyframes = 0
                    signature = "|".join(entry["text"] for entry in detected)
                    scene_change = previous_raw_gray is not None and float(cv2.absdiff(previous_raw_gray, current_gray).mean()) > 28.0
                    # Repaint every OCR keyframe. Reusing a repair for the whole
                    # sentence is faster, but moving objects can drag a pale patch
                    # through the picture. Optical flow is only used for the few
                    # frames between these fresh repairs.
                    full_mask = np.zeros((frame_height, frame_width), dtype=np.uint8)
                    full_mask[y:y + height, x:x + width] = detected_mask
                    repaired = (lama_inpaint(frame, full_mask, inpaint_session)
                                if args.engine == "lama"
                                else fast_inpaint(frame, full_mask, args.strength))
                    previous_clean_roi = repaired[y:y + height, x:x + width].copy()
                    previous_flow_mask = detected_mask.copy()
                    last_text_signature = signature
                elif warped_mask is not None and np.any(warped_mask) and missed_keyframes < 1:
                    # One missed OCR sample must not make subtitles flash back for a
                    # few frames.  Reuse the tracked shape once, then clear it.
                    previous_clean_roi = warped_clean
                    previous_flow_mask = warped_mask
                    missed_keyframes += 1
                else:
                    previous_clean_roi = None
                    previous_flow_mask = None
                    last_text_signature = ""
                    missed_keyframes += 1
                if detected:
                    detected_frames += 1
                    if len(detected_samples) < 20:
                        detected_samples.extend(detected[: max(0, 20 - len(detected_samples))])
            elif warped_clean is not None and warped_mask is not None:
                previous_clean_roi, previous_flow_mask = warped_clean, warped_mask
            if previous_clean_roi is not None and previous_flow_mask is not None and np.any(previous_flow_mask):
                alpha = cv2.GaussianBlur(previous_flow_mask, (0, 0), 0.8).astype(np.float32) / 255.0
                clean_roi = (
                    previous_clean_roi.astype(np.float32) * alpha[..., None]
                    + roi.astype(np.float32) * (1.0 - alpha[..., None])
                ).astype(np.uint8)
                frame[y:y + height, x:x + width] = clean_roi
            previous_raw_gray = current_gray
            writer.write(frame)
            frame_index += 1
    finally:
        capture.release()
        writer.release()
    if frame_index < 1:
        raise RuntimeError("没有可处理的视频帧")
    actual_duration = frame_index / fps
    command = [
        args.ffmpeg, "-y", "-i", raw_path, "-ss", f"{max(0, args.start):.3f}", "-t", f"{actual_duration:.3f}", "-i", args.input,
        "-map", "0:v:0", "-map", "1:a?", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "20", "-c:a", "aac", "-b:a", "192k",
        "-shortest", "-movflags", "+faststart", args.output
    ]
    muxed = subprocess.run(command, capture_output=True, text=True)
    try:
        os.remove(raw_path)
    except OSError:
        pass
    if muxed.returncode != 0:
        raise RuntimeError(muxed.stderr[-1200:] or "字幕消除视频封装失败")
    print(json.dumps({
        "ok": True,
        "engine": "RapidOCR + Telea + Optical Flow" if args.engine == "telea" else "RapidOCR + LaMa + Optical Flow",
        "frames": frame_index,
        "duration": round(actual_duration, 3),
        "region": {"x": x, "y": y, "width": width, "height": height},
        "detectedFrames": detected_frames,
        "samples": detected_samples
    }, ensure_ascii=False))


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(json.dumps({"ok": False, "error": str(error)}, ensure_ascii=False), file=sys.stderr)
        sys.exit(1)
