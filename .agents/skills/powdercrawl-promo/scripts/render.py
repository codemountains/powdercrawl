#!/usr/bin/env python3
"""Render a Powdercrawl short from user-selected local video excerpts."""
import argparse
import datetime
from fractions import Fraction
import json
import math
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

sys.dont_write_bytecode = True
from sound import END_FRAMES, build_audio

ASSETS = Path(__file__).resolve().parents[1] / "assets"
FPS = 30
ENCODE = [
    "-an", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "17",
    "-preset", "medium", "-g", "60", "-bf", "2", "-profile:v", "high",
    "-maxrate", "16M", "-bufsize", "28M", "-r", "30",
    "-colorspace", "bt709", "-color_trc", "bt709", "-color_primaries", "bt709",
    "-video_track_timescale", "30000", "-map_metadata", "-1",
]


def tool(name):
    path = shutil.which(name)
    if path:
        return path
    for folder in [Path("/opt/homebrew/bin"), Path("/usr/local/bin")]:
        if (folder / name).is_file():
            return str(folder / name)
    candidates = sorted(Path("/nix/store").glob(f"*-ffmpeg-*-bin/bin/{name}"))
    if candidates:
        return str(candidates[-1])
    raise ValueError(f"{name} が見つかりません。FFmpeg (libx264 含む) を用意してください。")


def run(*args):
    subprocess.run([FFMPEG, "-hide_banner", "-nostdin", "-v", "error", "-n", *args], check=True)


def inspect(path):
    if not path.is_file():
        raise ValueError(f"動画が見つかりません: {path}")
    info = json.loads(subprocess.check_output([
        FFPROBE, "-v", "error", "-show_streams", "-show_format", "-of", "json", path
    ]))
    streams = info["streams"]
    video = next((s for s in streams if s["codec_type"] == "video"
                  and not s.get("disposition", {}).get("attached_pic")), None)
    if not video:
        raise ValueError(f"映像トラックがありません: {path}")
    duration = float(video.get("duration") or info["format"].get("duration", 0))
    return video, duration, any(s["codec_type"] == "audio" for s in streams)


