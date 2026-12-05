import csv
import io
import json
import re
import zipfile
from collections import defaultdict
from datetime import datetime
from pathlib import Path

SOURCE_PATH = Path("scripts/rt_gtfs.zip")
BUSES_OUT = Path("data/imperia-buses.json")
TIMINGS_OUT = Path("data/imperia-timings.json")


def clean(val) -> str:
    if val is None:
        return ""
    return str(val).strip().strip('"').strip("'").strip()


def norm_id(val: str) -> str:
    s = clean(val).upper()
    return re.sub(r"^0+", "", s) or "0"


def read_csv_rows(filename: str, optional: bool = False):
    def iter_reader(f):
        reader = csv.DictReader(f, skipinitialspace=True)
        for row in reader:
            yield {clean(k): clean(v) for k, v in row.items() if k is not None}

    if SOURCE_PATH.is_dir():
        match = next(
            (p for p in SOURCE_PATH.rglob(filename) if "__MACOSX" not in str(p) and not p.name.startswith("._")),
            None,
        )
        if not match:
            if optional:
                return
            raise FileNotFoundError(f"Could not find {filename} inside {SOURCE_PATH}")
        with match.open("r", encoding="utf-8-sig", newline="") as f:
            yield from iter_reader(f)
    else:
        with zipfile.ZipFile(SOURCE_PATH, "r") as zf:
            match = next((name for name in zf.namelist() if name.endswith(filename)), None)
            if not match:
                if optional:
                    return
                raise FileNotFoundError(f"Could not find {filename} inside {SOURCE_PATH}")
            with zf.open(match) as raw:
                text = io.TextIOWrapper(raw, encoding="utf-8-sig", newline="")
                yield from iter_reader(text)


def pick_stop_name(row: dict) -> str:
    name = row.get("stop_name", "")
    desc = row.get("stop_desc", "")
    is_numeric = bool(re.fullmatch(r"[0-9A-Za-z_-]{1,8}", name)) and any(c.isdigit() for c in name)
    if (not name or is_numeric) and desc:
        return desc
    return name or desc or "Unnamed Stop"


def normalize_time(t: str):
    parts = t.split(":")
    if len(parts) < 2:
        return None
    try:
        h = int(parts[0]) % 24
        m = int(parts[1])
        if not (0 <= m <= 59):
            return None
        return f"{h:02d}:{m:02d}"
    except ValueError:
        return None


def natural_sort_key(text: str):
    return [int(p) if p.isdigit() else p.lower() for p in re.split(r"(\d+)", text)]


def is_contiguous_sublist(sub: list, full: list) -> bool:
    if len(sub) > len(full):
        return False
    n = len(sub)
    for i in range(len(full) - n + 1):
        if full[i : i + n] == sub:
            return True
    return False


def load_service_day_types() -> dict:
    service_days = defaultdict(set)

    for row in read_csv_rows("calendar.txt", optional=True):
        s_id = norm_id(row.get("service_id", ""))
        if not s_id:
            continue
        if any(row.get(d) == "1" for d in ("monday", "tuesday", "wednesday", "thursday", "friday")):
            service_days[s_id].add("wd")
        if row.get("saturday") == "1":
            service_days[s_id].add("sat")
        if row.get("sunday") == "1":
            service_days[s_id].add("sun")

    for row in read_csv_rows("calendar_dates.txt", optional=True):
        s_id = norm_id(row.get("service_id", ""))
        date_str = row.get("date", "")
        exc = row.get("exception_type", "1")
        if not s_id or not date_str or exc != "1":
            continue
        try:
            weekday = datetime.strptime(date_str, "%Y%m%d").weekday()
        except ValueError:
            continue
        if weekday <= 4:
            service_days[s_id].add("wd")
        elif weekday == 5:
            service_days[s_id].add("sat")
        else:
            service_days[s_id].add("sun")

    return service_days


