#!/usr/bin/env python3
"""Remove burned-in subtitles with RapidOCR masks and temporal STTN inpainting.

The STTN network and weights are vendored from YaoFANGUK/video-subtitle-remover
(Apache-2.0).  ShotFlow keeps its existing OCR pipeline so only confirmed text
pixels are composited from the temporally reconstructed background.
"""

import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

import cv2
import numpy as np
import torch
from rapidocr_onnxruntime import RapidOCR

from subtitle_remove import clipped_region, ocr_mask


ROOT = Path(__file__).resolve().parent
VSR_ROOT = ROOT / "vendor" / "video-subtitle-remover"
sys.path.insert(0, str(VSR_ROOT))

from backend.inpaint.sttn.network_sttn import InpaintGenerator  # noqa: E402


# Subtitle repair is a background production task.  Keep CPU helpers from
# competing with the browser/UI on small machines; MPS/GPU inference is still
# used when available.
try:
    os.nice(10)
except (AttributeError, OSError):
    pass
cv2.setNumThreads(2)
torch.set_num_threads(2)
try:
    torch.set_num_interop_threads(1)
except RuntimeError:
    pass


def parse_args():
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--ffmpeg", default="ffmpeg")
    parser.add_argument("--model", required=True)
    parser.add_argument("--start", type=float, default=0.0)
    parser.add_argument("--duration", type=float, default=0.0)
    parser.add_argument("--x", type=float, required=True)
    parser.add_argument("--y", type=float, required=True)
    parser.add_argument("--width", type=float, required=True)
    parser.add_argument("--height", type=float, required=True)
    parser.add_argument("--strength", choices=("soft", "balanced", "strong"), default="balanced")
    parser.add_argument("--device", choices=("auto", "mps", "cpu"), default="auto")
    parser.add_argument("--chunk", type=int, default=4)
    return parser.parse_args()


class TemporalSTTN:
    width = 432
    height = 240
    neighbor_stride = 5
    reference_length = 10

    def __init__(self, model_path, requested_device="auto"):
        # Four-frame windows fit the target 8GB M2 and make MPS practical. CPU
        # remains the automatic path on Windows and non-Apple machines.
        if (requested_device == "mps" or requested_device == "auto") and torch.backends.mps.is_available():
            self.device = torch.device("mps")
        else:
            self.device = torch.device("cpu")
        self.model = InpaintGenerator(init_weights=False)
        state = torch.load(model_path, map_location="cpu")
        self.model.load_state_dict(state["netG"])
        self.model.eval().to(self.device)

    def reference_indices(self, neighbors, length):
        return [index for index in range(0, length, self.reference_length) if index not in neighbors]

    def reconstruct(self, crops, crop_masks):
        rgb = np.stack([
            cv2.cvtColor(cv2.resize(crop, (self.width, self.height)), cv2.COLOR_BGR2RGB)
            for crop in crops
        ])
        tensor = torch.from_numpy(rgb).permute(0, 3, 1, 2).float().div(127.5).sub(1).to(self.device)
        resized_masks = np.stack([
            cv2.resize(mask, (self.width, self.height), interpolation=cv2.INTER_NEAREST)
            for mask in crop_masks
        ])
        mask_tensor = torch.from_numpy((resized_masks > 0).astype(np.float32))[:, None].to(self.device)
        length = len(crops)
        results = [None] * length
        with torch.inference_mode():
            features = self.model.encoder(tensor * (1.0 - mask_tensor))
            _, channels, feature_h, feature_w = features.shape
            features = features.view(1, length, channels, feature_h, feature_w)
            for center in range(0, length, self.neighbor_stride):
                neighbors = list(range(max(0, center - self.neighbor_stride), min(length, center + self.neighbor_stride + 1)))
                references = self.reference_indices(neighbors, length)
                chosen = neighbors + references
                prediction = self.model.infer(features[0, chosen], mask_tensor[chosen])
                prediction = torch.tanh(self.model.decoder(prediction[:len(neighbors)]))
                prediction = prediction.add(1).div(2).clamp(0, 1)
                prediction = prediction.cpu().permute(0, 2, 3, 1).numpy()
                for local_index, frame_index in enumerate(neighbors):
                    image = (prediction[local_index] * 255).astype(np.uint8)
                    if results[frame_index] is None:
                        results[frame_index] = image
                    else:
                        results[frame_index] = (
                            results[frame_index].astype(np.float32) * 0.5
                            + image.astype(np.float32) * 0.5
                        ).astype(np.uint8)
        return [cv2.cvtColor(image, cv2.COLOR_RGB2BGR) for image in results]

    def apply(self, frames, masks, band_top, band_bottom):
        if not any(np.any(mask) for mask in masks):
            return frames
        crops = [frame[band_top:band_bottom] for frame in frames]
        crop_masks = [mask[band_top:band_bottom] for mask in masks]
        generated = self.reconstruct(crops, crop_masks)
        repaired = []
        for frame, clean_small, mask in zip(frames, generated, masks):
            if not np.any(mask):
                repaired.append(frame)
                continue
            band_height = band_bottom - band_top
            clean = cv2.resize(clean_small, (frame.shape[1], band_height), interpolation=cv2.INTER_CUBIC)
            band_mask = mask[band_top:band_bottom]
            # A soft two-pixel edge avoids a visible rectangular seam while the
            # interior stays fully replaced, including the subtitle outline.
            alpha = cv2.GaussianBlur(band_mask, (0, 0), 0.9).astype(np.float32) / 255.0
            output = frame.copy()
            original = output[band_top:band_bottom].astype(np.float32)
            output[band_top:band_bottom] = (
                clean.astype(np.float32) * alpha[..., None]
                + original * (1.0 - alpha[..., None])
            ).astype(np.uint8)
            repaired.append(output)
        return repaired


