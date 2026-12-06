import json
import math
import re
import time
import urllib.request
from pathlib import Path

BUSES_PATH = Path("data/imperia-buses.json")
SHAPES_PATH = Path("data/imperia-shapes.json")

OSRM_SERVERS = [
    "https://routing.openstreetmap.de/routed-car/route/v1/driving",
    "https://router.project-osrm.org/route/v1/driving",
]
server_cooldown_until = [0.0, 0.0]
server_last_call = [0.0, 0.0]
rr_cursor = 0


def haversine(a1, o1, a2, o2):
    r = 6371000
    p1, p2 = math.radians(a1), math.radians(a2)
    dp, dl = math.radians(a2 - a1), math.radians(o2 - o1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.atan2(math.sqrt(a), math.sqrt(1 - a))


def rdp_simplify(points, eps=0.000025):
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


def fetch_osrm_legs(coords):
    """Returns a list of len(coords)-1 road polylines (one per stop-to-stop leg), or None on failure."""
    global rr_cursor
    coord_str = ";".join(f"{lng:.6f},{lat:.6f}" for lat, lng in coords)
    query = f"/{coord_str}?overview=false&steps=true&geometries=geojson"

    for attempt in range(4):
        now = time.time()
        # Pick the available server with the earliest readiness
        chosen = None
        for offset in range(len(OSRM_SERVERS)):
            idx = (rr_cursor + offset) % len(OSRM_SERVERS)
            if now >= server_cooldown_until[idx]:
                chosen = idx
                break
        if chosen is None:
            wait = max(0.3, min(server_cooldown_until) - now)
            time.sleep(wait)
            chosen = 0 if server_cooldown_until[0] <= server_cooldown_until[1] else 1

        rr_cursor = (chosen + 1) % len(OSRM_SERVERS)

        # Gentle per-server pacing so neither public OSRM server throttles us
        since_last = time.time() - server_last_call[chosen]
        if since_last < 0.75:
            time.sleep(0.75 - since_last)
        server_last_call[chosen] = time.time()

        url = OSRM_SERVERS[chosen] + query
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "SusNpc-Imperia-Builder/2.0"})
            with urllib.request.urlopen(req, timeout=18) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            if data.get("code") == "Ok" and data.get("routes"):
                legs = data["routes"][0].get("legs", [])
                if len(legs) == len(coords) - 1:
                    result = []
                    for leg in legs:
                        pts = []
                        for step in leg.get("steps", []):
                            for lng, lat in step.get("geometry", {}).get("coordinates", []):
                                if not pts or abs(pts[-1][0] - lat) > 1e-6 or abs(pts[-1][1] - lng) > 1e-6:
                                    pts.append((lat, lng))
                        if len(pts) >= 2:
                            result.append(rdp_simplify(pts, eps=0.000025))
                        else:
                            result.append(None)
                    return result
        except urllib.error.HTTPError as e:
            if e.code == 429:
                server_cooldown_until[chosen] = time.time() + 4.0 * (attempt + 1)
            else:
                server_cooldown_until[chosen] = time.time() + 1.5
        except Exception:
            server_cooldown_until[chosen] = time.time() + 1.5
    return None


def snap_chain_recursive(stop_ids, stops_map, segments):
    """Snaps a contiguous chain of stops; if a batch fails, splits in half so 1 bad stop never breaks others."""
    n = len(stop_ids)
    if n < 2:
        return

    coords = [(stops_map[sid]["lat"], stops_map[sid]["lng"]) for sid in stop_ids]
    legs = fetch_osrm_legs(coords)
    if legs is not None:
        for i, leg_pts in enumerate(legs):
            key = f"{stop_ids[i]}>{stop_ids[i + 1]}"
            if leg_pts and len(leg_pts) >= 2:
                segments[key] = leg_pts
        return

    if n == 2:
        return  # Truly unroutable pair; leave absent so frontend/audit knows

    mid = n // 2
    snap_chain_recursive(stop_ids[: mid + 1], stops_map, segments)
    snap_chain_recursive(stop_ids[mid:], stops_map, segments)


