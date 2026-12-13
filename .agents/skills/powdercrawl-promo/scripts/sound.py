"""添付動画の環境音だけを編集し、ロゴ区間には無音を入れる。"""

import re
import subprocess


RATE = 48000
SAMPLES_PER_FRAME = RATE // 30
END_FRAMES = 104
STEREO_BYTES = 2 * 4  # 32-bit float


def _gain(report, max_gain):
    """小さな背景ノイズの増幅を抑えながら、録画機材による音量差を調整する。"""
    summary = report.decode(errors="replace").rsplit("Summary:", 1)[-1]
    loudness = re.search(r"I:\s+(-?[\d.]+|-inf) LUFS", summary)
    if not loudness:
        raise RuntimeError("FFmpeg で音量を測定できませんでした。")
    level = float(loudness[1])
    return 0 if level <= -70 else min(max_gain, -33.0 - level)


def build_audio(ffmpeg, clips, output, mute=False):
    """(パス, 開始秒, フレーム数, 音声の有無) の列から 48 kHz ステレオ WAV を作る。"""
    cmd = [ffmpeg, "-nostdin", "-hide_banner", "-nostats"]
    pcm_input = cmd + ["-f", "f32le", "-ar", str(RATE), "-ac", "2", "-i", "pipe:0"]
    mix = bytearray()
    for i, (path, start, frames, has_audio) in enumerate(clips):
        samples = frames * SAMPLES_PER_FRAME
        length = samples * STEREO_BYTES
        if mute or not has_audio:
            mix.extend(bytes(length))
            continue
        fade_in = min(samples // 2, 4800 if i == 0 else 720)
        fade_out = min(samples // 2, 19200 if i == len(clips) - 1 else 720)
        filters = (
            f"aresample={RATE},aformat=sample_fmts=fltp:channel_layouts=stereo,"
            "highpass=f=150,bass=f=340:g=-4,lowpass=f=13500,"
            f"afade=t=in:ns={fade_in},afade=t=out:ss={samples - fade_out}:ns={fade_out},"
            "ebur128"
        )
        result = subprocess.run(
            cmd + ["-ss", str(start), "-t", str(frames / 30),
                   "-i", path, "-map", "0:a:0", "-af", filters, "-f", "f32le", "-"],
            check=True, capture_output=True,
        )
        gain = _gain(result.stderr, 18)
        adjusted = subprocess.run(
            pcm_input + ["-v", "error", "-af", f"volume={gain:.3f}dB", "-f", "f32le", "-"],
            input=result.stdout, stdout=subprocess.PIPE, check=True,
        )
        # 音声が映像より短くても、次のカットが始まる時刻を変えない。
        mix.extend(adjusted.stdout[:length].ljust(length, b"\0"))
    mix.extend(bytes(END_FRAMES * SAMPLES_PER_FRAME * STEREO_BYTES))
    measured = subprocess.run(
        pcm_input + ["-af", "ebur128", "-f", "null", "-"],
        input=mix, stderr=subprocess.PIPE, check=True,
    )
    gain = _gain(measured.stderr, 2)
    # 4 倍のサンプリング周波数で突発音を抑え、AAC 圧縮に備えて約 -18 dBTP に制限。
    master = (
        f"volume={gain:.3f}dB,aresample=192000,"
        f"alimiter=limit=0.122:attack=4:release=80:level=false:latency=true,aresample={RATE}"
    )
    subprocess.run(
        pcm_input + ["-v", "error", "-af", master, "-c:a", "pcm_s16le", "-y", output],
        input=mix, check=True,
    )
