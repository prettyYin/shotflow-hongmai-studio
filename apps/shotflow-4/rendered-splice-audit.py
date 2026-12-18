"""Compare decoded original-mode output frames with the sources in its render record."""

import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess
import tempfile
from time import monotonic
from urllib.request import urlopen

import numpy as np

FPS = 30
SAMPLE_WIDTH, SAMPLE_HEIGHT = 72, 128
SEAM_FRAMES = 7


def command(tool, *args):
    bin_dir = Path(__file__).resolve().parent / "bin"
    bundled = bin_dir / (tool + (".exe" if os.name == "nt" else ""))
    full = Path("/opt/homebrew/opt/ffmpeg-full/bin") / tool
    default = bundled if bundled.is_file() else full if full.is_file() else tool
    return subprocess.check_output((os.environ.get(tool.upper() + "_BIN", default), *args))


def frames(file, filters, start=None, count=None):
    seek = [] if start is None else ["-ss", str(start)]
    limit = [] if count is None else ["-frames:v", str(count)]
    pixels = command(
        "ffmpeg", "-nostdin", "-v", "error", "-threads", "2", "-filter_threads", "1",
        *seek, "-i", file, "-map", "0:v:0", "-vf", filters, *limit,
        "-an", "-pix_fmt", "gray", "-threads", "1", "-f", "rawvideo", "pipe:1",
    )
    return np.frombuffer(pixels, dtype=np.uint8).reshape(-1, SAMPLE_HEIGHT, SAMPLE_WIDTH)


def source_runs(timeline):
    runs = []
    for part in timeline:
        start, end = (round(part[key] * FPS) for key in ("start", "end"))
        source = part.get("sourceId")
        source_start = part["sourceStart"]
        if end <= start or start != (runs[-1]["end"] if runs else 0):
            raise ValueError(f"Render record has an invalid interval at {start / FPS:.3f}s")
        if (
            runs and source == runs[-1]["source"]
            and abs(source_start - runs[-1]["source_start"] - (start - runs[-1]["start"]) / FPS) < .001
        ):
            runs[-1]["end"] = end
            runs[-1]["subtitles"].extend(part.get("subtitles", []))
        else:
            runs.append(dict(start=start, end=end, source=source, source_start=source_start,
                             subtitles=list(part.get("subtitles", []))))
    return runs


def compare(actual, expected, cues, offset):
    difference = np.abs(actual.astype(np.int16) - expected.astype(np.int16))
    allowed = np.ones((len(difference), SAMPLE_HEIGHT), dtype=bool)
    for cue in cues:
        # ASS text is generated over the replacement. Ignore its narrow row band only.
        center = cue["style"]["y"]
        padding = max(.02, cue["style"]["size"] * .9)
        first = max(0, int((center - padding) * SAMPLE_HEIGHT))
        last = min(SAMPLE_HEIGHT, int((center + padding) * SAMPLE_HEIGHT) + 1)
        a = max(0, int(cue["start"] * FPS) - offset - 1)
        b = min(len(difference), round(cue["end"] * FPS) - offset + 1)
        allowed[a:b, first:last] = False
    difference *= allowed[:, :, None]
    tiles = difference.reshape(-1, 8, 16, 6, 12).sum(axis=(2, 4))
    area = allowed.reshape(-1, 8, 16).sum(axis=2) * 12
    local = np.where(area[:, :, None] >= 96, tiles / np.maximum(area[:, :, None], 1), 0).max(axis=(1, 2))
    full = difference.sum(axis=(1, 2)) / (allowed.sum(axis=1) * SAMPLE_WIDTH)
    return full, local


def audio_hash(file):
    return command("ffmpeg", "-nostdin", "-v", "error", "-i", file, "-map", "0:a:0",
                   "-c:a", "copy", "-f", "hash", "-hash", "sha256", "pipe:1")