def build_all_segments():
    print("1/4 Loading all 76 routes and collecting unique stop-to-stop pairs...")
    buses = json.loads(BUSES_PATH.read_text(encoding="utf-8"))
    stops_map = buses.get("stops", {})

    # Reuse any previously built v2 segment cache so reruns are instant
    segments = {}
    if SHAPES_PATH.exists():
        existing = json.loads(SHAPES_PATH.read_text(encoding="utf-8"))
        if isinstance(existing, dict) and existing.get("v") == 2 and isinstance(existing.get("segments"), dict):
            segments = existing["segments"]
            print(f"   Resuming with {len(segments)} already-snapped road segments.")

    all_pairs = set()
    chains = []

    # First collect every unique pair and build minimal contiguous uncached chains (max 18 stops per call)
    planned_pairs = set(segments.keys())
    for route in buses.get("routes", []):
        for d in route.get("directions", []):
            ids = [sid for sid in d.get("stopIds", []) if sid in stops_map]
            if len(ids) < 2:
                continue
            cur_chain = []
            for i in range(len(ids) - 1):
                a, b = ids[i], ids[i + 1]
                if a == b:
                    continue
                key = f"{a}>{b}"
                all_pairs.add(key)

                # Co-located stops (<5m apart) don't need an OSRM call
                dist = haversine(stops_map[a]["lat"], stops_map[a]["lng"], stops_map[b]["lat"], stops_map[b]["lng"])
                if dist < 5:
                    segments[key] = [
                        [round(stops_map[a]["lat"], 5), round(stops_map[a]["lng"], 5)],
                        [round(stops_map[b]["lat"], 5), round(stops_map[b]["lng"], 5)],
                    ]
                    planned_pairs.add(key)
                    if len(cur_chain) >= 2:
                        chains.append(cur_chain)
                    cur_chain = []
                    continue

                if key not in planned_pairs:
                    planned_pairs.add(key)
                    if not cur_chain:
                        cur_chain = [a, b]
                    elif cur_chain[-1] == a and len(cur_chain) < 18:
                        cur_chain.append(b)
                    else:
                        chains.append(cur_chain)
                        cur_chain = [a, b]
                else:
                    if len(cur_chain) >= 2:
                        chains.append(cur_chain)
                    cur_chain = []
            if len(cur_chain) >= 2:
                chains.append(cur_chain)

    print(f"   Total unique stop pairs across ALL 76 routes: {len(all_pairs)}")
    print(f"   Batched OSRM chains to snap: {len(chains)}")

    for idx, ch in enumerate(chains, 1):
        snap_chain_recursive(ch, stops_map, segments)
        if idx % 15 == 0 or idx == len(chains):
            snapped_now = sum(1 for k in all_pairs if k in segments)
            pct = (snapped_now / max(1, len(all_pairs))) * 100
            print(f"   Progress: batch {idx}/{len(chains)} | road segments snapped: {snapped_now}/{len(all_pairs)} ({pct:.1f}%)")
            SHAPES_PATH.write_text(
                json.dumps({"v": 2, "segments": segments}, ensure_ascii=False, separators=(",", ":")),
                encoding="utf-8",
            )

    # Second pass for any pairs that were missed due to transient hiccups
    missing = [k for k in sorted(all_pairs) if k not in segments]
    if missing:
        print(f"   Retrying {len(missing)} remaining pairs individually...")
        for k in missing:
            a, b = k.split(">", 1)
            snap_chain_recursive([a, b], stops_map, segments)

    # Save final deduplicated v2 road-segment store
    final_segments = {k: v for k, v in segments.items() if k in all_pairs}
    SHAPES_PATH.write_text(
        json.dumps({"v": 2, "segments": final_segments}, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    size_kb = SHAPES_PATH.stat().st_size / 1024
    snapped_total = len(final_segments)
    pct_total = (snapped_total / max(1, len(all_pairs))) * 100
    print(f"   OK: Saved {snapped_total}/{len(all_pairs)} exact road segments ({pct_total:.1f}%) -> {size_kb:.0f} KB")

    # Audit Bus 12: Largo Nannollo Piana (40075) -> Via Nizza Università (32039)
    for r in buses["routes"]:
        if r.get("shortName") == "12":
            for d in r.get("directions", []):
                ids = d.get("stopIds", [])
                if "40075" in ids and "32039" in ids and ids.index("40075") < ids.index("32039"):
                    sub = ids[ids.index("40075") : ids.index("32039") + 1]
                    pts = sum(max(0, len(final_segments.get(f"{sub[i]}>{sub[i+1]}", [])) - 1) for i in range(len(sub) - 1))
                    have = sum(1 for i in range(len(sub) - 1) if f"{sub[i]}>{sub[i+1]}" in final_segments)
                    print(f"   Audit Bus 12 (Largo Nannollo Piana -> Università): {have}/{len(sub)-1} road legs snapped, {pts} road curve vertices")
                    break


def patch_app_js():
    print("2/4 Updating js/app.js to stitch exact stop-to-stop road segments...")
    p = Path("js/app.js")
    js = p.read_text(encoding="utf-8")

    m_shapes = re.search(
        r"let shapesById = \{\};[\s\S]*?(?=// ==================== FUZZY & ALIAS SEARCH HELPERS ====================)",
        js,
    )
    assert m_shapes, "Could not locate shapesById block in js/app.js"

    new_block = r'''let shapesById = {};
let roadSegments = {};
let roadSegmentsLoaded = false;

const shapesPromise = fetch("data/imperia-shapes.json?v=3")
  .then((res) => (res.ok ? res.json() : {}))
  .then((data) => {
    if (data && data.v === 2 && data.segments) {
      roadSegments = data.segments;
    } else if (data && typeof data === "object") {
      shapesById = data;
    }
    roadSegmentsLoaded = true;

    const rerenderTarget = (route, surface) => {
      if (!route || !route.orderedStops?.length) return;
      const built = buildRoadCoordsForStops(route.orderedStops);
      route.shapeCoords = built.coords;
      route._roadSnapped = built.missingPairs.length === 0;
      if (surface === "home" && state.activeTab === "home" && state.previewRoute === route) {
        previewRouteOnHomeMap(route);
      } else if (surface === "maps" && state.activeTab === "maps" && state.activeRoute === route) {
        renderRouteOnFullMap(route, true);
      }
    };
    if (state.previewRoute) rerenderTarget(state.previewRoute, "home");
    if (state.activeRoute && state.activeRoute !== state.previewRoute) rerenderTarget(state.activeRoute, "maps");
  })
  .catch(() => {
    roadSegmentsLoaded = true;
  });

function buildRoadCoordsForStops(orderedStops) {
  if (!Array.isArray(orderedStops) || orderedStops.length < 2) {
    return { coords: null, missingPairs: [] };
  }
  const coords = [];
  const missingPairs = [];
  let matchedLegs = 0;

  for (let i = 0; i < orderedStops.length - 1; i++) {
    const a = orderedStops[i];
    const b = orderedStops[i + 1];
    if (!a || !b) continue;
    const key = `${a.id}>${b.id}`;
    const seg = roadSegments[key];
    if (Array.isArray(seg) && seg.length >= 2) {
      matchedLegs += 1;
      if (coords.length) coords.push(...seg.slice(1));
      else coords.push(...seg);
    } else {
      missingPairs.push({ a, b, key });
      if (coords.length === 0) coords.push([a.lat, a.lng]);
      coords.push([b.lat, b.lng]);
    }
  }

  return {
    coords: coords.length >= 2 ? coords : null,
    missingPairs,
    matchedLegs
  };
}

function getFullShapeCoords(shapeId, orderedStops) {
  const built = buildRoadCoordsForStops(orderedStops);
  if (built.coords && built.matchedLegs > 0) return built.coords;
  return (orderedStops || []).map((s) => [s.lat, s.lng]);
}

function sliceShapeForStops(shapeId, orderedStops, fullLine = false) {
  const built = buildRoadCoordsForStops(orderedStops);
  return built.coords;
}

async function fetchMissingPairLiveOSRM(a, b) {
  const servers = [
    "https://routing.openstreetmap.de/routed-car/route/v1/driving",
    "https://router.project-osrm.org/route/v1/driving"
  ];
  const path = `/${a.lng.toFixed(6)},${a.lat.toFixed(6)};${b.lng.toFixed(6)},${b.lat.toFixed(6)}?overview=full&geometries=geojson`;
  for (const base of servers) {
    try {
      const res = await fetch(base + path);
      if (!res.ok) continue;
      const data = await res.json();
      const geom = data?.routes?.[0]?.geometry?.coordinates;
      if (Array.isArray(geom) && geom.length >= 2) {
        return geom.map(([lng, lat]) => [lat, lng]);
      }
    } catch {
      // try next server
    }
  }
  return null;
}

function ensureRoadSnappedRoute(route, surface) {
  if (!route || !route.orderedStops || route.orderedStops.length < 2) return;

  const built = buildRoadCoordsForStops(route.orderedStops);
  if (built.coords) route.shapeCoords = built.coords;
  if (built.missingPairs.length === 0) {
    route._roadSnapped = true;
    return;
  }

  // Wait for prebaked JSON to finish loading before hitting live OSRM
  if (!roadSegmentsLoaded) return;
  if (route._snappingInFlight) return;
  route._snappingInFlight = true;

  (async () => {
    let updated = false;
    for (const pair of built.missingPairs.slice(0, 12)) {
      if (roadSegments[pair.key]) continue;
      const pts = await fetchMissingPairLiveOSRM(pair.a, pair.b);
      if (pts && pts.length >= 2) {
        roadSegments[pair.key] = pts;
        updated = true;
      }
    }
    route._snappingInFlight = false;
    if (!updated) return;

    const rebuilt = buildRoadCoordsForStops(route.orderedStops);
    route.shapeCoords = rebuilt.coords;
    route._roadSnapped = rebuilt.missingPairs.length === 0;
    const dangerIds = getDangerStopIdsForRoute(route);

    if (surface === "home" && state.activeTab === "home" && state.previewRoute === route) {
      mapCtrl.renderRoute(route.orderedStops, dangerIds, {
        animate: false,
        walkFrom: route.walkOrigin || null,
        shapeCoords: route.shapeCoords
      });
      mapCtrl.renderPings(getActivePings());
    } else if (surface === "maps" && state.activeTab === "maps" && state.activeRoute === route) {
      mapCtrl.renderRoute(route.orderedStops, dangerIds, {
        animate: false,
        walkFrom: route.walkOrigin || null,
        shapeCoords: route.shapeCoords
      });
      mapCtrl.renderPings(getActivePings());
    }
  })();
}

'''
    js = js[: m_shapes.start()] + new_block + js[m_shapes.end() :]

    # Ensure previewRouteOnHomeMap and renderRouteOnFullMap always refresh shapeCoords from roadSegments
    js = js.replace(
        """  if (!route.shapeCoords) {
    route.shapeCoords = sliceShapeForStops(route.shapeId, route.orderedStops, !!route.isFullLine);
  }""",
        """  if (!route._roadSnapped) {
    const built = buildRoadCoordsForStops(route.orderedStops);
    if (built.coords) route.shapeCoords = built.coords;
    if (built.missingPairs.length === 0 && roadSegmentsLoaded) route._roadSnapped = true;
  }""",
    )
    js = js.replace(
        """  if (!route.shapeCoords) {
    route.shapeCoords = sliceShapeForStops(route.shapeId, stops, !!route.isFullLine);
  }""",
        """  if (!route._roadSnapped) {
    const built = buildRoadCoordsForStops(stops);
    if (built.coords) route.shapeCoords = built.coords;
    if (built.missingPairs.length === 0 && roadSegmentsLoaded) route._roadSnapped = true;
  }""",
    )

    p.write_text(js, encoding="utf-8")
    print("   OK: js/app.js updated.")


def patch_map_and_sw():
    print("3/4 Keeping road curves crisp in js/map.js...")
    mp = Path("js/map.js")
    mtxt = mp.read_text(encoding="utf-8").replace("smoothFactor: 1.5", "smoothFactor: 0.8")
    mp.write_text(mtxt, encoding="utf-8")

    print("4/4 Bumping sw.js cache so mobile browsers pull the new road segments...")
    sw = Path("sw.js")
    if sw.exists():
        st = sw.read_text(encoding="utf-8")
        st = re.sub(r"susnpc-v(\d+)", lambda m: f"susnpc-v{int(m.group(1)) + 1}", st, count=1)
        st = re.sub(r"imperia-shapes\.json(\?v=\d+)?", "imperia-shapes.json?v=3", st)
        sw.write_text(st, encoding="utf-8")
    print("   OK: js/map.js and sw.js updated.")


if __name__ == "__main__":
    build_all_segments()
    patch_app_js()
    patch_map_and_sw()
    print("\nALL DONE: Exact stop-to-stop road geometry built for all 76 routes.")
