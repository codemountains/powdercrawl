"""Incrementally convert Open-Meteo spatial forecasts for the weather map."""

import argparse
import gzip
import json
import sys
import time
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path

import numpy as np
from omfiles import OmFileReader

from grids import BUCKET, KIB, Downloads, Ranges, sampler


@dataclass(frozen=True)
class Source:
    name: str
    shape: tuple[int, int]
    width: int
    height: int


ICON = Source("dwd_icon_global_native", (1, 2949120), 257, 209)
# Surface, upper air. Grid nodes include both edges of 122–154°E, 20–46°N.
SOURCES = {
    "icon": (ICON, ICON),
    "ifs": (
        Source("ecmwf_ifs", (1, 6599680), 401, 326),
        Source("ecmwf_ifs025", (721, 1440), 129, 105),
    ),
    "gfs": (
        Source("ncep_gfs013", (1536, 3072), 257, 209),
        Source("ncep_gfs025", (721, 1440), 129, 105),
    ),
    "msm": (
        Source("jma_msm", (505, 481), 513, 521),
        Source("jma_msm_upper_level", (253, 241), 257, 261),
    ),
}
VARIABLES = {
    "snow": ("snowfall_water_equivalent", "mm"),
    "precipitation": ("precipitation", "mm"),
    "u": ("wind_u_component_10m", "m/s"),
    "v": ("wind_v_component_10m", "m/s"),
    "t850": ("temperature_850hPa", "°C"),
    "t700": ("temperature_700hPa", "°C"),
}
HOUR = timedelta(hours=1)


def iso(dt):
    return dt.strftime("%Y-%m-%dT%H:%M:%SZ")


def hour(text):
    dt = datetime.fromisoformat(text)
    if dt.tzinfo != UTC or dt.minute or dt.second or dt.microsecond:
        raise ValueError(f"Expected UTC hour, got {text}")
    return dt


def latest(downloads, source):
    url = f"{BUCKET}/data_spatial/{source.name}/latest.json"
    try:
        meta = downloads.get(url, 512 * KIB).json()
        run = hour(meta["reference_time"])
        times = list(map(hour, meta["valid_times"]))
        if not meta["completed"] or times != sorted(set(times)) or times[0] != run:
            raise ValueError("Incomplete or unordered run")
        return run, times, meta["crs_wkt"]
    except Exception as error:
        print(f"{source.name} unavailable: {error}", file=sys.stderr)
        return None


def frame(source, model, grid, run, valid, step):
    if grid == "upper":
        fields = ["t850", "t700"]
    else:
        fields = ["u", "v"]
        if valid > run:
            fields = (["precipitation"] if model == "msm" else ["snow", "precipitation"]) + fields
    return dict(
        model=model, grid=grid, run=iso(run), time=iso(valid),
        step=step if grid == "surface" else 0,
        width=source.width, height=source.height, fields=fields,
        path=f"{model}/{run:%Y%m%d%H}/{valid:%Y%m%d%H}-{grid}.bin",
    )


def plan(model, grid, source, meta, now, sample):
    run, times, _ = meta
    if model == "msm":
        # Past winds and temperatures are the initial state of each real MSM run.
        past = run
        while past >= now.replace(minute=0, second=0) - 24 * HOUR:
            yield frame(source, model, grid, past, past, 0)
            past -= 3 * HOUR
            if sample:
                break
    for index, valid in enumerate(times):
        if valid > run + 60 * HOUR:
            break
        if valid == run and model == "msm":
            continue
        if sample and not (now < valid <= now + 4 * HOUR):
            continue
        step = (valid - times[index - 1]) // HOUR if index else 0
        yield frame(source, model, grid, run, valid, step)


def decode(reader, source, read, info):
    values = []
    for field in info["fields"]:
        name, unit = VARIABLES[field]
        var = reader.get_child_by_name(name)
        if tuple(var.shape) != source.shape or var.get_child_by_name("unit").read_scalar() != unit:
            raise ValueError(f"Unexpected shape or unit for {name}")
        array = read(var)
        if not np.isfinite(array).any() or np.isinf(array).any():
            raise ValueError(f"Missing or invalid values for {name}")
        values.append(array.astype("<f4", copy=False).tobytes())
    return gzip.compress(b"".join(values), compresslevel=4, mtime=0)