def detect_masks(frames, engine, region, strength):
    x, y, width, height = region
    masks = [np.zeros(frame.shape[:2], dtype=np.uint8) for frame in frames]
    detections = [None] * len(frames)
    samples = []
    expected_line = None
    interval = 2
    for index in range(0, len(frames), interval):
        roi = frames[index][y:y + height, x:x + width]
        local_mask, found, line_state = ocr_mask(engine, roi, strength, expected_line)
        if found:
            expected_line = line_state or expected_line
            full = masks[index]
            full[y:y + height, x:x + width] = local_mask
            detections[index] = full
            if len(samples) < 20:
                samples.extend(found[: max(0, 20 - len(samples))])
    confirmed = [index for index, mask in enumerate(detections) if mask is not None and np.any(mask)]
    for index in range(len(frames)):
        if detections[index] is not None:
            masks[index] = detections[index]
            continue
        nearest = min(confirmed, key=lambda value: abs(value - index), default=None)
        if nearest is not None and abs(nearest - index) <= interval:
            masks[index] = detections[nearest].copy()
    return masks, samples, sum(1 for mask in masks if np.any(mask))


def main():
    args = parse_args()
    model_path = Path(args.model)
    if not model_path.is_file():
        raise RuntimeError("找不到 STTN 时序补画模型")
    capture = cv2.VideoCapture(args.input)
    if not capture.isOpened():
        raise RuntimeError("无法读取输入视频")
    fps = float(capture.get(cv2.CAP_PROP_FPS) or 25.0)
    frame_width = int(capture.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
    frame_height = int(capture.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)
    total_frames = int(capture.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
    start_frame = max(0, min(max(0, total_frames - 1), round(max(0, args.start) * fps)))
    capture.set(cv2.CAP_PROP_POS_FRAMES, start_frame)
    requested = round(args.duration * fps) if args.duration > 0 else max(0, total_frames - start_frame)
    max_frames = max(1, requested)
    region = clipped_region(frame_width, frame_height, args)
    _, region_y, _, region_height = region
    context = max(12, round(region_height * 0.18))
    band_top = max(0, region_y - context)
    band_bottom = min(frame_height, region_y + region_height + context)

    engine = RapidOCR()
    temporal = TemporalSTTN(str(model_path), args.device)
    os.makedirs(os.path.dirname(os.path.abspath(args.output)), exist_ok=True)
    raw_fd, raw_path = tempfile.mkstemp(prefix="shotflow-sttn-", suffix=".mp4", dir=os.path.dirname(os.path.abspath(args.output)))
    os.close(raw_fd)
    writer = cv2.VideoWriter(raw_path, cv2.VideoWriter_fourcc(*"mp4v"), fps, (frame_width, frame_height))
    if not writer.isOpened():
        raise RuntimeError("无法创建字幕消除临时视频")

    # The target Mac has 8GB unified memory. Short overlapping windows keep the
    # transformer's quadratic temporal attention below the MPS memory ceiling.
    chunk_size = max(4, min(16, args.chunk))
    overlap = 1 if chunk_size < 8 else min(2, chunk_size // 4)
    pending = []
    frame_count = 0
    detected_frames = 0
    detected_samples = []
    try:
        while frame_count < max_frames:
            while len(pending) < chunk_size and frame_count + len(pending) < max_frames:
                ok, frame = capture.read()
                if not ok:
                    break
                pending.append(frame)
            if not pending:
                break
            final_chunk = len(pending) < chunk_size or frame_count + len(pending) >= max_frames
            masks, samples, found_count = detect_masks(pending, engine, region, args.strength)
            detected_frames += found_count
            if len(detected_samples) < 20:
                detected_samples.extend(samples[: max(0, 20 - len(detected_samples))])
            repaired = temporal.apply(pending, masks, band_top, band_bottom)
            write_count = len(repaired) if final_chunk else len(repaired) - overlap
            for frame in repaired[:write_count]:
                writer.write(frame)
            frame_count += write_count
            pending = [] if final_chunk else pending[write_count:]
            if final_chunk:
                break
    finally:
        capture.release()
        writer.release()

    if frame_count < 1:
        raise RuntimeError("没有可处理的视频帧")
    actual_duration = frame_count / fps
    command = [
        args.ffmpeg, "-y", "-i", raw_path,
        "-ss", f"{max(0, args.start):.3f}", "-t", f"{actual_duration:.3f}", "-i", args.input,
        "-map", "0:v:0", "-map", "1:a?", "-c:v", "libx264", "-preset", "veryfast", "-crf", "19",
        "-c:a", "aac", "-b:a", "192k", "-shortest", "-movflags", "+faststart", args.output,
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
        "engine": "STTN + RapidOCR",
        "device": str(temporal.device),
        "frames": frame_count,
        "duration": round(actual_duration, 3),
        "region": {"x": region[0], "y": region[1], "width": region[2], "height": region[3]},
        "detectedFrames": detected_frames,
        "samples": detected_samples,
    }, ensure_ascii=False))


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(json.dumps({"ok": False, "error": str(error)}, ensure_ascii=False), file=sys.stderr)
        sys.exit(1)
