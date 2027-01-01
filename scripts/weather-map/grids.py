"""Read spatial Open-Meteo OM files using bounded S3 ranges and nearest grid cells."""

import re
import threading

import numpy as np
import requests
from omfiles import OmFileReader
from omfiles.grids import OmGrid
from requests.adapters import HTTPAdapter
from scipy.spatial import cKDTree
from urllib3.util import Retry

BUCKET = "https://openmeteo.s3.amazonaws.com"
KIB = 1024
MIB = 1024 * KIB


class Downloads:
    def __init__(self):
        self.thread = threading.local()
        self.lock = threading.Lock()
        self.requests = self.bytes = 0

    def get(self, url, limit, headers=None):
        if not hasattr(self.thread, "session"):
            session = requests.Session()
            session.headers["Accept-Encoding"] = "identity"
            retries = Retry(total=3, backoff_factor=0.5, status_forcelist=(429, 500, 502, 503, 504))
            session.mount(BUCKET, HTTPAdapter(max_retries=retries))
            self.thread.session = session
        with self.thread.session.get(
            url, headers=headers, timeout=(5, 30), allow_redirects=False, stream=True
        ) as response:
            response.raise_for_status()
            size = int(response.headers["Content-Length"])
            if size < 1 or size > limit:
                raise ValueError(f"Unexpected response size {size}")
            data = response.content
            with self.lock:
                self.requests += 1
                self.bytes += len(data)
            return response


class Ranges:
    """The two fsspec methods omfiles needs. A new cache per immutable S3 object."""

    def __init__(self, downloads, tail=512 * KIB, ahead=256 * KIB):
        self.downloads = downloads
        self.tail = tail
        self.ahead = ahead
        self.blocks = []
        self.remaining = 32 * MIB

    def size(self, path):
        response = self.downloads.get(path, self.tail, {"Range": f"bytes=-{self.tail}"})
        full = int(response.headers["Content-Range"].split("/")[-1])
        self.etag = response.headers["ETag"]
        self.length = full
        self._save(response, max(0, full - self.tail), full)
        return full

    def _save(self, response, start, end):
        if (
            response.status_code != 206
            or response.headers["Content-Range"] != f"bytes {start}-{end - 1}/{self.length}"
            or response.headers["ETag"] != self.etag
            or len(response.content) != end - start
        ):
            raise ValueError("Inconsistent S3 range")
        self.blocks.append((start, response.content))
        self.remaining -= len(response.content)

    def cat_file(self, path, start, end):
        if not 0 <= start < end <= self.length:
            raise ValueError("Invalid OM offset")
        for offset, data in reversed(self.blocks):
            if offset <= start and end <= offset + len(data):
                return data[start - offset : end - offset]
        stop = min(self.length, max(end, start + self.ahead))
        if stop - start > self.remaining or len(self.blocks) >= 64:
            raise ValueError("Exceeded per-file range budget")
        headers = {"Range": f"bytes={start}-{stop - 1}", "If-Match": self.etag}
        response = self.downloads.get(path, stop - start, headers)
        self._save(response, start, stop)
        return response.content[: end - start]


def icon_indices(downloads, latitudes, longitudes):
    # This file is in the same cell order as the native triangular grid.
    url = f"{BUCKET}/data/dwd_icon_global_native/static/coordinates.om"
    with OmFileReader.from_fsspec(Ranges(downloads, tail=24 * MIB), url) as reader:
        lat, lon = (reader.get_child_by_name(axis)[0, :] for axis in ("lat", "lon"))
    if lat.size != 2949120 or lon.size != lat.size:
        raise ValueError("Unexpected ICON cell count")
    cells = np.flatnonzero((lat > 19) & (lat < 47) & (lon > 121) & (lon < 155))

    def xyz(y, x):
        y, x = np.deg2rad(y), np.deg2rad(x)
        return np.column_stack((np.cos(y) * np.cos(x), np.cos(y) * np.sin(x), np.sin(y)))

    tree = cKDTree(xyz(lat[cells], lon[cells]))
    y, x = np.meshgrid(latitudes, longitudes, indexing="ij")
    distance, index = tree.query(xyz(y.ravel(), x.ravel()))
    if np.max(distance) > np.deg2rad(0.25):
        raise ValueError("Missing ICON coordinates in Japan")
    return cells[index].reshape(y.shape)


def flat_sampler(indices):
    # ICON spans two distant sections. O1280 is a single band of latitude rows.
    ordered, inverse = np.unique(indices, return_inverse=True)
    spans = np.split(ordered, np.flatnonzero(np.diff(ordered) > 65536) + 1)

    def read(field):
        values = []
        for span in spans:
            start, stop = int(span[0]), int(span[-1]) + 1
            values.append(field[0, start:stop].ravel()[span - start])
        return np.concatenate(values)[inverse].reshape(indices.shape)

    return read


def regular_sampler(bounds, shape, latitudes, longitudes):
    south, west, north, east = bounds

    def axis(points, low, high, count):
        valid = (points >= low) & (points <= high)
        indices = np.rint((points[valid] - low) * (count - 1) / (high - low)).astype(int)
        start, stop = int(indices.min()), int(indices.max()) + 1
        return valid, slice(start, stop), indices - start

    rows, ys, y = axis(latitudes, south, north, shape[0])
    cols, xs, x = axis(longitudes, west, east, shape[1])

    def read(field):
        # MSM ends at 150°E and 22.4°N. Do not extend edge values into uncovered cells.
        result = np.full((len(rows), len(cols)), np.nan, dtype="<f4")
        result[np.ix_(rows, cols)] = field[ys, xs][np.ix_(y, x)]
        return result

    return read


def sampler(downloads, wkt, shape, width, height):
    latitudes = np.linspace(46, 20, height)
    longitudes = np.linspace(122, 154, width)
    if "ICON Native Grid" in wkt and shape == (1, 2949120):
        return flat_sampler(icon_indices(downloads, latitudes, longitudes))
    if "Reduced Gaussian Grid O1280" in wkt and shape == (1, 6599680):
        grid = OmGrid(wkt, shape)
        indices = [[grid.find_point_xy(y, x)[0] for x in longitudes] for y in latitudes]
        return flat_sampler(np.asarray(indices))
    bounds = re.search(r"BBOX\[([^\]]+)\]", wkt)
    if not bounds or 'GEOGCRS["WGS 84"' not in wkt or shape[0] < 2:
        raise ValueError("Unsupported coordinate system")
    return regular_sampler(tuple(map(float, bounds[1].split(","))), shape, latitudes, longitudes)