def verify_switched_audio(manifest, output, benchmark, available, audio_reference):
    """Compare the actual AAC with the intended single source of each interval."""
    switched = [p for p in manifest["timeline"] if p.get("audioSource") == "creator"]
    audio_tracks = command("ffprobe", "-v", "error", "-select_streams", "a",
                           "-show_entries", "stream=index", "-of", "csv=p=0", output)
    if len(audio_tracks.strip().splitlines()) != 1:
        raise ValueError("输出必须有且仅有一路音轨")
    if not switched:
        if audio_reference or manifest.get("switchedAudioHash") or not manifest.get("originalAudio", True):
            raise ValueError("音源和出镜区间记录不一致")
        return False, 0
    if (manifest.get("audioMode") != "exclusive-creator-source" or manifest.get("originalAudio")
            or not manifest.get("switchedAudioHash")
            or audio_hash(output).decode().strip() != manifest["switchedAudioHash"]):
        raise ValueError("出镜原声音轨与区间记录不一致")
    # A payload hash alone cannot detect a mistaken mix in the reference track.
    # Reconstruct the expected PCM from the video sources, independently of muxing.
    def pcm(file, start=None, count=None, extra=""):
        seek = [] if start is None else ["-ss", str(start)]
        filt = [] if not count else ["-af", f"aresample=48000:async=1:first_pts=0,apad=whole_len={count},atrim=end_sample={count}{extra}"]
        out = command("ffmpeg", "-nostdin", "-v", "error", *seek, "-i", file, "-map", "0:a:0",
                      *filt, "-ar", "48000", "-ac", "2", "-f", "s16le", "pipe:1")
        return np.frombuffer(out, dtype="<i2").reshape(-1, 2)
    samples = pcm(output)
    ranges = []
    ref_cursor = 0
    shifted = bool(manifest.get("creatorSwaps"))
    for p in manifest["timeline"]:
        start, end = round(p["start"] * FPS), round(p["end"] * FPS)
        creator = p.get("audioSource") == "creator"
        ref_start = p.get("refStart", start)
        ref_end = p.get("refEnd", end)
        if ref_start != ref_cursor or ref_end <= ref_start or (not creator and end - start != ref_end - ref_start):
            raise ValueError("原声时间映射不连续")
        ref_cursor = ref_end
        gain = 0
        if creator and shifted:
            gain = p["evidence"]["creator"]["gainDb"]
            if not -6 <= gain <= 6 or p["evidence"]["creator"]["frames"] != end - start:
                raise ValueError("出镜原声音量或长度异常")
        if creator and (p.get("sourceStart") != 0 or p.get("sourceId") not in available):
            raise ValueError("出镜原声必须从完整片段开始")
        if not creator and ranges and not ranges[-1][2]:
            ranges[-1][1] = end
        else:
            ranges.append([start, end, p["sourceId"] if creator else None, ref_start, gain])
    for index, (start, end, asset, ref_start, gain) in enumerate(ranges):
        a, b = start * 1600, end * 1600
        source = available[asset] if asset else benchmark
        extra = f",volume={gain}dB" if gain else ""
        if shifted and index:
            extra += ",afade=t=in:ss=0:ns=240"
        if shifted and index < len(ranges) - 1:
            extra += f",afade=t=out:ss={b-a-240}:ns=240"
        expected = pcm(source, 0 if asset else ref_start / FPS, b - a, extra)
        if len(samples[a:b]) != len(expected) or len(expected) != b - a:
            raise ValueError("出镜音轨长度不匹配")
        # Allow AAC coding noise. Check short blocks, so an overlapped voice in
        # one phrase cannot disappear into the energy of a long music track.
        def blocks(x):
            return x.astype(np.float32).reshape(-1, 8, 2).mean(axis=1).reshape(-1, 200, 2)
        ref, actual = blocks(expected), blocks(samples[a:b])
        power = np.mean(ref ** 2, axis=(1, 2))
        bad = np.mean((ref - actual) ** 2, axis=(1, 2)) > 64 ** 2 + .08 * power
        if np.any(bad[:-1] & bad[1:]) or np.count_nonzero(bad) > max(1, len(bad) * .05):
            raise ValueError(f"在 {start / FPS:.3f} 秒处音轨与预期单路音源不符")
    return True, len(switched)


