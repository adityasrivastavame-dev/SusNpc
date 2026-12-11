import json
import math
import os
import re
import ssl
import time
import urllib.error
import urllib.request
from pathlib import Path

BUSES_PATH = Path("data/imperia-buses.json")
SHAPES_PATH = Path("data/imperia-shapes.json")
CACHE_PATH = Path("/tmp/susnpc_valhalla_v4.json")

VALHALLA_URL = "https://valhalla1.openstreetmap.de/route"
OSRM_SERVERS = [
    "https://routing.openstreetmap.de/routed-car/route/v1/driving",
    "https://router.project-osrm.org/route/v1/driving",
]

last_valhalla_call = 0.0
last_osrm_call = [0.0, 0.0]
osrm_cooldown = [0.0, 0.0]
osrm_rr = 0


def log(msg):
    print(msg, flush=True)


def build_ssl_context():
    candidates = []
    try:
        import certifi
        candidates.append(certifi.where())
    except Exception:
        pass
    candidates.extend([
        "/etc/ssl/cert.pem",
        "/etc/ssl/certs/ca-certificates.crt",
        "/opt/homebrew/etc/openssl@3/cert.pem",
        "/usr/local/etc/openssl@3/cert.pem",
    ])
    for ca in candidates:
        if ca and os.path.exists(ca):
            return ssl.create_default_context(cafile=ca), ca
    return ssl.create_default_context(), "default"


SSL_CTX, SSL_CA_USED = build_ssl_context()


def haversine(a1, o1, a2, o2):
    r = 6371000.0
    p1, p2 = math.radians(a1), math.radians(a2)
    dp, dl = math.radians(a2 - a1), math.radians(o2 - o1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2.0 * r * math.atan2(math.sqrt(a), math.sqrt(1.0 - a))


def polyline_length(pts):
    if not pts or len(pts) < 2:
        return 0.0
    return sum(haversine(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]) for i in range(len(pts) - 1))


def decode_polyline6(encoded: str):
    coords = []
    index = 0
    lat = 0
    lng = 0
    n = len(encoded)
    while index < n:
        shift = result = 0
        while True:
            b = ord(encoded[index]) - 63
            index += 1
            result |= (b & 0x1F) << shift
            shift += 5
            if b < 0x20:
                break
        lat += ~(result >> 1) if (result & 1) else (result >> 1)

        shift = result = 0
        while True:
            b = ord(encoded[index]) - 63
            index += 1
            result |= (b & 0x1F) << shift
            shift += 5
            if b < 0x20:
                break
        lng += ~(result >> 1) if (result & 1) else (result >> 1)
        coords.append((lat / 1e6, lng / 1e6))
    return coords


def bearing_deg(p1, p2):
    lat1, lon1 = math.radians(p1[0]), math.radians(p1[1])
    lat2, lon2 = math.radians(p2[0]), math.radians(p2[1])
    dlon = lon2 - lon1
    y = math.sin(dlon) * math.cos(lat2)
    x = math.cos(lat1) * math.sin(lat2) - math.sin(lat1) * math.cos(lat2) * math.cos(dlon)
    return (math.degrees(math.atan2(y, x)) + 360.0) % 360.0


def angle_diff(b1, b2):
    d = abs(b1 - b2) % 360.0
    return 360.0 - d if d > 180.0 else d


