"""Synthesize one edited sentence with the bundled Windows CPU model."""

import os
import sys
import wave
from pathlib import Path

runtime = Path(__file__).resolve().parents[2] / "runtime"
libs = runtime / "zipvoice-libs"
sys.path.insert(0, str(libs))
dll_dirs = [os.add_dll_directory(str(p)) for p in libs.glob("*/lib") if p.is_dir()]
import sherpa_onnx
import numpy as np

model = runtime / "sherpa-onnx-zipvoice-distill-int8-zh-en-emilia"
reference, transcript, sentence, output = sys.argv[1:]
with wave.open(reference, "rb") as stream:
    if stream.getsampwidth() != 2 or stream.getnchannels() != 1:
        raise ValueError("Reference must be mono PCM16")
    config = sherpa_onnx.GenerationConfig()
    config.reference_sample_rate = stream.getframerate()
    config.reference_audio = (np.frombuffer(stream.readframes(stream.getnframes()), dtype="<i2").astype(np.float32) / 32768).tolist()
config.reference_text = transcript
voice = sherpa_onnx.OfflineTtsZipvoiceModelConfig(
    tokens=str(model / "tokens.txt"), lexicon=str(model / "lexicon.txt"),
    encoder=str(model / "encoder.int8.onnx"), decoder=str(model / "decoder.int8.onnx"),
    vocoder=str(runtime / "zipvoice-vocos.onnx"))
engine = sherpa_onnx.OfflineTts(sherpa_onnx.OfflineTtsConfig(
    model=sherpa_onnx.OfflineTtsModelConfig(zipvoice=voice,num_threads=4)))
audio = engine.generate(sentence, config)
samples = np.asarray(audio.samples)
if samples.size == 0 or not np.isfinite(samples).all() or np.abs(samples).max() < 0.001:
    raise RuntimeError("Clone produced empty audio")
with wave.open(output, "wb") as stream:
    stream.setparams((1,2,audio.sample_rate,0,"NONE","not compressed"))
    stream.writeframes((np.clip(samples,-1,1)*32767).astype("<i2").tobytes())