def dimensions(spec):
    pair = re.fullmatch(r"(\d+(?:\.\d+)?)[:xX×：/](\d+(?:\.\d+)?)", spec.strip())
    if not pair or min(map(Fraction, pair.groups())) <= 0:
        raise ValueError(f"比率は 9:16 や 4:5 のように指定してください: {spec}")
    ratio = Fraction(pair[1]) / Fraction(pair[2])
    a, b = ratio.numerator, ratio.denominator
    # Use even multiples for exact ratios, with Full HD as the usual envelope.
    unit = min(1080 / min(a, b), 1920 / max(a, b))
    if unit < 2:
        unit = 2
    k = int(unit // 2) * 2
    if min(k*a, k*b) < 32 or max(k*a, k*b) > 4096:
        raise ValueError(f"指定比率を一般的な動画サイズで正確に表せません: {spec}")
    return f"{a}x{b}", a*k, b*k


def sheet(source, output):
    video, duration, audio = inspect(source)
    if duration <= 0:
        raise ValueError(f"動画の長さを取得できません: {source}")
    # Center each sample in its interval. Keep the actual display orientation.
    run("-i", source, "-map", f"0:{video['index']}", "-an", "-vf",
        f"fps=12/{duration},scale=320:280:force_original_aspect_ratio=decrease,"
        "pad=320:280:(ow-iw)/2:(oh-ih)/2:color=0x15252a,tile=4x3",
        "-frames:v", "1", "-q:v", "2", "-update", "1", output)
    times = [round((i + .5) * duration / 12, 2) for i in range(12)]
    print(f"{source}  {duration:.3f}s  audio={audio}\n{output}\n目安の秒数 (左上から横順) {times}")


def track(values, frames):
    """Interpolate normalized focus points at equal intervals."""
    expr = str(values[-1])
    for i in reversed(range(len(values) - 1)):
        t = f"clip(n*{len(values)-1}/{max(1, frames-1)}-{i},0,1)"
        expr = f"if(lt({t},1),{values[i]}+({values[i+1]-values[i]})*{t},{expr})"
    return expr


def framing(points, frames, w, h):
    xs, ys = zip(*points)
    x = f"clip(iw*({track(xs, frames)})-ow/2,0,iw-ow)"
    y = f"clip(ih*({track(ys, frames)})-oh/2,0,ih-oh)"
    return (f"scale={w}:{h}:force_original_aspect_ratio=increase:force_divisible_by=2:"
            f"out_color_matrix=bt709:flags=lanczos,crop={w}:{h}:x='{x}':y='{y}',setsar=1")


def add_titles(args, filters, idx, w, h, switch, total, positions):
    size = min(w * .098, h * .111)
    if not positions:
        positions = (.409, .409) if w < h else (.172, .322)
    for i, name in enumerate(["mist.png", "find-your-next.png", "powder-day.mkv"]):
        if i < 2:
            args.extend(["-loop", "1", "-framerate", "30"])
        args.extend(["-i", ASSETS / name])
    filters.append(f"[{idx}:v]split=2[veil0][veil1]")
    base = "live"
    for j, (begin, length) in enumerate([(0, switch), (switch, total - switch)]):
        if j:
            length = min(74, length - min(28, length // 4))
        rise = min(9, max(1, length // 4))
        fades = f"fade=in:s=0:n={rise}:alpha=1"
        if j and length >= 4:
            fades += f",fade=out:s={length-rise}:n={rise}:alpha=1"
        for label, source, scale in [
            ("mist", f"veil{j}", str(round(size * (19 if not j else 16)))),
            ("copy", f"{idx+1+j}:v", f"iw*{size/144}"),
        ]:
            alpha = "colorchannelmixer=aa=0.58," if label == "mist" and j else ""
            layer = f"{label}{j}"
            filters.append(
                f"[{source}]fps=30,trim=end_frame={length},format=rgba,{alpha}{fades},"
                f"scale='trunc(({scale})/2)*2':-2:flags=lanczos:out_color_matrix=bt709,"
                f"format=yuva420p,settb=1/30,setpts=N+{begin}[{layer}]")
            pos = f"H*{positions[j]}-h/2"
            if label == "copy":
                pos += f"+13*pow(max(0,1-(n-1-{begin})/{rise}),2)"
            filters.append(f"[{base}][{layer}]overlay=x=(W-w)/2:y='{pos}':"
                           f"eof_action=pass:repeatlast=0:enable='between(n,{begin},{begin+length-1})'[{layer}out]")
            base = layer + "out"
    return base


def render_live(clips, streams, focuses, positions, w, h, output):
    args, filters = [], []
    total = sum(c[2] for c in clips)
    for i, (path, start, frames, _) in enumerate(clips):
        args.extend(["-ss", str(start), "-t", str(frames/FPS + .1), "-i", path])
        crop = framing(focuses.get(i+1, [(.5, .5)]), frames, w, h)
        # Let FFmpeg honor phone rotation before setting the crop.
        filters.append(
            f"[{i}:{streams[i]['index']}]setpts=PTS-STARTPTS,fps=30,{crop},format=yuv420p,"
            f"tpad=stop_mode=clone:stop_duration=0.2,trim=end_frame={frames},"
            f"settb=1/30,setpts=N[v{i}]")
    sources = "".join(f"[v{i}]" for i in range(len(clips)))
    filters.append(f"{sources}concat=n={len(clips)}:v=1:a=0,settb=1/30,setpts=N[live]")
    first = clips[0][2]
    switch = first if .32*total <= first <= .58*total else round(total*.44)
    switch = min(81, switch)
    out = add_titles(args, filters, len(clips), w, h, switch, total, positions)
    run(*args, "-filter_complex_threads", "4", "-filter_complex", ";".join(filters),
        "-map", f"[{out}]", "-frames:v", str(total), *ENCODE, output)


def ending(name, w, h, destination):
    plate = ASSETS / f"end-{name}.mp4"
    if plate.exists():
        shutil.copyfile(plate, destination)
        return
    # Preserve the complete wordmark and URL. Extend only the outer paper if
    # the requested frame is narrower or wider than the two original masters.
    portrait = w/h < 1.35
    plate = ASSETS / ("end-9x16.mp4" if portrait else "end-16x9.mp4")
    sw, sh = (1080, 1920) if portrait else (1920, 1080)
    scale = min(max(w/sw, h/sh), w/(.84*sw), h/(.42*sh))
    tw, th = (max(2, 2*round(d*scale/2)) for d in (sw, sh))
    pw, ph = max(0, w-tw), max(0, h-th)
    vf = [f"scale={tw}:{th}:flags=lanczos", f"crop={w-pw}:{h-ph}"]
    if pw or ph:
        left, top = (pw//4)*2, (ph//4)*2
        vf += [f"pad={w}:{h}:{left}:{top}",
               f"fillborders=left={left}:right={pw-left}:top={top}:bottom={ph-top}:mode=smear"]
    run("-i", plate, "-vf", ",".join(vf + ["setsar=1"]), *ENCODE, destination)


def render(clips, streams, focuses, options, output):
    total = sum(c[2] for c in clips)
    if total < 4:
        raise ValueError("2つのフレーズを表示するため、合計4フレーム以上の区間を選択してください。")
    sizes = dict.fromkeys(dimensions(r) for r in (options.ratio or ["9:16", "16:9"]))
    targets = [output / f"Powdercrawl-{key}.mp4" for key, _, _ in sizes]
    for target in targets:
        if target.exists():
            raise ValueError(f"同名ファイルがあります。別の --out を指定してください: {target}")
    with tempfile.TemporaryDirectory(dir=output) as temp:
        work = Path(temp)
        build_audio(FFMPEG, clips, work / "audio.wav", mute=options.mute)
        for (key, w, h), target in zip(sizes, targets):
            folder = work / key
            folder.mkdir()
            render_live(clips, streams, focuses, options.title_y, w, h, folder / "live.mp4")
            ending(key, w, h, folder / "end.mp4")
            playlist = folder / "clips.txt"
            playlist.write_text(f"file live.mp4\nduration {total/FPS:.9f}\nfile end.mp4\n")
            result = work / target.name
            run("-f", "concat", "-i", playlist, "-i", work / "audio.wav",
                "-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy", "-c:a", "aac",
                "-b:a", "192k", "-ar", "48000", "-movflags", "+faststart", result)
            meta, duration, audio = inspect(result)
            if ((meta["width"], meta["height"]) != (w, h) or not audio
                    or int(meta["nb_frames"]) != total + END_FRAMES
                    or abs(duration - (total+END_FRAMES)/FPS) > .002):
                raise ValueError(f"{key} のフレーム数、尺または音声が合いません。素材の時刻を確認してください。")
        for target in targets:
            (work / target.name).rename(target)
            print(target)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--clip", nargs=3, action="append", metavar=("FILE", "IN", "OUT"),
                      help="素材と開始秒・終了秒を再生順に指定（繰り返し可）")
    mode.add_argument("--sheet", action="append", metavar="FILE", help="12コマの確認用画像を作成")
    parser.add_argument("--ratio", action="append", help="例 4:5（繰り返し可、既定は 9:16 と 16:9）")
    parser.add_argument("--focus", nargs="+", action="append", help="クリップ番号と中心座標 x,y を順に指定")
    parser.add_argument("--title-y", nargs=2, type=float, help="2つの文字の縦位置（上からの割合）")
    parser.add_argument("--mute", action="store_true", help="全区間を無音にする")
    parser.add_argument("--silence", type=int, action="append", default=[], help="指定番号のクリップのみ消音")
    parser.add_argument("--out", type=Path, default=Path("dist/promo") / datetime.datetime.now().strftime("%Y%m%d-%H%M%S-%f"))
    options = parser.parse_args()
    global FFMPEG, FFPROBE
    FFMPEG, FFPROBE = tool("ffmpeg"), tool("ffprobe")
    output = options.out.expanduser().resolve()
    if options.sheet:
        output.mkdir(parents=True, exist_ok=True)
        for idx, item in enumerate(options.sheet, 1):
            sheet(Path(item).expanduser().resolve(), output / f"sheet-{idx}.jpg")
        return
    clips, streams, focuses = [], [], {}
    for i, (item, start, stop) in enumerate(options.clip, 1):
        path = Path(item).expanduser().resolve()
        video, duration, sound = inspect(path)
        start, stop = float(start), float(stop)
        if not (math.isfinite(stop) and 0 <= start < stop and
                (not duration or stop <= duration + .04) and round((stop-start)*FPS) >= 1):
            raise ValueError(f"区間 {i} を確認してください。元の長さは {duration:.3f} 秒です。")
        clips.append((path, start, round((stop-start)*FPS), sound and i not in options.silence))
        streams.append(video)
    for spec in options.focus or []:
        points = [tuple(map(float, pair.split(","))) for pair in spec[1:]]
        if not points or not all(len(p) == 2 and all(0 <= v <= 1 for v in p) for p in points):
            raise ValueError("--focus 1 0.5,0.4 のように 0〜1 の座標を指定してください。")
        focuses[int(spec[0])] = points
    if any(not 1 <= i <= len(clips) for i in list(focuses) + options.silence):
        raise ValueError("クリップ番号は 1 から始まります。")
    if options.title_y and not all(.08 <= v <= .92 for v in options.title_y):
        raise ValueError("--title-y は各値を 0.08〜0.92 にしてください。")
    output.mkdir(parents=True, exist_ok=True)
    render(clips, streams, focuses, options, output)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, RuntimeError, subprocess.CalledProcessError) as error:
        sys.exit(f"powdercrawl-promo: {error}")
