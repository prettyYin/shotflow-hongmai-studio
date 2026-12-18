#!/usr/bin/env python3
"""一次加载本地模型，连续生成多条克隆口播。"""
import argparse
import json
from pathlib import Path

import numpy as np
from mlx_audio.audio_io import write as audio_write
from mlx_audio.tts.utils import load_model


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", required=True)
    parser.add_argument("--ref-audio", required=True)
    parser.add_argument("--ref-text", required=True)
    parser.add_argument("--jobs-json", required=True)
    args = parser.parse_args()

    jobs = json.loads(Path(args.jobs_json).read_text(encoding="utf-8"))
    if not isinstance(jobs, list) or not jobs:
        raise RuntimeError("没有可生成的批量口播任务")

    model = load_model(args.model)
    for index, job in enumerate(jobs, start=1):
        text = str(job.get("text", "")).strip()
        output = Path(str(job.get("output", "")))
        if not text or not output:
            raise RuntimeError(f"第 {index} 条批量口播参数不完整")
        output.parent.mkdir(parents=True, exist_ok=True)
        chunks = list(
            model.generate(
                text=text,
                ref_audio=args.ref_audio,
                ref_text=args.ref_text,
                lang_code="Chinese",
                verbose=False,
            )
        )
        if not chunks:
            raise RuntimeError(f"第 {index} 条口播没有生成音频")
        audio = np.concatenate(
            [np.asarray(chunk.audio, dtype=np.float32).reshape(-1) for chunk in chunks]
        )
        audio_write(str(output), audio, int(chunks[0].sample_rate), format="wav")
        print(json.dumps({"completed": index, "total": len(jobs)}, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