def extract(downloads, output, job):
    source, wkt, read, frames = job
    run, valid = hour(frames[0]["run"]), hour(frames[0]["time"])
    url = f"{BUCKET}/data_spatial/{source.name}/{run:%Y/%m/%d/%H00Z}/{valid:%Y-%m-%dT%H00}.om"
    # Share the tail, chunk tables and compressed data between both ICON layers.
    ranges = Ranges(downloads, ahead=96 * KIB if source == ICON else 256 * KIB)
    done = []
    try:
        with OmFileReader.from_fsspec(ranges, url) as reader:
            for key, expected in (
                ("forecast_reference_time", run.timestamp()),
                ("valid_time", valid.timestamp()),
                ("crs_wkt", wkt),
            ):
                if reader.get_child_by_name(key).read_scalar() != expected:
                    raise ValueError(f"Unexpected {key}")
            for info in frames:
                try:
                    data = decode(reader, source, read, info)
                except Exception as error:
                    print(f"{info['path']} skipped: {error}", file=sys.stderr)
                    continue
                path = output / info["path"]
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(data)
                done.append(info)
    except Exception as error:
        print(f"{url} skipped: {error}", file=sys.stderr)
    return done


def select_frames(existing, retained, expected, now):
    """Keep one cycle per model, separately retaining recent MSM initial states."""
    frames = {}
    cutoff = iso(now.replace(minute=0, second=0) - 24 * HOUR)
    for model in SOURCES:
        candidates = [f for f in (existing | retained).values() if f["model"] == model]
        runs = defaultdict(set)
        for f in candidates:
            if f["grid"] == "surface" and f["time"] > f["run"]:
                runs[f["run"]].add(f["time"])
        run = max(runs, default=None)
        # A partial download must not evict a good cycle that still covers
        # missing forecast hours. Retry those files on the next update.
        if len(runs) > 1:
            previous = sorted(runs)[-2]
            missing = expected[model] - runs[run]
            if any(t > iso(now) and t in runs[previous] for t in missing):
                print(f"{model} incomplete, retaining {previous}", file=sys.stderr)
                run = previous
        for info in candidates:
            history = model == "msm" and info["run"] == info["time"] >= cutoff
            if info["run"] == run or history:
                frames[info["path"]] = info
    return frames


def update(output, sample, now, downloads):
    output.mkdir(parents=True, exist_ok=True)
    previous = output / "previous.json"
    old = json.loads(previous.read_text())["frames"] if previous.exists() else []
    existing = {f["path"]: f for f in old}
    retained = {}
    expected = defaultdict(set)
    jobs = []
    with ThreadPoolExecutor(max_workers=6) as pool:
        sources = list(dict.fromkeys(source for pair in SOURCES.values() for source in pair))
        metadata = dict(zip(sources, pool.map(lambda source: latest(downloads, source), sources)))
        if not any(metadata[surface] for surface, _ in SOURCES.values()):
            raise RuntimeError("No complete surface manifests")
        pending = defaultdict(lambda: defaultdict(list))
        for model, (surface, upper) in SOURCES.items():
            if not metadata[surface]:
                continue
            run = metadata[surface][0]
            if run > now or any(f["model"] == model and f["run"] > iso(run) for f in old):
                continue
            for grid, source in (("surface", surface), ("upper", upper)):
                meta = metadata[source]
                if not meta or meta[0] != run:
                    print(f"{model} {grid} has no matching run", file=sys.stderr)
                    continue
                for info in plan(model, grid, source, meta, now, sample):
                    path = info["path"]
                    if grid == "surface" and info["time"] > info["run"]:
                        expected[model].add(info["time"])
                    if path in existing:
                        cached = existing[path]
                        if {k: v for k, v in cached.items() if k != "retrievedAt"} != info:
                            raise ValueError(f"Published frame metadata changed: {path}")
                        retained[path] = cached
                    else:
                        pending[source][info["run"], info["time"]].append(info)
        for source, groups in pending.items():
            wkt = metadata[source][2]
            try:
                read = sampler(downloads, wkt, source.shape, source.width, source.height)
            except Exception as error:
                print(f"{source.name} coordinates unavailable: {error}", file=sys.stderr)
                continue
            jobs.extend((source, wkt, read, frames) for frames in groups.values())
        for results in pool.map(lambda job: extract(downloads, output, job), jobs):
            for info in results:
                retained[info["path"]] = {**info, "retrievedAt": iso(now)}

    frames = select_frames(existing, retained, expected, now)
    if not any(f["grid"] == "surface" and f["time"] > f["run"] and f["path"] in retained
               for f in frames.values()):
        raise RuntimeError("No current forecasts verified, leaving published index unchanged")
    index = {"retrievedAt": iso(now), "frames": sorted(frames.values(), key=lambda f: f["path"])}
    (output / "index.json").write_text(json.dumps(index, separators=(",", ":")))
    new = [output / path for path in frames if path not in existing]
    print(f"{len(frames)} frames, {len(new)} new, {sum(p.stat().st_size for p in new)} output bytes")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--sample", action="store_true", help="Fetch only the next four hours and latest MSM FT0")
    args = parser.parse_args()
    start = time.monotonic()
    network = Downloads()
    update(args.output, args.sample, datetime.now(UTC).replace(microsecond=0), network)
    print(f"{network.requests} S3 responses, {network.bytes} input bytes in {time.monotonic() - start:.1f}s")
