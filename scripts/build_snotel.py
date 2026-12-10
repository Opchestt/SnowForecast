#!/usr/bin/env python3
"""Build data/snotel.json: active USDA NRCS SNOTEL stations.

Usage:
    python3 scripts/build_snotel.py

Source: NRCS Air and Water Database (AWDB) REST API, public domain.
Output: JSON array, one station per line: [triplet, name, lat, lon, elevation_m]
"""
import json
import urllib.request
from pathlib import Path

URL = "https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1/stations?activeOnly=true"
OUT = Path(__file__).resolve().parent.parent / "data" / "snotel.json"


def main():
    with urllib.request.urlopen(URL, timeout=300) as resp:
        stations = json.load(resp)
    rows = []
    for s in stations:
        if s.get("networkCode") != "SNTL":
            continue
        if s.get("latitude") is None or s.get("longitude") is None or s.get("elevation") is None:
            continue
        rows.append([s["stationTriplet"], s["name"].strip(), round(s["latitude"], 4),
                     round(s["longitude"], 4), round(s["elevation"] * 0.3048)])
    rows.sort()
    with open(OUT, "w", encoding="utf-8") as fh:
        fh.write("[\n")
        fh.write(",\n".join(json.dumps(r, ensure_ascii=False, separators=(",", ":")) for r in rows))
        fh.write("\n]\n")
    print(f"wrote {len(rows)} stations to {OUT}")


if __name__ == "__main__":
    main()