def expected_frames(file, run, fit, task):
    """Only expected frames can be reused. Each export is always decoded anew."""
    start, count = run["start"], run["end"] - run["start"]
    scripts = task.get("subtitleScripts")
    script = (scripts or {}).get(str(start))
    if scripts is not None and bool(run["subtitles"]) != bool(script):
        raise ValueError(f"Missing or unexpected subtitle script at frame {start}")
    cache = task.get("auditCache")
    if cache:
        stat = Path(file).stat()
        key = (str(file), stat.st_size, stat.st_mtime_ns, stat.st_ino, run["source_start"],
               count, fit, script, task.get("fontsDir"))
        dest = Path(cache) / (sha256(repr(key).encode()).hexdigest() + ".gray")
        if dest.is_file() and dest.stat().st_size == count * SAMPLE_WIDTH * SAMPLE_HEIGHT:
            return np.memmap(dest, dtype=np.uint8, mode="r", shape=(count, SAMPLE_HEIGHT, SAMPLE_WIDTH)), True
    def quote(value):
        return str(value).replace("\\", "/").replace(":", "\\:").replace("'", "'\\\\''")
    if script:
        with tempfile.TemporaryDirectory(prefix="shotflow-check-") as folder:
            path = Path(folder) / "expected.ass"
            path.write_text(script, encoding="utf-8")
            overlay = f"ass=filename='{quote(path)}':fontsdir='{quote(task['fontsDir'])}'"
            before, scale = fit.rsplit(",scale=", 1)
            expected = frames(file, f"{before},{overlay},scale={scale}", run["source_start"], count)
    else:
        expected = frames(file, fit, run["source_start"], count)
    if len(expected) != count:
        raise ValueError(f"Source frame count differs at {start / FPS:.3f}s")
    if cache:
        dest.parent.mkdir(exist_ok=True, parents=True)
        with tempfile.NamedTemporaryFile(dir=dest.parent, delete=False) as tmp:
            tmp.write(expected)
        os.replace(tmp.name, dest)
    return expected, False


