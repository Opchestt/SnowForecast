"""Extract JMA LFM 1 km surface GRIB2 files (one run) for PowderCast."""
import argparse
from datetime import datetime, timezone
import json
import math
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1]
NAME = re.compile(r"Z__C_RJTD_(\d{14})_LFM_GPV_Rjp_Gll1km_Lsurf_FH(\d{2})00_grib2.bin")
# GRIB2 discipline 0. ecCodes may report JMA accumulation as 'unknown'.
FIELDS = {(3, 1): "msl", (3, 0): "sp", (0, 0): "temp", (1, 1): "rh", (1, 8): "acc"}


def read_hour(path, indices, init, hour):
    import eccodes as ec
    ec.codes_grib_multi_support_on()
    fields = {}
    with path.open("rb") as f:
        while (msg := ec.codes_grib_new_from_file(f)) is not None:
            try:
                def get(key):
                    return ec.codes_get(msg, key)
                name = FIELDS.get((get("parameterCategory"), get("parameterNumber")))
                if not name or get("discipline") != 0:
                    continue
                if (get("Ni"), get("Nj"), get("scanningMode"),
                    get("latitudeOfFirstGridPointInDegrees"), get("longitudeOfFirstGridPointInDegrees"),
                    get("iDirectionIncrementInDegrees"), get("jDirectionIncrementInDegrees")) != (
                        2401, 2521, 0, 47.6, 120, 0.0125, 0.01):
                    raise ValueError(f"Unexpected LFM grid in {path}")
                stamp = f"{get('dataDate')}{get('dataTime'):04}"
                if (stamp != init.strftime("%Y%m%d%H%M") or get("stepUnits") != 1
                        or get("endStep") != hour):
                    raise ValueError(f"Wrong initialisation or forecast time in {path}")
                if name == 'acc' and (get('stepType') != 'accum' or get('startStep') != 0):
                    raise ValueError("Expected precipitation accumulated since initialisation")
                if name in ('temp', 'rh') and (get('typeOfLevel') != 'heightAboveGround' or get('level') != 2):
                    raise ValueError("Expected 2 m temperature and humidity")
                fields[name] = ec.codes_get_elements(msg, "values", indices)
            finally:
                ec.codes_release(msg)
    if set(fields) != set(FIELDS.values()):
        raise ValueError(f"Incomplete LFM surface file: {path}")
    return fields


def point(fields, i, previous):
    k, rh, sp, msl, acc = (float(fields[key][i]) for key in ("temp", "rh", "sp", "msl", "acc"))
    if not (180 <= k <= 335 and 0 <= rh <= 100 and 45000 <= sp <= 110000
            and 85000 <= msl <= 110000 and 0 <= previous <= 5000 and 0 <= acc <= 5000):
        return None
    # Accumulations can differ slightly due to independent GRIB quantisation.
    if not -0.1 <= acc - previous <= 500:
        return None
    height = 287.05 * k / 9.80665 * math.log(msl / sp)
    return [round(k - 273.15, 2), round(rh, 1), round(max(0, acc - previous), 3), round(height)]


def build(directory):
    files = {}
    for path in directory.glob("*_LFM_GPV_Rjp_Gll1km_Lsurf_FH*00_grib2.bin"):
        match = NAME.fullmatch(path.name)
        if match:
            files.setdefault(match[1], {})[int(match[2])] = path
    if len(files) != 1:
        raise ValueError("Supply whole-hour 1 km surface files from exactly one LFM run")
    stamp, paths = files.popitem()
    init = datetime.strptime(stamp, "%Y%m%d%H%M%S").replace(tzinfo=timezone.utc)
    if init.minute or init.second:
        raise ValueError("Expected an hourly run")
    resorts = json.loads((ROOT / "data/resorts.json").read_text())
    indices = {r[0]: round((47.6 - r[4]) / .01) * 2401 + round((r[5] - 120) / .0125)
               for r in resorts if r[2] == "JP" and 22.4 <= r[4] <= 47.6 and 120 <= r[5] <= 150}
    points = {}
    prev = [0.0] * len(indices)
    for hour in range(1, 19 if init.hour % 3 == 0 else 11):
        if hour not in paths:
            prev = None
            continue
        fields = read_hour(paths[hour], list(indices.values()), init, hour)
        if prev is not None:
            for i, rid in enumerate(indices):
                values = point(fields, i, prev[i])
                if values is not None:
                    points.setdefault(rid, {})[hour] = values
        prev = fields['acc']
    if not points:
        raise ValueError("No valid hourly totals. Supply FH0100 or consecutive whole-hour files")
    return {"version": 1, "init": int(init.timestamp()), "points": points}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    result = build(args.directory)
    tmp = args.output.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(result, separators=(",", ":"), allow_nan=False) + "\n")
    tmp.replace(args.output)
    print(f"Extracted {len(result['points'])} Japanese resorts")
