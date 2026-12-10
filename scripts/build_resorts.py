#!/usr/bin/env python3
"""Build data/resorts.json from OpenSkiMap's ski area export.

Usage:
    python3 scripts/build_resorts.py                      # download and build
    python3 scripts/build_resorts.py path/to/ski_areas.geojson

Source: https://openskimap.org (data © OpenStreetMap contributors, ODbL).

Output is a compact JSON array, one record per line:
    [id, name, country, region, lat, lon, base_m, top_m, lifts]
"""
import json
import sys
import urllib.request
from pathlib import Path

SRC_URL = "https://tiles.openskimap.org/geojson/ski_areas.geojson"
OUT = Path(__file__).resolve().parent.parent / "data" / "resorts.json"


def load(path=None):
    if path:
        with open(path, encoding="utf-8") as fh:
            return json.load(fh)
    with urllib.request.urlopen(SRC_URL, timeout=300) as resp:
        return json.load(resp)


def centroid(geom):
    """Rough centre of a Point / Polygon / MultiPolygon."""
    pts = []

    def walk(c):
        if isinstance(c[0], (int, float)):
            pts.append(c)
        else:
            for x in c:
                walk(x)

    walk(geom["coordinates"])
    lon = sum(p[0] for p in pts) / len(pts)
    lat = sum(p[1] for p in pts) / len(pts)
    return lon, lat


def main():
    data = load(sys.argv[1] if len(sys.argv) > 1 else None)
    rows, seen = [], set()
    for f in data["features"]:
        p = f["properties"]
        name = (p.get("name") or "").strip()
        if not name or p.get("status") != "operating":
            continue
        if "downhill" not in (p.get("activities") or []):
            continue
        st = p.get("statistics") or {}
        lifts = st.get("lifts") or {}
        n_lifts = sum(v.get("count", 0) for v in (lifts.get("byType") or {}).values())
        # Prefer the lift-served range (bottom station -> top station).
        top = lifts.get("maxElevation") if n_lifts else None
        base = lifts.get("minElevation") if n_lifts else None
        if top is None or base is None:
            top, base = st.get("maxElevation"), st.get("minElevation")
        if top is None or base is None or top - base < 20:
            continue
        vp = p.get("viewportHint") or {}
        if vp.get("center"):
            lon, lat = vp["center"]
        else:
            lon, lat = centroid(f["geometry"])
        places = p.get("places") or []
        cc = places[0].get("iso3166_1Alpha2") if places else None
        region = None
        if places:
            region = ((places[0].get("localized") or {}).get("en") or {}).get("region")
        rid = p["id"].replace("-", "")[:8]
        while rid in seen:
            rid = p["id"].replace("-", "")[: len(rid) + 2]
        seen.add(rid)
        rows.append([rid, name, cc or "", region or "", round(lat, 4), round(lon, 4),
                     round(base), round(top), n_lifts])

    rows.sort(key=lambda r: (r[2], -r[8], r[1]))
    OUT.parent.mkdir(parents=True, exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as fh:
        fh.write("[\n")
        fh.write(",\n".join(json.dumps(r, ensure_ascii=False, separators=(",", ":")) for r in rows))
        fh.write("\n]\n")
    print(f"wrote {len(rows)} resorts to {OUT}")


if __name__ == "__main__":
    main()