def strip_deadend_spurs(pts):
    if len(pts) < 4:
        return pts
    out = list(pts)
    for _ in range(3):
        changed = False
        i = 0
        cleaned = []
        while i < len(out):
            cleaned.append(out[i])
            jumped = False
            max_j = min(len(out) - 1, i + 7)
            for j in range(max_j, i + 1, -1):
                if haversine(out[i][0], out[i][1], out[j][0], out[j][1]) > 14.0:
                    continue
                loop_len = polyline_length(out[i : j + 1])
                if loop_len < 12.0 or loop_len > 95.0:
                    continue
                for k in range(i + 1, j):
                    if (
                        haversine(out[k - 1][0], out[k - 1][1], out[k][0], out[k][1]) > 2.0
                        and haversine(out[k][0], out[k][1], out[k + 1][0], out[k + 1][1]) > 2.0
                        and angle_diff(bearing_deg(out[k - 1], out[k]), bearing_deg(out[k], out[k + 1])) >= 158.0
                    ):
                        i = j
                        changed = True
                        jumped = True
                        break
                if jumped:
                    break
            if not jumped:
                i += 1
        out = cleaned
        if not changed:
            break
    return out


def rdp_simplify(points, eps=0.000018):
    if len(points) < 3:
        return [[round(p[0], 5), round(p[1], 5)] for p in points]
    keep = [False] * len(points)
    keep[0] = True
    keep[-1] = True
    stack = [(0, len(points) - 1)]
    while stack:
        start, end = stack.pop()
        if end <= start + 1:
            continue
        x1, y1 = points[start]
        x2, y2 = points[end]
        dx, dy = x2 - x1, y2 - y1
        denom = math.hypot(dx, dy)
        max_d = -1.0
        idx = -1
        for i in range(start + 1, end):
            px, py = points[i]
            d = math.hypot(px - x1, py - y1) if denom == 0.0 else abs(dy * px - dx * py + x2 * y1 - y2 * x1) / denom
            if d > max_d:
                max_d = d
                idx = i
        if max_d > eps and idx != -1:
            keep[idx] = True
            stack.append((start, idx))
            stack.append((idx, end))
    return [[round(points[i][0], 5), round(points[i][1], 5)] for i, k in enumerate(keep) if k]


def postprocess_leg(raw_pts):
    if not raw_pts or len(raw_pts) < 2:
        return None
    dedup = [raw_pts[0]]
    for pt in raw_pts[1:]:
        if abs(pt[0] - dedup[-1][0]) > 1e-6 or abs(pt[1] - dedup[-1][1]) > 1e-6:
            dedup.append(pt)
    if len(dedup) < 2:
        return None
    return rdp_simplify(strip_deadend_spurs(dedup), eps=0.000018)


