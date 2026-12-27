"""Discover and verify the NOAA-20 VJ110A1F Version 2 granules on NSIDC Earthdata Cloud."""

import hashlib
import os
import re
from datetime import date, datetime
from pathlib import Path

import requests
from urllib3.util import Retry

from convert import EAST, NORTH, SOUTH, TILES, WEST

CMR = "https://cmr.earthdata.nasa.gov/search/granules.umm_json"
COLLECTION = "C3173454072-NSIDC_CPRD"
DATA = "https://data.nsidc.earthdatacloud.nasa.gov/nsidc-cumulus-prod-protected/VIIRS/VJ110A1F/2"
FILENAME = re.compile(r"VJ110A1F\.A(\d{7})\.(h\d\dv\d\d)\.002\.\d{13}\.h5")


def session():
    http = requests.Session()
    http.trust_env = False  # Never send implicit .netrc credentials.
    retries = Retry(total=3, backoff_factor=1, status_forcelist=[429, 500, 502, 503, 504])
    http.mount("https://", requests.adapters.HTTPAdapter(max_retries=retries))
    return http


def token(http):
    if value := os.getenv("EARTHDATA_TOKEN", "").strip().removeprefix("Bearer ").strip():
        return value
    user = os.getenv("EARTHDATA_USERNAME")
    password = os.getenv("EARTHDATA_PASSWORD")
    if not user or not password:
        raise ValueError("Set EARTHDATA_TOKEN or EARTHDATA_USERNAME and EARTHDATA_PASSWORD")
    result = http.post(
        "https://urs.earthdata.nasa.gov/api/users/find_or_create_token",
        auth=(user, password), timeout=30, allow_redirects=False,
    )
    result.raise_for_status()
    return result.json()["access_token"]


def group(files):
    days = {}
    for name, metadata in files:
        match = FILENAME.fullmatch(name)
        if not match or match[2] not in TILES:
            continue
        day = datetime.strptime(match[1], "%Y%j").date()
        tile = match[2]
        if tile in days.setdefault(day, {}):
            raise ValueError(f"Duplicate {tile} for {day}")
        days[day][tile] = (name, metadata)
    return days


def discover(http, start: date, end: date):
    response = http.get(CMR, params={
        "collection_concept_id": COLLECTION,
        "bounding_box": f"{WEST},{SOUTH},{EAST},{NORTH}",
        "temporal": f"{start}T00:00:00Z,{end}T23:59:59Z",
        "page_size": 500,
    }, timeout=60)
    response.raise_for_status()
    catalog = response.json()
    if len(catalog["items"]) != catalog["hits"]:
        raise ValueError("Truncated Earthdata catalog")
    # In recent UMM-G records GranuleUR has a suffix. ProducerGranuleId does not.
    files = []
    for item in catalog["items"]:
        granule = item["umm"]["DataGranule"]
        name = next(v["Identifier"] for v in granule["Identifiers"] if v["IdentifierType"] == "ProducerGranuleId")
        files.append((name, granule["ArchiveAndDistributionInformation"][0]))
    return group(files)


def download(http, bearer, day, name, metadata, directory: Path):
    # Build the URL from a validated filename. Never forward the bearer to an
    # arbitrary link in CMR or print the signed URL of a redirected S3 request.
    url = f"{DATA}/{day:%Y/%m/%d}/{name}"
    try:
        response = http.get(url, headers={"Authorization": f"Bearer {bearer}"}, timeout=90)
        response.raise_for_status()
    except requests.RequestException as error:
        status = error.response.status_code if error.response is not None else type(error).__name__
        raise RuntimeError(f"NSIDC download failed for {name} ({status})") from None
    checksum = metadata["Checksum"]
    content = response.content
    digest = hashlib.new(checksum["Algorithm"], content, usedforsecurity=False).hexdigest()
    if len(content) != metadata["SizeInBytes"] or digest != checksum["Value"].lower():
        raise ValueError(f"CMR checksum or size mismatch for {name}. Check Earthdata authorization.")
    path = directory / name
    path.write_bytes(content)
    return path
