import hashlib
import json
import unittest
from argparse import Namespace
from datetime import UTC, date, datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock, patch

import h5py
import numpy as np
from PIL import Image

import convert
import earthdata
import update


class ConversionTests(unittest.TestCase):
    def test_palette_preserves_flags_and_age_classes(self):
        ndsi = np.array([0, 1, 100, 18, 65, 237, 239, 201, 211, 250, 254, 255], dtype=np.uint8)
        age = np.array([0, 0, 0, 1, 255, 0, 0, 0, 0, 0, 10, 255], dtype=np.uint8)
        self.assertEqual(convert.classify(ndsi, age).tolist(), [2, 3, 3, 4, 4, 1, 1, 5, 5, 5, 5, 5])

    def test_native_range_and_nearest_xyz_sample_agree(self):
        # Pixel (180,80) in 9/454/200 is centered at 36.50908426 N, 139.46662903 E.
        # Its h29v05 grid cell is row 1047, column 629.
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            source = root / "sample.h5"
            with h5py.File(source, "w") as h5:
                group = h5.create_group("HDFEOS/GRIDS/VIIRS/Data Fields")
                for name, value in [("CGF_NDSI_Snow_Cover", 62), ("Cloud_Persistence", 3)]:
                    field = group.create_dataset(name, shape=(3000, 3000), dtype="u1", fillvalue=255, chunks=True)
                    field[1047, 629] = value
            coords = {2: list(convert.tile_coords(2)), 9: [(454, 200)]}
            with patch.object(convert, "tile_coords", lambda z: coords.get(z, [])):
                convert.convert({"h29v05": source}, root)
            self.assertTrue((root / "2/3/1.png").is_file())
            with (root / "h29v05.bin").open("rb") as binary:
                binary.seek((1047 * 3000 + 629) * 2)
                self.assertEqual(binary.read(4), bytes([62, 3, 255, 255]))
            tile = root / "9/454/200.png"
            # The browser replaces the six-color PLTE directly after IHDR.
            self.assertEqual(tile.read_bytes()[33:59], (18).to_bytes(4) + b"PLTE" + convert.PALETTE)
            with Image.open(tile) as png:
                self.assertEqual(png.info["transparency"], 0)
                image = png.convert("RGBA")
                self.assertEqual(image.size, (512, 512))
                self.assertEqual(image.getpixel((180, 80)), (124, 181, 245, 255))
                self.assertEqual(image.getpixel((185, 80)), (172, 178, 181, 255))

    def test_rejects_unexpected_grid(self):
        with TemporaryDirectory() as tmp:
            source = Path(tmp) / "sample.h5"
            with h5py.File(source, "w") as h5:
                h5.create_dataset("Cloud_Persistence", shape=(1500, 1500), dtype="u1")
            with self.assertRaises(ValueError):
                convert.read_granule(source)

    def test_prepublication_checks_read_native_ranges_and_rendered_tiles(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            files = {}
            for tile, row, col in [("h28v04", 1900, 1002), ("h29v05", 973, 116), ("h29v06", 1134, 1360)]:
                files[tile] = root / f"{tile}.h5"
                with h5py.File(files[tile], "w") as h5:
                    for name, value in [("CGF_NDSI_Snow_Cover", 45), ("Cloud_Persistence", 0)]:
                        field = h5.create_dataset(name, shape=(3000, 3000), dtype="u1", fillvalue=255, chunks=True)
                        field[row, col] = value
            tiles = [(459, 186), (451, 199), (437, 217)]
            with patch.object(convert, "tile_coords", lambda z: tiles if z == 9 else []):
                convert.convert(files, root / "output")

            convert.verify(files, root / "output")
            (root / "output/h28v04.bin").write_bytes(b"")
            with self.assertRaises(ValueError):
                convert.verify(files, root / "output")


class IngestTests(unittest.TestCase):
    def test_bearer_token_accepts_raw_and_prefixed_secrets(self):
        for token in ["user-token", "  Bearer user-token\n"]:
            with patch.dict("os.environ", {"EARTHDATA_TOKEN": token}):
                self.assertEqual(earthdata.token(None), "user-token")

    def test_cmr_uses_producer_id_and_verifies_bytes(self):
        name = "VJ110A1F.A2026048.h31v06.002.2026049074923.h5"
        http = Mock()
        content = b"verified content"
        metadata = {
            "SizeInBytes": len(content),
            "Checksum": {"Algorithm": "SHA256", "Value": hashlib.sha256(content).hexdigest()},
        }
        http.get.return_value.json.return_value = {
            "hits": 1, "items": [{"umm": {
                "GranuleUR": name + "_7mNIrwxJ",
                "DataGranule": {
                    "Identifiers": [{"IdentifierType": "ProducerGranuleId", "Identifier": name}],
                    "ArchiveAndDistributionInformation": [metadata],
                },
            }}],
        }
        day = date(2026, 2, 17)
        self.assertEqual(earthdata.discover(http, day, day), {day: {"h31v06": (name, metadata)}})
        with TemporaryDirectory() as tmp:
            http.get.return_value.content = content
            args = (http, "user-token", day, name, metadata, Path(tmp))
            self.assertEqual(earthdata.download(*args).read_bytes(), content)
            self.assertEqual(http.get.call_args.args[0], f"{earthdata.DATA}/2026/02/17/{name}")
            http.get.return_value.content = b"x" * len(content)
            with self.assertRaises(ValueError):
                earthdata.download(*args)

    def test_incomplete_days_skipped_and_old_days_not_reprocessed(self):
        args = Namespace(date=None)
        with TemporaryDirectory() as tmp, patch.object(update, "convert") as convert_day, patch.object(update, "verify"):
            args.input = args.output = Path(tmp)

            def write_files(day, tiles):
                for tile in tiles:
                    (args.input / f"VJ110A1F.A2026{day:03d}.{tile}.002.2026022074923.h5").touch()

            for day in range(11, 19):
                write_files(day, convert.TILES)
            write_files(19, ["h31v06"])
            index = args.input / update.INDEX
            index.parent.mkdir(parents=True)
            update.update(args)
            self.assertEqual(convert_day.call_count, 7)
            self.assertEqual([v["date"] for v in json.loads(index.read_bytes())["days"]],
                             [f"2026-01-{i}" for i in range(18, 11, -1)])
            write_files(19, convert.TILES)
            update.update(args)
            self.assertEqual(convert_day.call_count, 8)
            self.assertEqual(json.loads(index.read_bytes())["days"][0]["date"], "2026-01-19")

    def test_verification_failure_keeps_current_index(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            index = root / update.INDEX
            index.parent.mkdir(parents=True)
            previous = '{"days": [{"date": "2026-01-17"}]}'
            index.write_text(previous)
            for tile in convert.TILES:
                (root / f"VJ110A1F.A2026018.{tile}.002.2026022074923.h5").touch()
            args = Namespace(input=root, output=root, date=None)
            with patch.object(update, "convert"), patch.object(update, "verify", side_effect=ValueError("bad point")):
                with self.assertRaises(ValueError):
                    update.update(args)
            self.assertEqual(index.read_text(), previous)

    def test_late_earthdata_days_prepare_an_initial_index_and_advance_it(self):
        with (
            TemporaryDirectory() as tmp,
            patch.object(update, "datetime") as clock,
            patch.object(earthdata, "discover") as discover,
            patch.object(earthdata, "token", return_value="test"),
            patch.object(earthdata, "download", return_value=Path("test.h5")),
            patch.object(update, "convert") as convert_day,
            patch.object(update, "verify"),
        ):
            clock.now.return_value = datetime(2026, 1, 21, 12, tzinfo=UTC)
            index = Path(tmp) / update.INDEX
            index.parent.mkdir(parents=True)
            index.write_text('{"days":[]}')
            files = {tile: ("test.h5", {}) for tile in convert.TILES}
            discover.return_value = {date(2026, 1, 17): files}
            update.main(["--output", tmp])
            self.assertEqual([d["date"] for d in json.loads(index.read_bytes())["days"]], ["2026-01-17"])
            discover.return_value[date(2026, 1, 18)] = files
            update.main(["--output", tmp])
            self.assertEqual([d["date"] for d in json.loads(index.read_bytes())["days"]],
                             ["2026-01-18", "2026-01-17"])
            self.assertEqual(convert_day.call_count, 2)

    def test_freshness_step_only_alerts_after_two_utc_days_and_leaves_the_index_intact(self):
        with (
            TemporaryDirectory() as tmp,
            patch.object(update, "datetime") as clock,
            patch.object(update, "update") as run,
        ):
            index = Path(tmp) / update.INDEX
            index.parent.mkdir(parents=True)
            published = '{"days":[{"date":"2026-01-18"}]}'
            index.write_text(published)
            args = ["--output", tmp, "--check-freshness"]
            clock.now.return_value = datetime(2026, 1, 20, 23, 59, tzinfo=UTC)
            update.main(args)
            clock.now.return_value = datetime(2026, 1, 21, tzinfo=UTC)
            with self.assertRaisesRegex(SystemExit, "Latest published VIIRS product .*2026-01-18"):
                update.main(args)
            self.assertEqual(index.read_text(), published)
            run.assert_not_called()


if __name__ == "__main__":
    unittest.main()
