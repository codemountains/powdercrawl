"""Prepare complete daily products locally for the R2 publisher."""

import argparse
import json
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory

import earthdata
from convert import TILES, convert, verify

PREFIX = "viirs/v1/"
INDEX = PREFIX + "index.json"
DAYS = 7


def update(args):
    today = datetime.now(UTC).date()
    index_path = args.output / INDEX
    days = json.loads(index_path.read_bytes())["days"] if index_path.exists() else []
    http = earthdata.session()
    if args.input:
        catalog = earthdata.group((path.name, None) for path in args.input.glob("*.h5"))
    else:
        end = args.date or today - timedelta(days=1)
        catalog = earthdata.discover(http, args.date or end - timedelta(days=9), end)
    ready = {
        day.isoformat(): files for day, files in catalog.items()
        if (not args.date or args.date == day) and files.keys() == TILES
    }
    if not ready:
        raise ValueError("No complete VJ110A1F day found. Keeping the current index.")

    # Date keys are immutable once published. Retry late and interrupted days
    # on every run, without downloading granules already in the R2 index.
    existing = {item["date"] for item in days}
    wanted = sorted(existing | ready.keys(), reverse=True)[:DAYS]
    bearer = None
    for day in wanted:
        if day in existing:
            continue
        print(f"Converting {day} ({len(ready[day])} granules)", flush=True)
        files = {}
        with TemporaryDirectory() as tmp:
            for tile, (name, metadata) in ready[day].items():
                if args.input:
                    files[tile] = args.input / name
                else:
                    bearer = bearer or earthdata.token(http)
                    files[tile] = earthdata.download(http, bearer, date.fromisoformat(day), name, metadata, Path(tmp))
            record = {
                "date": day,
                "retrievedAt": datetime.now(UTC).isoformat(timespec="seconds").replace("+00:00", "Z"),
                "tiles": {tile: path.name for tile, path in sorted(files.items())},
            }
            folder = args.output / PREFIX / day
            convert(files, folder)
            verify(files, folder)
            days.append(record)
    days = sorted(days, key=lambda item: item["date"], reverse=True)[:DAYS]
    print(f"Latest product date: {days[0]['date']}")
    index_path.write_text(json.dumps({"days": days}), encoding="utf-8")


def check_freshness(output):
    # Alert after publication so upstream delays never block complete days.
    days = json.loads((output / INDEX).read_bytes())["days"]
    latest = date.fromisoformat(days[0]["date"])
    today = datetime.now(UTC).date()
    if latest < today - timedelta(days=2):
        raise SystemExit(f"Latest published VIIRS product ({latest}) is more than two days old as of {today} UTC.")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True, help="Local destination, mirroring R2 keys")
    parser.add_argument("--date", type=date.fromisoformat, help="Select a single product date (UTC)")
    parser.add_argument("--input", type=Path, help="Read local NASA .h5 files instead of fetching via Earthdata")
    parser.add_argument("--check-freshness", action="store_true", help="Only check the latest published product date")
    args = parser.parse_args(argv)
    if args.check_freshness:
        check_freshness(args.output)
    else:
        update(args)


if __name__ == "__main__":
    main()
