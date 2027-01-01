import gzip
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import numpy as np
from omfiles import OmFileWriter

import update
from grids import Ranges, flat_sampler, regular_sampler
from update import HOUR, ICON, SOURCES, Source, frame, hour, iso, plan, select_frames


RUN = hour("2027-01-01T06:00Z")
WKT = 'GEOGCRS["WGS 84",USAGE[BBOX[20,122,46,154]]]'


def partial(content, start=0, length=None, etag="same"):
    end = start + len(content) - 1
    return Mock(content=content, status_code=206, headers={
        "Content-Range": f"bytes {start}-{end}/{length or len(content)}", "ETag": etag,
    })


class GridTests(unittest.TestCase):
    def test_range_cache_and_version(self):
        downloads = Mock()
        downloads.get.side_effect = [
            partial(b"89", 8, 10), partial(b"123", 1, 10), partial(b"567", 5, 10, "changed"),
        ]
        ranges = Ranges(downloads, tail=2, ahead=3)
        self.assertEqual(ranges.size("url"), 10)
        self.assertEqual(ranges.cat_file("url", 9, 10), b"9")
        self.assertEqual(ranges.cat_file("url", 1, 2), b"1")
        self.assertEqual(ranges.cat_file("url", 2, 4), b"23")
        downloads.get.assert_called_with("url", 3, {"Range": "bytes=1-3", "If-Match": "same"})
        with self.assertRaisesRegex(ValueError, "Inconsistent"):
            ranges.cat_file("url", 5, 6)
        with self.assertRaisesRegex(ValueError, "offset"):
            ranges.cat_file("url", 9, 11)
        self.assertEqual(downloads.get.call_count, 3)

    def test_flat_cells_preserve_order_gaps_and_repeats(self):
        indices = np.array([[75000, 2], [2, 5]])
        read = flat_sampler(indices)
        np.testing.assert_array_equal(read(np.arange(80000)[None, :]), indices)

    def test_north_first_without_extending_msm_coverage(self):
        read = regular_sampler(
            (22.4, 120, 47.6, 150), (253, 241),
            np.array([46, 22.4, 20]), np.array([122, 150, 154]),
        )
        field = np.arange(253 * 241, dtype=np.float32).reshape(253, 241)
        grid = read(field)
        np.testing.assert_array_equal(grid[:2, :2], field[np.ix_([236, 0], [16, 240])])
        self.assertTrue(np.isnan(grid[-1]).all() and np.isnan(grid[:, -1]).all())

    def test_msm_initial_states_and_native_accumulation_intervals(self):
        source = SOURCES["msm"][0]
        times = [RUN + n * HOUR for n in [*range(37), *range(39, 64, 3)]]
        frames = list(plan("msm", "surface", source, (RUN, times, WKT), RUN + 3 * HOUR, False))
        history = [f for f in frames if f["run"] == f["time"]]
        forecast = [f for f in frames if f["run"] < f["time"]]
        self.assertEqual(len(history), 8)
        self.assertEqual(history[-1]["run"], iso(RUN - 21 * HOUR))
        self.assertTrue(all(f["fields"] == ["u", "v"] and f["step"] == 0 for f in history))
        self.assertEqual([f["step"] for f in forecast], [1] * 36 + [3] * 8)
        self.assertTrue(all(f["fields"] == ["precipitation", "u", "v"] for f in forecast))
        self.assertEqual(forecast[-1]["time"], iso(RUN + 60 * HOUR))

    def test_partial_cycle_keeps_previous_surface_and_upper_together(self):
        def cycle(run, hours):
            frames = [frame(ICON, "icon", grid, run, RUN + h * HOUR, 1)
                      for h in hours for grid in ("surface", "upper")]
            return {f["path"]: f for f in frames}

        old = cycle(RUN - 6 * HOUR, [1, 2, 3])
        new = cycle(RUN, [1, 2, 3, 4])
        expected = {"icon": {f["time"] for f in new.values()}}
        self.assertEqual(select_frames(old, cycle(RUN, [1]), expected, RUN), old)
        self.assertEqual(select_frames(old, new, expected, RUN), new)


class ConversionTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        source = Source("fixture", (3, 3), 3, 3)
        self.sources = {"icon": (source, source)}
        self.downloads = Mock()
        self.meta = {
            "completed": True,
            "reference_time": iso(RUN),
            "valid_times": [iso(RUN), iso(RUN + HOUR)],
            "crs_wkt": WKT,
        }

    def build_file(self, invalid_unit=False):
        path = self.root / "test.om"
        writer = OmFileWriter(str(path))
        children = [
            writer.write_scalar(WKT, "crs_wkt"),
            writer.write_scalar(np.int64(RUN.timestamp()), "forecast_reference_time"),
            writer.write_scalar(np.int64((RUN + HOUR).timestamp()), "valid_time"),
        ]
        for i, (name, unit) in enumerate(update.VARIABLES.values()):
            if invalid_unit and name == "snowfall_water_equivalent":
                unit = "cm"
            array = np.arange(9, dtype=np.float32).reshape(3, 3) + i * 10
            children.append(writer.write_array(
                array, chunks=[3, 3], name=name, children=[writer.write_scalar(unit, "unit")],
            ))
        writer.close(writer.write_group("fixture", children))
        return partial(path.read_bytes())

    def convert(self, responses, now=RUN):
        self.downloads.get.side_effect = [Mock(json=lambda: self.meta), *responses]
        with patch.dict(update.SOURCES, self.sources, clear=True):
            update.update(self.root, True, now, self.downloads)
        return json.loads((self.root / "index.json").read_text())

    def test_real_om_to_gzip_and_reuse(self):
        index = self.convert([self.build_file()])
        self.assertEqual(len(index["frames"]), 2)
        surface, upper = index["frames"]
        self.assertEqual(surface["fields"], ["snow", "precipitation", "u", "v"])
        self.assertEqual(surface["path"], "icon/2027010106/2027010107-surface.bin")
        self.assertEqual(upper["fields"], ["t850", "t700"])
        self.assertEqual(upper["step"], 0)
        for f, offset in ((surface, 0), (upper, 4)):
            self.assertEqual(f["retrievedAt"], iso(RUN))
            raw = gzip.decompress((self.root / f["path"]).read_bytes())
            values = np.frombuffer(raw, dtype="<f4").reshape(len(f["fields"]), 3, 3)
            for i, array in enumerate(values):
                expected = np.arange(9).reshape(3, 3)[::-1] + (i + offset) * 10
                np.testing.assert_array_equal(array, expected)
        (self.root / "previous.json").write_text(json.dumps(index))
        self.downloads.get.reset_mock()
        later = RUN.replace(minute=15)
        refreshed = self.convert([], now=later)
        self.assertEqual(refreshed["retrievedAt"], iso(later))
        self.assertEqual(refreshed["frames"], index["frames"])
        self.assertEqual(self.downloads.get.call_count, 1)

    def test_reject_wrong_unit_or_timestamp(self):
        with self.assertRaisesRegex(RuntimeError, "No current forecasts"):
            self.convert([self.build_file(invalid_unit=True)])
        self.meta["valid_times"][1] = iso(RUN + 2 * HOUR)
        with self.assertRaisesRegex(RuntimeError, "No current forecasts"):
            self.convert([self.build_file()])
        self.assertFalse((self.root / "index.json").exists())

    def test_delayed_upper_air_never_mixes_runs(self):
        upper = Source("delayed", (3, 3), 3, 3)
        source = self.sources["icon"][0]
        delayed = RUN - 6 * HOUR

        def metadata(_, item):
            run = delayed if item == upper else RUN
            return run, [run, RUN + HOUR], WKT

        self.downloads.get.return_value = self.build_file()
        with (
            patch.dict(update.SOURCES, {"icon": (source, upper)}, clear=True),
            patch.object(update, "latest", side_effect=metadata),
        ):
            update.update(self.root, True, RUN, self.downloads)
        frames = json.loads((self.root / "index.json").read_text())["frames"]
        self.assertEqual([f["grid"] for f in frames], ["surface"])
        self.assertEqual(self.downloads.get.call_count, 1)

    def test_incomplete_manifest_does_not_refresh_old_retrieval_time(self):
        index = self.convert([self.build_file()])
        (self.root / "previous.json").write_text(json.dumps(index))
        (self.root / "index.json").unlink()
        self.meta["completed"] = False
        with self.assertRaisesRegex(RuntimeError, "No complete surface manifests"):
            self.convert([])
        self.assertFalse((self.root / "index.json").exists())
