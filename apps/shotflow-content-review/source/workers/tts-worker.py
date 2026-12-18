"""Offline MeloTTS adapter used by the local Java service."""
from __future__ import annotations
import argparse
import hashlib
import json
import os
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent
os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["TRANSFORMERS_OFFLINE"] = "1"
os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
os.environ["HF_HOME"] = str(ROOT / "cache" / "hf")
os.environ["MELO_BERT_DIR"] = str(ROOT / "models" / "bert-base-multilingual-uncased")
sys.path.insert(0, str(ROOT / "runtime"))
MODEL_DIR = ROOT / "models" / "melotts-chinese"
BERT_DIR = ROOT / "models" / "bert-base-multilingual-uncased"
CONFIG = MODEL_DIR / "config.json"
CHECKPOINT = MODEL_DIR / "checkpoint.pth"


def digest(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest().upper()


def load_manifest() -> dict:
    path = ROOT / "component-manifest.json"
    return json.loads(path.read_text(encoding="utf-8")) if path.is_file() else {}


def check() -> dict:
    manifest = load_manifest()
    files = {
        "MeloTTS checkpoint": CHECKPOINT,
        "MeloTTS config": CONFIG,
        "Multilingual BERT weights": BERT_DIR / "model.safetensors",
        "BERT config": BERT_DIR / "config.json",
        "BERT tokenizer": BERT_DIR / "tokenizer.json",
        "BERT tokenizer config": BERT_DIR / "tokenizer_config.json",
        "BERT vocabulary": BERT_DIR / "vocab.txt",
    }
    checked = []
    expected = {item.get("path"): item for item in manifest.get("files", [])}
    for name, path in files.items():
        item = expected.get(path.relative_to(ROOT).as_posix())
        if not path.is_file() or not item:
            return {"ok": False, "message": f"{name} 缺少模型文件或清单记录。", "files": checked}
        actual = digest(path)
        checked.append({"name": name, "sizeBytes": path.stat().st_size,
                        "sha256Matched": actual == item.get("sha256"), "sha256": actual})
        if actual != item.get("sha256"):
            return {"ok": False, "message": f"{name} 的 SHA256 与本机清单不一致。", "files": checked}
    try:
        import torch
        from melo.api import TTS  # noqa: F401
        return {"ok": True, "message": f"离线依赖可导入；PyTorch {torch.__version__}，使用 CPU 模式。", "files": checked}
    except Exception as exc:
        return {"ok": False, "message": f"本机依赖导入失败：{type(exc).__name__}: {exc}", "files": checked}


def synthesize(request_path: Path) -> dict:
    request = json.loads(request_path.read_text(encoding="utf-8"))
    text = str(request.get("text", "")).strip()
    output = Path(str(request.get("output", ""))).resolve()
    if not text or len(text) > 500:
        raise ValueError("替代配音文本长度需为 1 到 500 个字符。")
    if not output.parent.is_dir():
        raise ValueError("输出目录不存在。")
    started = time.perf_counter()
    import torch
    import soundfile as sf
    from melo.api import TTS
    torch.set_num_threads(min(4, os.cpu_count() or 1))
    tts = TTS(language="ZH", device="cpu", use_hf=False,
              config_path=str(CONFIG), ckpt_path=str(CHECKPOINT))
    speakers = tts.hps.data.spk2id
    if "ZH" not in speakers:
        raise RuntimeError("中文模型未提供默认 ZH 音色。")
    tts.tts_to_file(text, speakers["ZH"], str(output), speed=1.0, quiet=True)
    info = sf.info(str(output))
    if info.frames <= 0 or info.samplerate <= 0:
        raise RuntimeError("模型没有生成有效音频。")
    return {"ok": True, "durationMs": round(info.duration * 1000),
            "sampleRate": info.samplerate,
            "elapsedMs": round((time.perf_counter() - started) * 1000),
            "voice": "MeloTTS ZH 默认通用合成音色",
            "containsAiGeneratedVoice": True}


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--request", type=Path)
    args = parser.parse_args()
    try:
        result = check() if args.check else synthesize(args.request) if args.request else {
            "ok": False, "message": "请指定 --check 或 --request。"}
        print(json.dumps(result, ensure_ascii=False))
        return 0 if result.get("ok") else 2
    except Exception as exc:
        print(json.dumps({"ok": False, "message": f"{type(exc).__name__}: {exc}"}, ensure_ascii=False))
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
