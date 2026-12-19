"""用本地 faster-whisper 转写目录下的音频。

云端转写被限流（40302 / 429）时的兜底。流程：ffmpeg 转 16kHz 单声道 WAV，
再用 faster-whisper 识别。用数组而不是文件路径喂给模型，可以绕开 av 解码器版本问题。

用法：
    python transcribe_dir.py --dir exports/第一章单元测试 [--model small.en] [--ffmpeg 路径]
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import wave
from pathlib import Path

AUDIO_EXT = {".mp3", ".wav", ".m4a", ".aac", ".flac", ".ogg"}


def find_ffmpeg(explicit: str) -> str:
    """找 ffmpeg：优先显式传入，其次 PATH，最后 imageio-ffmpeg 自带的二进制。"""
    if explicit:
        return explicit
    from shutil import which

    found = which("ffmpeg")
    if found:
        return found
    try:
        import imageio_ffmpeg

        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception as exc:
        raise RuntimeError("找不到 ffmpeg，请用 --ffmpeg 指定绝对路径。") from exc


def to_wav(ffmpeg: str, source: Path) -> Path:
    """转成 16kHz 单声道 WAV，已存在则复用。"""
    target = source.with_name(source.name + ".16k.wav")
    if target.exists() and target.stat().st_size > 1000 and target.stat().st_mtime >= source.stat().st_mtime:
        return target
    result = subprocess.run(
        [ffmpeg, "-y", "-i", str(source), "-ar", "16000", "-ac", "1", str(target)],
        capture_output=True,
    )
    if result.returncode != 0:
        raise RuntimeError(f"ffmpeg 转换失败: {result.stderr.decode('utf-8', 'ignore')[-200:]}")
    return target


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--dir", required=True, help="音频所在目录")
    parser.add_argument("--model", default="small.en", help="whisper 模型，默认 small.en")
    parser.add_argument("--ffmpeg", default="", help="ffmpeg 可执行文件路径")
    parser.add_argument("--model-dir", default="", help="模型下载目录")
    args = parser.parse_args()

    os.environ.setdefault("HF_ENDPOINT", "https://hf-mirror.com")

    import numpy as np
    from faster_whisper import WhisperModel

    source_dir = Path(args.dir)
    files = sorted(p for p in source_dir.iterdir() if p.suffix.lower() in AUDIO_EXT and ".16k." not in p.name)
    if not files:
        print(json.dumps({"status": "error", "detail": f"{source_dir} 里没有音频文件"}, ensure_ascii=False))
        return 1

    ffmpeg = find_ffmpeg(args.ffmpeg)
    kwargs = {"device": "cpu", "compute_type": "int8"}
    if args.model_dir:
        kwargs["download_root"] = args.model_dir
    model = WhisperModel(args.model, **kwargs)

    out: dict[str, dict] = {}
    for source in files:
        try:
            wav = to_wav(ffmpeg, source)
        except RuntimeError as exc:
            out[source.name] = {"error": str(exc)}
            continue
        with wave.open(str(wav)) as handle:
            audio = np.frombuffer(handle.readframes(handle.getnframes()), dtype=np.int16)
            audio = audio.astype(np.float32) / 32768.0
        segments, info = model.transcribe(audio, language="en", beam_size=5, vad_filter=True)
        text = " ".join(s.text.strip() for s in segments).strip()
        out[source.name] = {"duration": round(info.duration, 1), "text": text}
        print(f"\n=== {source.name} ({info.duration:.1f}s)\n{text}", file=sys.stderr)

    target = source_dir / "transcripts.json"
    target.write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({
        "status": "ok",
        "files": len(out),
        "model": args.model,
        "output": str(target),
    }, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