def main():
    if not SOURCE_PATH.exists():
        print(f"Missing {SOURCE_PATH}.")
        return

    service_days = load_service_day_types()

    # Index routes by normalized ID (fixes '12' in routes.txt vs '0012' in trips.txt)
    routes_by_key = {}
    for row in read_csv_rows("routes.txt"):
        r_id = row.get("route_id", "")
        if not r_id:
            continue
        short_name = row.get("route_short_name") or r_id
        long_name = row.get("route_long_name") or ""
        entry = {
            "id": r_id,
            "shortName": short_name,
            "longName": long_name,
        }
        routes_by_key[r_id] = entry
        routes_by_key[norm_id(r_id)] = entry

    all_stops = {}
    stops_by_norm = {}
    for row in read_csv_rows("stops.txt"):
        try:
            lat = float(row["stop_lat"])
            lng = float(row["stop_lon"])
        except (ValueError, KeyError):
            continue
        if not (-90 <= lat <= 90 and -180 <= lng <= 180) or (lat == 0 and lng == 0):
            continue
        s_id = row.get("stop_id", "")
        if not s_id:
            continue
        stop_obj = {
            "id": s_id,
            "name": pick_stop_name(row),
            "lat": round(lat, 6),
            "lng": round(lng, 6),
            "lines": set(),
        }
        all_stops[s_id] = stop_obj
        stops_by_norm[norm_id(s_id)] = s_id

    trip_meta = {}
    unmatched_route_ids = set()
    for row in read_csv_rows("trips.txt"):
        r_id = row.get("route_id", "")
        route_entry = routes_by_key.get(r_id) or routes_by_key.get(norm_id(r_id))
        if not route_entry:
            unmatched_route_ids.add(r_id)
            continue
        s_id = norm_id(row.get("service_id", ""))
        days = service_days.get(s_id) or {"wd", "sat", "sun"}
        trip_meta[row.get("trip_id", "")] = {
            "shortName": route_entry["shortName"],
            "longName": route_entry["longName"],
            "headsign": row.get("trip_headsign") or "",
            "days": days,
        }

    trip_stops = defaultdict(list)
    timings_raw = defaultdict(lambda: defaultdict(lambda: defaultdict(set)))

    for row in read_csv_rows("stop_times.txt"):
        t_id = row.get("trip_id", "")
        raw_sid = row.get("stop_id", "")
        s_id = raw_sid if raw_sid in all_stops else stops_by_norm.get(norm_id(raw_sid))
        if t_id not in trip_meta or not s_id:
            continue
        try:
            seq = int(row.get("stop_sequence", ""))
        except ValueError:
            continue

        meta = trip_meta[t_id]
        trip_stops[t_id].append((seq, s_id))

        dep = normalize_time(row.get("departure_time") or row.get("arrival_time") or "")
        if dep:
            for d_type in meta["days"]:
                timings_raw[s_id][meta["shortName"]][d_type].add(dep)

    patterns_by_line = defaultdict(dict)
    long_name_by_line = {}

    for t_id, seq_list in trip_stops.items():
        if len(seq_list) < 2:
            continue
        meta = trip_meta[t_id]
        sn = meta["shortName"]
        if meta["longName"] and meta["longName"].lower() != sn.lower() and sn not in long_name_by_line:
            long_name_by_line[sn] = meta["longName"]

        seq_list.sort(key=lambda x: x[0])
        ordered_ids = [s_id for _, s_id in seq_list]

        for s_id in ordered_ids:
            all_stops[s_id]["lines"].add(sn)

        key = tuple(ordered_ids)
        if key not in patterns_by_line[sn]:
            start_name = all_stops[ordered_ids[0]]["name"]
            end_name = all_stops[ordered_ids[-1]]["name"]
            headsign = meta["headsign"] or f"{start_name} → {end_name}"
            patterns_by_line[sn][key] = {
                "headsign": headsign,
                "startName": start_name,
                "endName": end_name,
                "stopIds": ordered_ids,
            }

    routes_out = []
    for sn in sorted(patterns_by_line.keys(), key=natural_sort_key):
        patterns = sorted(patterns_by_line[sn].values(), key=lambda p: len(p["stopIds"]), reverse=True)
        kept = []
        for pat in patterns:
            if not any(is_contiguous_sublist(pat["stopIds"], k["stopIds"]) for k in kept):
                kept.append(pat)

        primary = kept[0]
        display_name = long_name_by_line.get(sn) or f"{primary['startName']} – {primary['endName']}"

        routes_out.append({
            "shortName": sn,
            "displayName": display_name,
            "directions": [
                {
                    "headsign": k["headsign"],
                    "endName": k["endName"],
                    "stopIds": k["stopIds"],
                }
                for k in kept
            ],
        })

    stops_out = [
        {
            "id": s["id"],
            "name": s["name"],
            "lat": s["lat"],
            "lng": s["lng"],
            "lines": sorted(s["lines"], key=natural_sort_key),
        }
        for s in all_stops.values()
        if s["lines"]
    ]

    timings_out = {}
    for s_id, line_map in timings_raw.items():
        timings_out[s_id] = {}
        for sn, day_map in line_map.items():
            timings_out[s_id][sn] = {
                d_type: sorted(times)
                for d_type, times in day_map.items()
                if times
            }

    BUSES_OUT.parent.mkdir(parents=True, exist_ok=True)
    with BUSES_OUT.open("w", encoding="utf-8") as f:
        json.dump({"routes": routes_out, "stops": stops_out}, f, ensure_ascii=False, separators=(",", ":"))

    with TIMINGS_OUT.open("w", encoding="utf-8") as f:
        json.dump(timings_out, f, ensure_ascii=False, separators=(",", ":"))

    print(f"SUCCESS! Exported {len(stops_out)} stops and {len(routes_out)} / 76 bus lines.")
    if unmatched_route_ids:
        print("Unmatched route_ids:", sorted(unmatched_route_ids))
    print("ALL LINES:", ", ".join(r["shortName"] for r in routes_out))

    r12 = next((r for r in routes_out if r["shortName"] == "12"), None)
    if r12:
        print(f"Line 12 verified: {r12['displayName']} ({len(r12['directions'])} directions)")
        l12_uni = [s["name"] for s in stops_out if "12" in s["lines"] and ("nizza" in s["name"].lower() or "universit" in s["name"].lower())]
        print("Line 12 stops at Uni:", l12_uni)


if __name__ == "__main__":
    main()