def audit(task, benchmark, assets, audio_reference=None):
    started = monotonic()
    with Path(task["manifest"]).open() as record:
        manifest = json.load(record)
    runs = source_runs(manifest["timeline"])
    output = task["output"]
    width, height = map(int, command(
        "ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
        "stream=width,height", "-of", "csv=p=0:s=x", output,
    ).decode().strip().split("x"))
    sample_filter = f"scale={SAMPLE_WIDTH}:{SAMPLE_HEIGHT}:flags=area"
    fit = (f"scale={width}:{height}:force_original_aspect_ratio=decrease,"
           f"pad={width}:{height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps={FPS},{sample_filter}")
    available = {asset["id"]: asset["path"] for asset in assets}
    with ThreadPoolExecutor(max_workers=3) as pool:
        rendered = pool.submit(frames, output, sample_filter)
        audio = pool.submit(audio_hash, audio_reference or benchmark) if audio_reference or not manifest.get("switchedAudioHash") else None
        # Overlap independent reference decoding with the actual export.
        expected_runs = [pool.submit(expected_frames,
                         available[run["source"]] if run["source"] else benchmark,
                         run, fit, task) for run in runs]
        actual = rendered.result()
        if len(actual) != runs[-1]["end"]:
            raise ValueError(f"Decoded frame count {len(actual)} differs from {runs[-1]['end']}")
        timestamps = command(
            "ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
            "packet=pts_time", "-of", "default=nw=1:nk=1", output,
        ).decode().split()
        cadence = (
            len(timestamps) == len(actual)
            and np.max(np.abs(np.sort(np.array(timestamps, dtype=float)) - np.arange(len(actual)) / FPS)) < .002
        )

        suspect = []
        cache_hits = 0
        worst_full = worst_local = 0
        for run, future in zip(runs, expected_runs):
            start, end = run["start"], run["end"]
            expected, hit = future.result()
            cache_hits += hit
            # Old offline audits have no ASS project. Only those require
            # masking the subtitle strip to compare with a clean source.
            masked = run["subtitles"] if task.get("subtitleScripts") is None else []
            full, local = compare(actual[start:end], expected, masked, start)
            worst_full = max(worst_full, float(full.max()))
            worst_local = max(worst_local, float(local.max()))
            for index in np.flatnonzero((full > 7) | (local > 23)):
                suspect.append({
                    "frame": start + int(index), "seconds": round((start + index) / FPS, 3),
                    "near_splice": (start > 0 and index < SEAM_FRAMES)
                    or (end < len(actual) and len(full) - index <= SEAM_FRAMES),
                    "source": run["source"] or "original",
                    "mean_luma_error": round(float(full[index]), 2),
                    "tile_luma_error": round(float(local[index]), 2),
                })
        expected_audio = audio.result().strip() if audio else manifest["switchedAudioHash"].encode()
        same_audio = expected_audio == audio_hash(output).strip()

    exclusive, creators = verify_switched_audio(manifest, output, benchmark, available, audio_reference)
    return {
        "output": output, "frames": len(actual), "fps": FPS, "cadence_ok": bool(cadence),
        "audit_seconds": round(monotonic() - started, 1),
        "reference_reuse": cache_hits,
        "subtitle_overlay_checks": len(task.get("subtitleScripts") or {}),
        "audio_payload_unchanged": same_audio, "splices": len(runs) - 1,
        "exclusive_audio_verified": exclusive and same_audio, "creator_intervals": creators,
        "replacement_runs": sum(bool(run["source"]) for run in runs),
        "visual_change": manifest["visualChange"], "max_luma_error": round(worst_full, 2),
        "max_tile_luma_error": round(worst_local, 2), "suspect_frames": suspect,
        "fallbacks": Counter(part["fallback"] for part in manifest["timeline"] if part.get("fallback")),
    }


def self_test():
    expected = np.full((10, SAMPLE_HEIGHT, SAMPLE_WIDTH), 80, dtype=np.uint8)
    actual = expected.copy()
    actual[3] = 160  # One wrong image in place of a correctly timed frame.
    actual[5, 16:32, 24:48] = 160  # Old pixels left under an otherwise correct replacement.
    cue = {"start": .2, "end": .3, "style": {"y": .8, "size": .04}}
    actual[7, 100:105] = 255  # Fresh subtitle in the expected subtitle band.
    full, local = compare(actual, expected, [cue], 0)
    assert list(np.flatnonzero((full > 7) | (local > 23))) == [3, 5]
    print("PASS: single wrong frame and residual picture detected, expected subtitle ignored")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", default="http://127.0.0.1:3260")
    parser.add_argument("--job", help="Completed render job ID. Defaults to latest original-mode output.")
    parser.add_argument("--self-test", action="store_true")
    parser.add_argument("--input", type=Path, help="Local JSON render context for export validation")
    args = parser.parse_args()
    if args.self_test:
        self_test()
        return 0
    if args.input:
        with args.input.open() as context:
            params = json.load(context)
        print(json.dumps(audit(**params), ensure_ascii=False))
        return 0
    with urlopen(args.url.rstrip("/") + "/api/status") as response:
        status = json.load(response)
    if args.job:
        job = next(job for job in status["jobs"] if job["id"] == args.job)
        tasks = job["result"]["tasks"]
    else:
        tasks = [next(task for task in status["tasks"] if task.get("productionMode") == "original")]
    assets = status["assets"] + status.get("creatorAssets", [])
    reports = [audit(task, status["benchmark"]["path"], assets) for task in tasks]
    print(json.dumps(reports, ensure_ascii=False, indent=2))
    return int(any(r["suspect_frames"] or not r["cadence_ok"] or not r["audio_payload_unchanged"]
                   for r in reports))


if __name__ == "__main__":
    raise SystemExit(main())