def valhalla_route_chain(coords, radius=35, allow_uturn=False, timeout=8, verbose=False):
    global last_valhalla_call
    n = len(coords)
    if n < 2:
        return None

    locations = [
        {
            "lat": round(lat, 6),
            "lon": round(lng, 6),
            "type": "break" if (i == 0 or i == n - 1 or allow_uturn) else "break_through",
            "radius": radius,
        }
        for i, (lat, lng) in enumerate(coords)
    ]
    payload = {
        "locations": locations,
        "costing": "bus",
        "costing_options": {"bus": {"use_tolls": 0.0, "use_highways": 0.25}},
        "directions_type": "none",
    }

    for attempt in range(2):
        since = time.time() - last_valhalla_call
        if since < 0.30:
            time.sleep(0.30 - since)
        last_valhalla_call = time.time()

        req = urllib.request.Request(
            VALHALLA_URL,
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json", "User-Agent": "SusNpc-Imperia/4.2"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout, context=SSL_CTX) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            legs = data.get("trip", {}).get("legs", [])
            if len(legs) == n - 1:
                return [postprocess_leg(decode_polyline6(leg.get("shape", ""))) for leg in legs]
            return None
        except urllib.error.HTTPError as e:
            if verbose:
                log(f"   Valhalla HTTP {e.code}")
            if e.code == 429 or e.code >= 500:
                time.sleep(1.5 * (attempt + 1))
            else:
                return None
        except Exception as e:
            if verbose:
                log(f"   Valhalla error: {e}")
            if attempt == 0:
                time.sleep(0.5)
    return None


def osrm_route_chain(coords, timeout=8, verbose=False):
    global osrm_rr
    n = len(coords)
    if n < 2:
        return None
    coord_str = ";".join(f"{lng:.6f},{lat:.6f}" for lat, lng in coords)
    query = f"/{coord_str}?overview=false&steps=true&geometries=geojson&continue_straight=true"

    for attempt in range(3):
        now = time.time()
        chosen = None
        for off in range(len(OSRM_SERVERS)):
            idx = (osrm_rr + off) % len(OSRM_SERVERS)
            if now >= osrm_cooldown[idx]:
                chosen = idx
                break
        if chosen is None:
            wait = min(3.0, max(0.2, min(osrm_cooldown) - now))
            time.sleep(wait)
            chosen = 0 if osrm_cooldown[0] <= osrm_cooldown[1] else 1
        osrm_rr = (chosen + 1) % len(OSRM_SERVERS)

        since = time.time() - last_osrm_call[chosen]
        if since < 0.45:
            time.sleep(0.45 - since)
        last_osrm_call[chosen] = time.time()

        try:
            req = urllib.request.Request(OSRM_SERVERS[chosen] + query, headers={"User-Agent": "SusNpc-Imperia/4.2"})
            with urllib.request.urlopen(req, timeout=timeout, context=SSL_CTX) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            if data.get("code") == "Ok" and data.get("routes"):
                legs = data["routes"][0].get("legs", [])
                if len(legs) == n - 1:
                    out = []
                    for leg in legs:
                        pts = []
                        for step in leg.get("steps", []):
                            for lng, lat in step.get("geometry", {}).get("coordinates", []):
                                pts.append((lat, lng))
                        out.append(postprocess_leg(pts))
                    return out
        except urllib.error.HTTPError as e:
            if verbose:
                log(f"   OSRM[{chosen}] HTTP {e.code}")
            osrm_cooldown[chosen] = time.time() + (4.0 if e.code == 429 else 1.5)
        except Exception as e:
            if verbose:
                log(f"   OSRM[{chosen}] error: {e}")
            osrm_cooldown[chosen] = time.time() + 1.5
    return None


def probe_engines():
    sample = [(43.89021, 8.03958), (43.8842, 8.0309), (43.87283, 8.01031)]
    log(f"0/5 Testing routing servers (SSL CA: {SSL_CA_USED})...")
    t0 = time.time()
    v_ok = valhalla_route_chain(sample, radius=35, timeout=6, verbose=True) is not None
    log(f"   Valhalla bus engine: {'OK' if v_ok else 'UNAVAILABLE / SLOW'} ({time.time() - t0:.1f}s)")

    t1 = time.time()
    o_ok = osrm_route_chain(sample, timeout=6, verbose=True) is not None
    log(f"   OSRM fallback engine: {'OK' if o_ok else 'UNAVAILABLE'} ({time.time() - t1:.1f}s)")
    if not v_ok and not o_ok:
        raise RuntimeError("Both Valhalla and OSRM failed the probe. See errors above.")
    return "valhalla" if v_ok else "osrm"


def leg_quality(pts, a_coord, b_coord):
    direct_m = haversine(a_coord[0], a_coord[1], b_coord[0], b_coord[1])
    if not pts or len(pts) < 2:
        return {"direct_m": direct_m, "road_m": 0.0, "ratio": 999.0, "straight": True, "detour": False, "endpoint_err": 999.0}
    road_m = polyline_length(pts)
    ratio = road_m / max(direct_m, 1.0)
    return {
        "direct_m": direct_m,
        "road_m": road_m,
        "ratio": ratio,
        "straight": direct_m > 120.0 and len(pts) <= 2,
        "detour": direct_m > 120.0 and ratio > 2.4 and (road_m - direct_m) > 350.0,
        "endpoint_err": max(
            haversine(a_coord[0], a_coord[1], pts[0][0], pts[0][1]),
            haversine(b_coord[0], b_coord[1], pts[-1][0], pts[-1][1]),
        ),
    }


def is_better_segment(cand, prev, ac, bc):
    if not cand or len(cand) < 2:
        return False
    if not prev or len(prev) < 2:
        return True
    cq = leg_quality(cand, ac, bc)
    pq = leg_quality(prev, ac, bc)
    if pq["straight"] and not cq["straight"]:
        return True
    if cq["straight"] and not pq["straight"]:
        return False
    return (cq["ratio"] + (0.4 if cq["endpoint_err"] > 60 else 0.0)) + 0.05 < (
        pq["ratio"] + (0.4 if pq["endpoint_err"] > 60 else 0.0)
    )


def route_chain(stop_ids, keep_from, keep_to, stops_map, segments, engine):
    n = len(stop_ids)
    if n < 2 or keep_from >= keep_to:
        return
    coords = [(stops_map[sid]["lat"], stops_map[sid]["lng"]) for sid in stop_ids]

    legs = valhalla_route_chain(coords) if engine == "valhalla" else osrm_route_chain(coords)
    if legs is None and engine == "valhalla" and n <= 4:
        legs = osrm_route_chain(coords)

    if legs is not None:
        for i in range(keep_from, min(keep_to, len(legs))):
            pts = legs[i]
            if not pts:
                continue
            a, b = stop_ids[i], stop_ids[i + 1]
            key = f"{a}>{b}"
            ac = (stops_map[a]["lat"], stops_map[a]["lng"])
            bc = (stops_map[b]["lat"], stops_map[b]["lng"])
            if is_better_segment(pts, segments.get(key), ac, bc):
                segments[key] = pts
        return

    if n == 2:
        cand = None
        if engine == "valhalla":
            v = valhalla_route_chain(coords, radius=90, allow_uturn=True)
            cand = v[0] if (v and v[0]) else None
        if not cand:
            o = osrm_route_chain(coords)
            cand = o[0] if (o and o[0]) else None
        if cand:
            key = f"{stop_ids[0]}>{stop_ids[1]}"
            if is_better_segment(cand, segments.get(key), coords[0], coords[1]):
                segments[key] = cand
        return

    mid = n // 2
    if keep_from < min(keep_to, mid):
        route_chain(stop_ids[: mid + 1], keep_from, min(keep_to, mid), stops_map, segments, engine)
    if max(0, keep_from - mid) < (keep_to - mid):
        route_chain(stop_ids[mid:], max(0, keep_from - mid), keep_to - mid, stops_map, segments, engine)


def audit(all_pairs, segments, stops_map, label):
    missing = straight = clean = 0
    detours = []
    for key in sorted(all_pairs):
        a, b = key.split(">", 1)
        ac = (stops_map[a]["lat"], stops_map[a]["lng"])
        bc = (stops_map[b]["lat"], stops_map[b]["lng"])
        pts = segments.get(key)
        if not pts or len(pts) < 2:
            missing += 1
            continue
        q = leg_quality(pts, ac, bc)
        if q["straight"]:
            straight += 1
        elif q["detour"]:
            detours.append((q["ratio"], q["direct_m"], q["road_m"], key, a, b))
        else:
            clean += 1
    tot = max(1, len(all_pairs))
    log(f"   [{label}] Total: {len(all_pairs)} | Clean: {clean} ({clean/tot*100:.1f}%) | Straight: {straight} | Missing: {missing} | High-detour: {len(detours)}")
    return detours


def main():
    engine = probe_engines()

    buses = json.loads(BUSES_PATH.read_text(encoding="utf-8"))
    raw_stops = buses.get("stops", {})
    stops_map = (
        {str(k): v for k, v in raw_stops.items()}
        if isinstance(raw_stops, dict)
        else {str(s["id"]): s for s in raw_stops if isinstance(s, dict) and "id" in s}
    )

    all_pairs = set()
    pair_routes = {}
    pair_context = {}
    directions_list = []

    for route in buses.get("routes", []):
        sn = str(route.get("shortName", "?"))
        for d in route.get("directions", []):
            ids = [str(sid) for sid in d.get("stopIds", []) if str(sid) in stops_map]
            clean_ids = []
            for sid in ids:
                if not clean_ids or clean_ids[-1] != sid:
                    clean_ids.append(sid)
            if len(clean_ids) < 2:
                continue
            directions_list.append((sn, clean_ids))
            for i in range(len(clean_ids) - 1):
                a, b = clean_ids[i], clean_ids[i + 1]
                key = f"{a}>{b}"
                all_pairs.add(key)
                pair_routes.setdefault(key, set()).add(sn)
                if key not in pair_context:
                    pair_context[key] = (
                        clean_ids[i - 1] if i > 0 else None,
                        a,
                        b,
                        clean_ids[i + 2] if i + 2 < len(clean_ids) else None,
                    )

    log(f"1/5 Loaded {len(buses.get('routes', []))} routes, {len(directions_list)} directions, {len(all_pairs)} unique legs (engine={engine}).")

    segments = {}
    if CACHE_PATH.exists():
        try:
            cached = json.loads(CACHE_PATH.read_text(encoding="utf-8"))
            if isinstance(cached, dict):
                segments = cached
                log(f"   Resuming with {len(segments)} cached legs.")
        except Exception:
            pass

    for key in all_pairs:
        if key in segments:
            continue
        a, b = key.split(">", 1)
        ac = (stops_map[a]["lat"], stops_map[a]["lng"])
        bc = (stops_map[b]["lat"], stops_map[b]["lng"])
        if haversine(ac[0], ac[1], bc[0], bc[1]) < 8.0:
            segments[key] = [[round(ac[0], 5), round(ac[1], 5)], [round(bc[0], 5), round(bc[1], 5)]]

    planned = set(segments.keys())
    chains = []
    max_legs_per_call = 10 if engine == "valhalla" else 14
    for sn, ids in directions_list:
        i = 0
        n_legs = len(ids) - 1
        while i < n_legs:
            if f"{ids[i]}>{ids[i + 1]}" in planned:
                i += 1
                continue
            start_leg = i
            end_leg = start_leg
            while end_leg < n_legs and (end_leg - start_leg) < max_legs_per_call:
                k = f"{ids[end_leg]}>{ids[end_leg + 1]}"
                if k in planned and end_leg > start_leg:
                    break
                planned.add(k)
                end_leg += 1
            ctx_start = max(0, start_leg - 1)
            ctx_end = min(len(ids) - 1, end_leg + 1)
            chains.append((ids[ctx_start : ctx_end + 1], start_leg - ctx_start, end_leg - ctx_start))
            i = end_leg

    log(f"2/5 Routing {len(chains)} chains via {engine.upper()}...")
    t_start = time.time()
    for idx, (sub_ids, kf, kt) in enumerate(chains, 1):
        route_chain(sub_ids, kf, kt, stops_map, segments, engine)
        if idx == 1 or idx % 5 == 0 or idx == len(chains):
            have = sum(1 for k in all_pairs if k in segments)
            elapsed = time.time() - t_start
            eta = (elapsed / idx) * (len(chains) - idx)
            log(f"   [{idx}/{len(chains)}] snapped {have}/{len(all_pairs)} ({have/max(1,len(all_pairs))*100:.1f}%) · {elapsed:.0f}s elapsed · ~{eta:.0f}s left")
        if idx % 20 == 0 or idx == len(chains):
            CACHE_PATH.write_text(json.dumps(segments, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

    audit(all_pairs, segments, stops_map, "PASS 1")

    to_repair = []
    for key in sorted(all_pairs):
        a, b = key.split(">", 1)
        q = leg_quality(segments.get(key), (stops_map[a]["lat"], stops_map[a]["lng"]), (stops_map[b]["lat"], stops_map[b]["lng"]))
        if key not in segments or q["straight"] or q["detour"] or q["endpoint_err"] > 75:
            to_repair.append(key)

    if to_repair:
        log(f"3/5 Repairing {len(to_repair)} flagged legs...")
        fixed = 0
        for r_i, key in enumerate(to_repair, 1):
            prev_id, a, b, next_id = pair_context[key]
            ac = (stops_map[a]["lat"], stops_map[a]["lng"])
            bc = (stops_map[b]["lat"], stops_map[b]["lng"])
            cands = []
            if engine == "valhalla":
                v = valhalla_route_chain([ac, bc], radius=80, allow_uturn=True)
                if v and v[0]:
                    cands.append(v[0])
            o = osrm_route_chain([ac, bc])
            if o and o[0]:
                cands.append(o[0])
            best = segments.get(key)
            for c in cands:
                if is_better_segment(c, best, ac, bc):
                    best = c
                    fixed += 1
                    break
            if best:
                segments[key] = best
            if r_i % 25 == 0 or r_i == len(to_repair):
                log(f"   Repair [{r_i}/{len(to_repair)}] improved {fixed}")
        CACHE_PATH.write_text(json.dumps(segments, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    else:
        log("3/5 Zero flagged legs to repair.")

    final_segments = {k: segments[k] for k in sorted(all_pairs) if k in segments}
    SHAPES_PATH.write_text(
        json.dumps({"v": 2, "engine": f"{engine}-v4", "segments": final_segments}, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    log("4/5 Final accuracy audit:")
    detours = audit(all_pairs, final_segments, stops_map, "AFTER")
    log(f"   Saved data/imperia-shapes.json ({SHAPES_PATH.stat().st_size / 1024:.0f} KB)")

    for r in buses["routes"]:
        if str(r.get("shortName")) == "12":
            for d in r.get("directions", []):
                ids = [str(x) for x in d.get("stopIds", [])]
                if "40075" in ids and "32039" in ids and ids.index("40075") < ids.index("32039"):
                    sub = ids[ids.index("40075") : ids.index("32039") + 1]
                    rm = sum(polyline_length(final_segments.get(f"{sub[i]}>{sub[i+1]}", [])) for i in range(len(sub) - 1))
                    verts = sum(len(final_segments.get(f"{sub[i]}>{sub[i+1]}", [])) for i in range(len(sub) - 1))
                    log(f"   Audit Bus 12 (Piazza Dante -> Università): {len(sub)-1} legs, {verts} vertices, {rm/1000:.2f} km")
                    break

    log("5/5 Updating js/app.js, js/map.js, and sw.js...")
    app_p = Path("js/app.js")
    js = app_p.read_text(encoding="utf-8")
    js = re.sub(r"data/imperia-shapes\.json(\?v=\d+)?", "data/imperia-shapes.json?v=4", js)
    js = re.sub(
        r"\?overview=full&geometries=geojson(?!&continue_straight=true)",
        "?overview=full&geometries=geojson&continue_straight=true",
        js,
    )
    app_p.write_text(js, encoding="utf-8")

    map_p = Path("js/map.js")
    map_p.write_text(re.sub(r"smoothFactor:\s*[0-9.]+", "smoothFactor: 0.35", map_p.read_text(encoding="utf-8")), encoding="utf-8")

    sw_p = Path("sw.js")
    if sw_p.exists():
        sw = sw_p.read_text(encoding="utf-8")
        sw = re.sub(r"susnpc-v(\d+)", lambda m: f"susnpc-v{int(m.group(1)) + 1}", sw, count=1)
        sw = re.sub(r"imperia-shapes\.json(\?v=\d+)?", "imperia-shapes.json?v=4", sw)
        sw_p.write_text(sw, encoding="utf-8")

    log("\nALL DONE: Test locally on Live Server, then push.")


if __name__ == "__main__":
    main()
