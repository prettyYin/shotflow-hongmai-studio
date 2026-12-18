#!/usr/bin/env python3
"""本地声音克隆小工具。

只接收服务端传入的参考音频、对应文字与新文案，不上传网络。
"""
import argparse
from pathlib import Path

import numpy as np
from mlx_audio.audio_io import write as audio_write
from mlx_audio.tts.utils import load_model


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", required=True)
    parser.add_argument("--text", required=True)
    parser.add_argument("--ref-audio", required=True)
    parser.add_argument("--ref-text", required=True)
    parser.add_argument("--output", required=True)
    args = parser.parse_args()

    output = Path(args.output)
    output.parent.mkdir(parents=True, exist_ok=True)
    model = load_model(args.model)
    chunks = list(
        model.generate(
            text=args.text,
            ref_audio=args.ref_audio,
            ref_text=args.ref_text,
            lang_code="Chinese",
            verbose=False,
        )
    )
    if not chunks:
        raise RuntimeError("本地声音模型没有生成音频")
    audio = np.concatenate(
        [np.asarray(chunk.audio, dtype=np.float32).reshape(-1) for chunk in chunks]
    )
    audio_write(str(output), audio, int(chunks[0].sample_rate), format="wav")


if __name__ == "__main__":
    main()
