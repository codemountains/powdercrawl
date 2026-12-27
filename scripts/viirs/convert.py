"""Render VJ110A1F without reprojecting or resampling the point-query data."""

from math import asinh, floor, pi, radians, tan
from pathlib import Path

import h5py
import numpy as np
from PIL import Image

WEST, SOUTH, EAST, NORTH = 122, 20, 154, 46
SIZE = 3000  # Native cells per 10-degree sinusoidal tile
RADIUS = 6371007.181
NORTHING = 10007554.677
PIXEL = NORTHING / (9 * SIZE)
TILE_SIZE = 512
# Non-fill granules in the Japan bounding box. CMR's polygon search also
# returns tiles outside the box, e.g. the row immediately south of 20 N.
TILES = frozenset(
    "h26v04 h27v04 h28v04 h27v05 h28v05 h29v05 h30v05 h28v06 h29v06 h30v06 h31v06".split()
)
PALETTE = bytes.fromhex("000000 c6dfeb f6f5ec 0076c0 7cb5f5 acb2b5")


def read_granule(path: Path):
    fields = ("CGF_NDSI_Snow_Cover", "Cloud_Persistence")
    arrays = {}

    # HDF-EOS5 datasets are nested in the product's grid and data fields.
    def read(name, obj):
        field = name.split("/")[-1]
        if field in fields and isinstance(obj, h5py.Dataset):
            if field in arrays or obj.shape != (SIZE, SIZE) or obj.dtype != np.uint8:
                raise ValueError(f"Unexpected {field} layout in {path.name}")
            arrays[field] = obj[:]

    with h5py.File(path, "r") as source:
        source.visititems(read)
    if arrays.keys() != set(fields):
        raise ValueError(f"Missing VJ110A1F fields in {path.name}")
    return tuple(arrays[field] for field in fields)


def classify(ndsi, persistence):
    colors = np.full(ndsi.shape, 5, dtype=np.uint8)
    colors[(ndsi == 239) | (ndsi == 237)] = 1
    colors[ndsi == 0] = 2
    snow = (ndsi > 0) & (ndsi <= 100)
    colors[snow & (persistence == 0)] = 3
    colors[snow & (persistence != 0)] = 4  # Includes unknown age (255).
    return colors


def tile_coords(zoom):
    n = 2 ** zoom

    def y(lat):
        return floor(n * (1 - asinh(tan(radians(lat))) / pi) / 2)

    for row in range(y(NORTH), y(SOUTH) + 1):
        for col in range(floor(n * (WEST + 180) / 360), floor(n * (EAST + 180) / 360) + 1):
            yield col, row


def render(grid, zoom, x, y):
    # Sample the native sinusoidal cell containing each XYZ pixel center.
    offsets = (np.arange(TILE_SIZE) + 0.5) / TILE_SIZE
    lon = (x + offsets) * (360 / 2 ** zoom) - 180
    phi = np.arctan(np.sinh(np.pi * (1 - 2 * (y + offsets) / 2 ** zoom)))
    lat = np.degrees(phi)
    rows = np.flatnonzero((lat >= SOUTH) & (lat <= NORTH))
    cols = np.flatnonzero((lon >= WEST) & (lon <= EAST))
    # HDF-EOS sinusoidal grid in metres, relative to the h26v04 origin.
    i = np.floor((NORTHING - RADIUS * phi[rows]) / PIXEL).astype(int) - 4 * SIZE
    east = RADIUS * np.radians(lon[cols]) * np.cos(phi[rows, None])
    j = np.floor((2 * NORTHING + east) / PIXEL).astype(int) - 26 * SIZE
    data = np.zeros((TILE_SIZE, TILE_SIZE), dtype=np.uint8)
    data[np.ix_(rows, cols)] = grid[i[:, None], j]
    image = Image.fromarray(data)
    image.putpalette(PALETTE)
    return image


def convert(files: dict[str, Path], output: Path):
    output.mkdir(parents=True, exist_ok=True)
    # Unserved tiles over the ocean remain transparent.
    grid = np.zeros((3 * SIZE, 7 * SIZE), dtype=np.uint8)
    for tile, path in files.items():
        ndsi, persistence = read_granule(path)
        # Interleaved bytes permit a single two-byte R2 range read per query.
        np.stack((ndsi, persistence), axis=-1).tofile(output / f"{tile}.bin")
        row = (int(tile[4:]) - 4) * SIZE
        col = (int(tile[1:3]) - 26) * SIZE
        grid[row:row + SIZE, col:col + SIZE] = classify(ndsi, persistence)

    for zoom in range(2, 10):
        for x, y in tile_coords(zoom):
            path = output / str(zoom) / str(x) / f"{y}.png"
            path.parent.mkdir(parents=True, exist_ok=True)
            render(grid, zoom, x, y).save(path, bits=4, transparency=0)


def verify(files: dict[str, Path], output: Path):
    # Compare known XYZ pixel centers with independently located native cells.
    for tile, row, col, png, pixel in [
        ("h28v04", 1900, 1002, "9/459/186.png", (87, 428)),   # Asahidake
        ("h29v05", 973, 116, "9/451/199.png", (488, 369)),    # Hakuba
        ("h29v06", 1134, 1360, "9/437/217.png", (294, 173)),  # Naha
    ]:
        ndsi, age = (field[row, col:col + 1] for field in read_granule(files[tile]))
        with (output / f"{tile}.bin").open("rb") as binary:
            binary.seek((row * SIZE + col) * 2)
            if binary.read(2) != bytes([ndsi[0], age[0]]):
                raise ValueError(f"Native cell differs from {files[tile].name}")
        color = int(classify(ndsi, age)[0]) * 3
        with Image.open(output / png) as image:
            if image.convert("RGBA").getpixel(pixel) != (*PALETTE[color:color + 3], 255):
                raise ValueError(f"Tile {png} differs from {files[tile].name}")
