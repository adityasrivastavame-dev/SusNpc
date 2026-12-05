import csv
import io
import json
import math
import zipfile
from pathlib import Path

SOURCE_PATH = Path("scripts/rt_gtfs.zip")
BUSES_PATH = Path("data/imperia-buses.json")
TIMINGS_PATH = Path("data/imperia-timings.json")

# Complete line list from the official Riviera Trasporti app
EXPECTED_GROUPS = {
    "Imperia (urbano)": [
        "30/1", "30/2", "30/3", "30/4", "30/5", "30/6", "30/7", "30/8",
        "30/9", "30/10", "30/11", "30/12", "30/13", "30/14", "30/14b",
        "30/15", "30/16", "30/20"
    ],
    "Imperia (vallate)": [
        "23", "24", "25", "26", "27", "27/1", "27/2", "28", "28/1",
        "28/2", "28/3", "34", "34/1", "35", "36", "37", "38"
    ],
    "Costiere (Sanremo/Imperia/Andora)": ["2", "12"],
    "San Lorenzo al Mare": ["20", "21", "22"],
    "Dianese": ["29", "31", "31b", "32", "33"],
    "Sanremo (urbano)": [
        "14/1", "14/3", "14/4", "14/5", "14/6", "14/7", "14/8", "14/9",
        "14/10", "14/11", "14/12", "14/13", "14/14", "14/15", "14/16"
    ],
    "Sanremo (vallate)": ["15", "16", "17", "18", "19"],
    "Ventimiglia": ["1", "1/1", "1/2", "3", "4", "5", "6", "7", "8"],
    "Bordighera": ["10", "11/1", "11/2", "11/3"],
    "Ospedaletti": ["U/O"]
}


def haversine(lat1, lng1, lat2, lng2):
    R = 6371000
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * R * math.atan2(math.sqrt(a), math.sqrt(1 - a))


def read_gtfs(filename):
    if SOURCE_PATH.is_dir():
        match = next(SOURCE_PATH.rglob(filename), None)
        if not match:
            return []
        with match.open("r", encoding="utf-8-sig", newline="") as f:
            return list(csv.DictReader(f, skipinitialspace=True))
    with zipfile.ZipFile(SOURCE_PATH, "r") as zf:
        match = next((n for n in zf.namelist() if n.endswith(filename)), None)
        if not match:
            return []
        with zf.open(match) as raw:
            return list(csv.DictReader(io.TextIOWrapper(raw, encoding="utf-8-sig", newline=""), skipinitialspace=True))


def main():
    # 1. Check GTFS feed validity dates
    dates = []
    for row in read_gtfs("calendar.txt"):
        for k in ("start_date", "end_date"):
            v = (row.get(k) or "").strip().strip('"')
            if v:
                dates.append(v)
    for row in read_gtfs("calendar_dates.txt"):
        v = (row.get("date") or "").strip().strip('"')
        if v:
            dates.append(v)

    print("=== 1. TIMETABLE VALIDITY IN YOUR GTFS FILE ===")
    if dates:
        print(f"Date range in rt_gtfs.zip: {min(dates)} -> {max(dates)}")
    else:
        print("No calendar dates found.")

    # 2. Check raw routes.txt vs exported imperia-buses.json
    raw_routes = {
        (r.get("route_short_name") or r.get("route_id") or "").strip().strip('"')
        for r in read_gtfs("routes.txt")
    }

    if not BUSES_PATH.exists():
        print("Missing data/imperia-buses.json — run python3 scripts/parse_gtfs.py first.")
        return

    data = json.loads(BUSES_PATH.read_text(encoding="utf-8"))
    timings = json.loads(TIMINGS_PATH.read_text(encoding="utf-8")) if TIMINGS_PATH.exists() else {}

    exported_routes = {r["shortName"]: r for r in data["routes"]}
    stops_by_id = {s["id"]: s for s in data["stops"]}

    print(f"\n=== 2. BUS COVERAGE CHECK ({len(exported_routes)} exported / {len(raw_routes)} in raw GTFS) ===")
    all_expected = set()
    for group, lines in EXPECTED_GROUPS.items():
        all_expected.update(lines)
        missing_json = [l for l in lines if l not in exported_routes]
        missing_raw = [l for l in lines if l not in raw_routes]
        if not missing_json:
            print(f"[OK] {group}: all {len(lines)} lines present")
        else:
            print(f"[MISSING] {group}: missing in app = {missing_json} (missing in raw GTFS = {missing_raw})")

    extras = sorted(set(exported_routes.keys()) - all_expected)
    if extras:
        print(f"[EXTRA] Other lines in your GTFS: {extras}")

    # 3. Check Line 12 ("Sanremo") & University commute specifically
    print("\n=== 3. LINE 12 (SANREMO) & UNIVERSITY CHECK ===")
    r12 = exported_routes.get("12")
    if not r12:
        print("Line 12 is NOT in imperia-buses.json! Raw routes matching '12':", [r for r in raw_routes if "12" in r])
    else:
        print(f"Line 12 display name: {r12.get('displayName')}")
        print(f"Line 12 directions/patterns: {len(r12.get('directions', []))}")

        uni_stops = [s for s in data["stops"] if "nizza" in s["name"].lower() or "universit" in s["name"].lower()]
        trib_stops = [s for s in data["stops"] if "tribunale" in s["name"].lower()]
        l12_stops = [s for s in data["stops"] if "12" in s["lines"]]

        print(f"Stops served by Line 12 total: {len(l12_stops)}")
        print("University stops & their lines:")
        for u in uni_stops[:6]:
            t_count = len(timings.get(u["id"], {}).get("12", {}).get("wd", []))
            print(f"  - {u['name']} | lines={u['lines']} | Line 12 weekday times={t_count}")

        if trib_stops and l12_stops:
            ref = trib_stops[0]
            nearest_12 = sorted(
                ((round(haversine(ref["lat"], ref["lng"], s["lat"], s["lng"])), s) for s in l12_stops),
                key=lambda x: x[0]
            )[:5]
            print(f"\nNearest Line 12 stops to '{ref['name']}':")
            for dist, s in nearest_12:
                times = timings.get(s["id"], {}).get("12", {}).get("wd", [])[:6]
                print(f"  - {dist} m away: {s['name']} | sample weekday times: {times}")


if __name__ == "__main__":
    main()
