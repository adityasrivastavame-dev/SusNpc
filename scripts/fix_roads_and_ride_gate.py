import json
import math
import re
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

BUSES_PATH = Path("data/imperia-buses.json")
SHAPES_PATH = Path("data/imperia-shapes.json")


def haversine(a1, o1, a2, o2):
    r = 6371000
    p1, p2 = math.radians(a1), math.radians(a2)
    dp, dl = math.radians(a2 - a1), math.radians(o2 - o1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.atan2(math.sqrt(a), math.sqrt(1 - a))


def rdp_simplify(points, eps=0.000035):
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


def fetch_osrm_chunk(coords):
    coord_str = ";".join(f"{lng:.6f},{lat:.6f}" for lat, lng in coords)
    url = (
        f"https://router.project-osrm.org/route/v1/driving/{coord_str}"
        "?overview=full&geometries=geojson&continue_straight=true"
    )
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "SusNpc-Imperia/1.0"})
            with urllib.request.urlopen(req, timeout=15) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            if data.get("code") == "Ok" and data.get("routes"):
                return [(pt[1], pt[0]) for pt in data["routes"][0]["geometry"]["coordinates"]]
        except Exception:
            time.sleep(0.45 * (attempt + 1))
    return None


def snap_direction_to_roads(stop_coords):
    # Remove consecutive duplicate coordinates
    dedup = []
    for lat, lng in stop_coords:
        if not dedup or haversine(dedup[-1][0], dedup[-1][1], lat, lng) > 4:
            dedup.append((lat, lng))
    if len(dedup) < 2:
        return None

    stitched = []
    chunk_size = 28
    i = 0
    while i < len(dedup) - 1:
        end = min(len(dedup), i + chunk_size)
        chunk = dedup[i:end]
        pts = fetch_osrm_chunk(chunk)
        if not pts:
            pts = chunk
        if stitched and pts:
            stitched.extend(pts[1:])
        else:
            stitched.extend(pts)
        if end >= len(dedup):
            break
        i = end - 1
        time.sleep(0.08)

    if len(stitched) < 2:
        return None
    return rdp_simplify(stitched, eps=0.000035)


def is_in_imperia(lat, lng):
    return 43.83 <= lat <= 43.96 and 7.95 <= lng <= 8.12


def build_osrm_road_shapes():
    print("1/4 Snapping Imperia bus routes onto real streets via OSRM...")
    buses = json.loads(BUSES_PATH.read_text(encoding="utf-8"))
    shapes = json.loads(SHAPES_PATH.read_text(encoding="utf-8")) if SHAPES_PATH.exists() else {}
    stops_map = buses.get("stops", {})

    jobs = []
    for r_idx, route in enumerate(buses.get("routes", [])):
        sn = route.get("shortName", str(r_idx))
        for d_idx, d in enumerate(route.get("directions", [])):
            sids = d.get("stopIds", [])
            coords = [(stops_map[sid]["lat"], stops_map[sid]["lng"]) for sid in sids if sid in stops_map]
            if len(coords) < 2:
                continue
            imp_hits = sum(1 for lat, lng in coords if is_in_imperia(lat, lng))
            if imp_hits < 2:
                continue
            key = f"osrm_{re.sub(r'[^A-Za-z0-9_-]', '_', sn)}_{d_idx}"
            if key in shapes and len(shapes[key]) >= len(coords) * 2:
                d["shapeId"] = key
                continue
            jobs.append((r_idx, d_idx, sn, key, coords))

    print(f"   Snapping {len(jobs)} Imperia route directions to roads...")
    snapped_count = 0
    with ThreadPoolExecutor(max_workers=3) as pool:
        fut_map = {pool.submit(snap_direction_to_roads, coords): (r_idx, d_idx, sn, key, len(coords)) for r_idx, d_idx, sn, key, coords in jobs}
        for fut in as_completed(fut_map):
            r_idx, d_idx, sn, key, n_stops = fut_map[fut]
            pts = fut.result()
            if pts and len(pts) >= 2:
                shapes[key] = pts
                buses["routes"][r_idx]["directions"][d_idx]["shapeId"] = key
                snapped_count += 1
                if snapped_count % 15 == 0 or snapped_count == len(jobs):
                    print(f"   Progress: {snapped_count}/{len(jobs)} directions snapped")

    # Prune old unused non-OSRM shapes so JSON stays fast and light
    used_ids = {
        d.get("shapeId")
        for r in buses.get("routes", [])
        for d in r.get("directions", [])
        if d.get("shapeId")
    }
    shapes = {k: v for k, v in shapes.items() if k in used_ids}

    BUSES_PATH.write_text(json.dumps(buses, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    SHAPES_PATH.write_text(json.dumps(shapes, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    size_kb = SHAPES_PATH.stat().st_size / 1024

    # Audit Line 12 road point density
    l12_pts = [
        len(shapes.get(d.get("shapeId", ""), []))
        for r in buses["routes"] if r.get("shortName") == "12"
        for d in r.get("directions", [])
    ]
    print(f"   OK: Saved {len(shapes)} road shapes ({size_kb:.0f} KB). Bus 12 road vertices per direction: {l12_pts}")


def patch_app_js():
    print("2/4 Updating js/app.js (road-snapping fallback + 200m Start Ride gate + GPS resilience)...")
    p = Path("js/app.js")
    js = p.read_text(encoding="utf-8")

    # A. Upgrade shapes loader + add browser OSRM fallback
    m_shapes = re.search(
        r"let shapesById = \{\};[\s\S]*?(?=// ==================== FUZZY & ALIAS SEARCH HELPERS ====================)",
        js,
    )
    assert m_shapes, "Could not locate shapesById block in js/app.js"

    new_shapes_block = r'''let shapesById = {};
const osrmRouteCache = new Map();

const shapesPromise = fetch("data/imperia-shapes.json")
  .then((res) => (res.ok ? res.json() : {}))
  .then((data) => {
    shapesById = data || {};
    const target = state.activeRoute || state.previewRoute;
    if (target && target.shapeId && !target._roadSnapped) {
      const sliced = sliceShapeForStops(target.shapeId, target.orderedStops, !!target.isFullLine);
      if (sliced) {
        target.shapeCoords = sliced;
        target._roadSnapped = String(target.shapeId).startsWith("osrm_");
        if (state.activeTab === "home" && state.previewRoute === target) previewRouteOnHomeMap(target);
        else if (state.activeTab === "maps" && state.activeRoute === target) renderRouteOnFullMap(target, true);
      }
    }
  })
  .catch(() => {});

function getFullShapeCoords(shapeId, orderedStops) {
  const shape = shapeId ? shapesById[shapeId] : null;
  if (Array.isArray(shape) && shape.length >= 2) return shape;
  return (orderedStops || []).map((s) => [s.lat, s.lng]);
}

function findClosestShapeIndices(shape, lat, lng, maxDistM = 280) {
  const hits = [];
  let bestIdx = 0;
  let bestD = Infinity;
  let inZone = false;
  let zoneBestIdx = -1;
  let zoneBestD = Infinity;

  for (let i = 0; i < shape.length; i++) {
    const d = getDistanceMeters(lat, lng, shape[i][0], shape[i][1]);
    if (d < bestD) {
      bestD = d;
      bestIdx = i;
    }
    if (d <= maxDistM) {
      if (!inZone) {
        inZone = true;
        zoneBestIdx = i;
        zoneBestD = d;
      } else if (d < zoneBestD) {
        zoneBestIdx = i;
        zoneBestD = d;
      }
    } else if (inZone) {
      hits.push({ idx: zoneBestIdx, dist: zoneBestD });
      inZone = false;
    }
  }
  if (inZone) hits.push({ idx: zoneBestIdx, dist: zoneBestD });
  if (hits.length === 0) hits.push({ idx: bestIdx, dist: bestD });
  return hits;
}

function sliceShapeForStops(shapeId, orderedStops, fullLine = false) {
  const shape = shapeId ? shapesById[shapeId] : null;
  if (!Array.isArray(shape) || shape.length < 2) return null;
  if (fullLine || !orderedStops || orderedStops.length < 2) return shape;

  const board = orderedStops[0];
  const drop = orderedStops[orderedStops.length - 1];
  const mid = orderedStops[Math.floor(orderedStops.length / 2)];

  const startHits = findClosestShapeIndices(shape, board.lat, board.lng, 320);
  const endHits = findClosestShapeIndices(shape, drop.lat, drop.lng, 320);

  let bestPair = null;
  let bestCost = Infinity;

  for (const s of startHits) {
    for (const e of endHits) {
      if (e.idx <= s.idx) continue;
      let midPenalty = 0;
      if (orderedStops.length >= 3) {
        let minMid = Infinity;
        const step = Math.max(1, Math.floor((e.idx - s.idx) / 28));
        for (let k = s.idx; k <= e.idx; k += step) {
          const dm = getDistanceMeters(mid.lat, mid.lng, shape[k][0], shape[k][1]);
          if (dm < minMid) minMid = dm;
        }
        midPenalty = minMid * 1.4;
      }
      const cost = s.dist + e.dist + midPenalty;
      if (cost < bestCost) {
        bestCost = cost;
        bestPair = [s.idx, e.idx];
      }
    }
  }

  if (!bestPair) return null;
  const sliced = shape.slice(bestPair[0], bestPair[1] + 1);
  return sliced.length >= 2 ? sliced : null;
}

function isRoadDetailed(coords, orderedStops) {
  if (!Array.isArray(coords) || coords.length < 2) return false;
  if (!orderedStops || orderedStops.length < 2) return coords.length >= 4;
  return coords.length >= Math.max(orderedStops.length + 3, Math.round(orderedStops.length * 1.6));
}

async function snapStopsToRoadsOSRM(orderedStops) {
  if (!orderedStops || orderedStops.length < 2) return null;
  const key = orderedStops.map((s) => s.id || `${s.lat.toFixed(4)},${s.lng.toFixed(4)}`).join("|");
  if (osrmRouteCache.has(key)) return osrmRouteCache.get(key);

  const dedup = [];
  for (const s of orderedStops) {
    if (!dedup.length || getDistanceMeters(dedup[dedup.length - 1].lat, dedup[dedup.length - 1].lng, s.lat, s.lng) > 5) {
      dedup.push(s);
    }
  }
  if (dedup.length < 2) return null;

  const stitched = [];
  const chunkSize = 25;
  for (let i = 0; i < dedup.length - 1; ) {
    const end = Math.min(dedup.length, i + chunkSize);
    const chunk = dedup.slice(i, end);
    const coordStr = chunk.map((s) => `${s.lng.toFixed(6)},${s.lat.toFixed(6)}`).join(";");
    const url = `https://router.project-osrm.org/route/v1/driving/${coordStr}?overview=full&geometries=geojson&continue_straight=true`;
    try {
      const res = await fetch(url);
      if (!res.ok) return null;
      const data = await res.json();
      const geom = data?.routes?.[0]?.geometry?.coordinates;
      if (!Array.isArray(geom) || geom.length < 2) return null;
      const pts = geom.map(([lng, lat]) => [lat, lng]);
      if (stitched.length) stitched.push(...pts.slice(1));
      else stitched.push(...pts);
    } catch {
      return null;
    }
    if (end >= dedup.length) break;
    i = end - 1;
  }

  if (stitched.length >= 2) {
    osrmRouteCache.set(key, stitched);
    return stitched;
  }
  return null;
}

function ensureRoadSnappedRoute(route, surface) {
  if (!route || !route.orderedStops || route.orderedStops.length < 2) return;
  const isPrebakedOsrm = String(route.shapeId || "").startsWith("osrm_") && Array.isArray(route.shapeCoords) && route.shapeCoords.length >= 2;
  if (route._roadSnapped || isPrebakedOsrm || isRoadDetailed(route.shapeCoords, route.orderedStops)) {
    route._roadSnapped = true;
    return;
  }
  if (route._snappingInFlight) return;
  route._snappingInFlight = true;

  snapStopsToRoadsOSRM(route.orderedStops).then((pts) => {
    route._snappingInFlight = false;
    if (!pts || pts.length < 2) return;
    route.shapeCoords = pts;
    route._roadSnapped = true;
    const dangerIds = getDangerStopIdsForRoute(route);
    if (surface === "home" && state.activeTab === "home" && state.previewRoute === route) {
      mapCtrl.renderRoute(route.orderedStops, dangerIds, {
        animate: false,
        walkFrom: route.walkOrigin || null,
        shapeCoords: pts
      });
      mapCtrl.renderPings(getActivePings());
    } else if (surface === "maps" && state.activeTab === "maps" && state.activeRoute === route) {
      mapCtrl.renderRoute(route.orderedStops, dangerIds, {
        animate: false,
        walkFrom: route.walkOrigin || null,
        shapeCoords: pts
      });
      mapCtrl.renderPings(getActivePings());
    }
  });
}

'''
    js = js[: m_shapes.start()] + new_shapes_block + js[m_shapes.end() :]

    # B. Hook ensureRoadSnappedRoute in previewRouteOnHomeMap
    old_prev = """  mapCtrl.renderRoute(route.orderedStops, dangerIds, {
    animate: true,
    walkFrom: route.walkOrigin || null,
    shapeCoords: route.shapeCoords || sliceShapeForStops(route.shapeId, route.orderedStops, !!route.isFullLine)
  });"""
    new_prev = """  if (!route.shapeCoords) {
    route.shapeCoords = sliceShapeForStops(route.shapeId, route.orderedStops, !!route.isFullLine);
  }
  mapCtrl.renderRoute(route.orderedStops, dangerIds, {
    animate: true,
    walkFrom: route.walkOrigin || null,
    shapeCoords: route.shapeCoords
  });
  ensureRoadSnappedRoute(route, "home");"""
    if old_prev in js:
        js = js.replace(old_prev, new_prev, 1)

    # C. Hook ensureRoadSnappedRoute and syncLiveRideUI in renderRouteOnFullMap
    old_full = """  if (redrawRoute) {
    mapCtrl.renderRoute(stops, dangerStopIds, {
      animate: true,
      walkFrom: route.walkOrigin || null,
      shapeCoords: route.shapeCoords || sliceShapeForStops(route.shapeId, stops, !!route.isFullLine)
    });
  }"""
    new_full = """  if (!route.shapeCoords) {
    route.shapeCoords = sliceShapeForStops(route.shapeId, stops, !!route.isFullLine);
  }
  if (redrawRoute) {
    mapCtrl.renderRoute(stops, dangerStopIds, {
      animate: true,
      walkFrom: route.walkOrigin || null,
      shapeCoords: route.shapeCoords
    });
  }
  ensureRoadSnappedRoute(route, "maps");"""
    if old_full in js:
        js = js.replace(old_full, new_full, 1)

    # Sync Start Ride proximity lock whenever route HUD opens
    old_hud_show = """  hud.classList.remove("hidden");
}"""
    new_hud_show = """  hud.classList.remove("hidden");
  syncLiveRideUI();
  refreshRideProximityCheck();
}"""
    if "refreshRideProximityCheck();" not in js:
        assert old_hud_show in js, "Could not locate hud.classList.remove in renderRouteOnFullMap"
        js = js.replace(old_hud_show, new_hud_show, 1)

    # D. Replace Live "Start Ride" section with 200m proximity gate & resilient GPS
    ride_marker = '// ==================== LIVE "START RIDE" JOURNEY TRACKER ===================='
    assert ride_marker in js, "Could not locate LIVE START RIDE marker in js/app.js"
    js = js[: js.index(ride_marker)].rstrip() + "\n\n" + r'''// ==================== LIVE "START RIDE" JOURNEY TRACKER ====================
const RIDE_BOARD_MAX_M = 200;
const RIDE_ROUTE_MAX_M = 150;
const RIDE_STOP_HERE_M = 140;

state.liveRide = {
  active: false,
  watchId: null,
  routeShort: null,
  followGps: true,
  currentStopIdx: 0,
  warnedDangerIds: new Set(),
  arrivedNotified: false,
  hasLiveFix: false
};

const hudRideBtn = document.getElementById("hud-ride-btn");
const hudRideStatusEl = document.getElementById("hud-ride-status");
const hudRideStatusText = document.getElementById("hud-ride-status-text");

function formatMetersShort(m) {
  return m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`;
}

function evaluateRideEligibility(route, coords) {
  if (!route || !route.orderedStops?.length) {
    return { eligible: false, reason: "no-route" };
  }
  if (!coords || typeof coords.lat !== "number") {
    return { eligible: false, reason: "no-gps", boardName: route.orderedStops[0].name };
  }

  const board = route.orderedStops[0];
  const distToBoard = getDistanceMeters(coords.lat, coords.lng, board.lat, board.lng);

  let minDistToRoute = distToBoard;
  for (const s of route.orderedStops) {
    const d = getDistanceMeters(coords.lat, coords.lng, s.lat, s.lng);
    if (d < minDistToRoute) minDistToRoute = d;
  }
  if (Array.isArray(route.shapeCoords)) {
    const step = Math.max(1, Math.floor(route.shapeCoords.length / 80));
    for (let i = 0; i < route.shapeCoords.length; i += step) {
      const d = getDistanceMeters(coords.lat, coords.lng, route.shapeCoords[i][0], route.shapeCoords[i][1]);
      if (d < minDistToRoute) minDistToRoute = d;
    }
  }

  const eligible = distToBoard <= RIDE_BOARD_MAX_M || minDistToRoute <= RIDE_ROUTE_MAX_M;
  return {
    eligible,
    reason: eligible ? "ok" : "too-far",
    distToBoard: Math.round(distToBoard),
    minDistToRoute: Math.round(minDistToRoute),
    boardName: board.name
  };
}

function syncLiveRideUI() {
  if (!hudRideBtn || !hudRideStatusEl) return;
  const active = !!state.liveRide.active;

  if (active) {
    hudRideBtn.disabled = false;
    hudRideBtn.textContent = "End ride";
    hudRideBtn.classList.remove("btn-primary");
    hudRideBtn.classList.add("btn-danger");
    hudRideStatusEl.classList.remove("hidden", "is-locked");
    return;
  }

  hudRideBtn.classList.remove("btn-danger");
  hudRideBtn.classList.add("btn-primary");

  const check = evaluateRideEligibility(state.activeRoute, state.userCoords);
  if (check.reason === "no-gps") {
    hudRideBtn.disabled = false;
    hudRideBtn.textContent = "Check location to start ride";
    hudRideStatusEl.classList.remove("hidden");
    hudRideStatusEl.classList.add("is-locked");
    hudRideStatusText.textContent = `Must be within ${RIDE_BOARD_MAX_M} m of ${check.boardName} to start`;
  } else if (!check.eligible) {
    hudRideBtn.disabled = true;
    hudRideBtn.textContent = `Too far to start (${formatMetersShort(check.distToBoard)} away)`;
    hudRideStatusEl.classList.remove("hidden");
    hudRideStatusEl.classList.add("is-locked");
    hudRideStatusText.textContent = `Move within ${RIDE_BOARD_MAX_M} m of ${check.boardName} to start live ride`;
  } else {
    hudRideBtn.disabled = false;
    hudRideBtn.textContent = "Start ride";
    hudRideStatusEl.classList.add("hidden");
    hudRideStatusEl.classList.remove("is-locked");
  }
}

function refreshRideProximityCheck() {
  if (!navigator.geolocation || state.liveRide.active || !state.activeRoute) return;
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      state.userCoords = { lat: pos.coords.latitude, lng: pos.coords.longitude };
      mapCtrl.setUserLocation(state.userCoords.lat, state.userCoords.lng, false);
      syncLiveRideUI();
    },
    () => {},
    { enableHighAccuracy: false, maximumAge: 15000, timeout: 8000 }
  );
}

function updateLiveRideFromCoords(lat, lng) {
  const route = state.activeRoute;
  if (!state.liveRide.active || !route || !route.orderedStops?.length) return;

  const stops = route.orderedStops;
  state.userCoords = { lat, lng };
  state.liveRide.hasLiveFix = true;
  mapCtrl.setUserLocation(lat, lng, state.liveRide.followGps);

  // Find nearest stop along this route, preferring forward progression
  let bestIdx = state.liveRide.currentStopIdx;
  let bestScore = Infinity;
  let realNearestDist = Infinity;
  for (let i = 0; i < stops.length; i++) {
    const d = getDistanceMeters(lat, lng, stops[i].lat, stops[i].lng);
    if (d < realNearestDist) realNearestDist = d;
    const backwardBias = i < state.liveRide.currentStopIdx ? 95 : 0;
    if (d + backwardBias < bestScore) {
      bestScore = d + backwardBias;
      bestIdx = i;
    }
  }

  state.liveRide.currentStopIdx = bestIdx;
  const currStop = stops[bestIdx];
  const nextStop = stops[bestIdx + 1] || null;
  const destStop = stops[stops.length - 1];
  const distToCurr = Math.round(getDistanceMeters(lat, lng, currStop.lat, currStop.lng));
  const distToDest = Math.round(getDistanceMeters(lat, lng, destStop.lat, destStop.lng));
  const stopsLeft = Math.max(0, stops.length - 1 - bestIdx);
  const atCurrStop = distToCurr <= RIDE_STOP_HERE_M;

  document.getElementById("hud-board-label").textContent = atCurrStop ? "Current stop" : "Nearest stop";
  document.getElementById("hud-current-stop").textContent = currStop.name;
  document.getElementById("hud-next-stop").textContent = nextStop ? nextStop.name : "Destination reached";

  if (realNearestDist > 420) {
    hudRideStatusText.textContent = `Off route (${formatMetersShort(realNearestDist)} away) · Toward ${destStop.name}`;
  } else if (distToDest <= 110 && (bestIdx >= stops.length - 2 || stops.length <= 2)) {
    hudRideStatusText.textContent = `Arrived near ${destStop.name}`;
    if (!state.liveRide.arrivedNotified) {
      state.liveRide.arrivedNotified = true;
      showToast(`Arrived near ${destStop.name}`);
    }
  } else {
    const stopWord = stopsLeft === 1 ? "stop" : "stops";
    hudRideStatusText.textContent = `Live · ${stopsLeft} ${stopWord} left · ${formatMetersShort(distToDest)} to ${destStop.name}`;
  }

  const dangerStopIds = getDangerStopIdsForRoute(route);
  const stopListEl = document.getElementById("hud-stop-list");
  if (stopListEl) {
    stopListEl.innerHTML = stops
      .map((s, idx) => {
        const isDanger = dangerStopIds.has(s.id);
        const isHere = idx === bestIdx && atCurrStop;
        const cls = [
          isDanger ? "is-danger" : "",
          idx < bestIdx ? "is-passed" : "",
          isHere ? "is-current" : ""
        ].filter(Boolean).join(" ");
        const tag = isHere
          ? "Here"
          : idx === stops.length - 1
            ? "Exit"
            : isDanger
              ? "Alert"
              : idx < bestIdx
                ? "Passed"
                : idx === 0
                  ? "Board"
                  : "";
        return `<li class="${cls}"><span>${escapeHtml(s.name)}</span><span class="meta-text">${tag}</span></li>`;
      })
      .join("");
  }

  for (let look = bestIdx; look <= Math.min(stops.length - 1, bestIdx + 2); look++) {
    const upcoming = stops[look];
    if (dangerStopIds.has(upcoming.id) && !state.liveRide.warnedDangerIds.has(upcoming.id)) {
      state.liveRide.warnedDangerIds.add(upcoming.id);
      const ahead = look - bestIdx;
      showToast(
        ahead === 0
          ? `Alert right at ${upcoming.name}`
          : `Alert ${ahead} stop${ahead > 1 ? "s" : ""} ahead at ${upcoming.name}`
      );
    }
  }
}

function attachRideWatcher(highAccuracy = true) {
  if (state.liveRide.watchId !== null) {
    navigator.geolocation.clearWatch(state.liveRide.watchId);
    state.liveRide.watchId = null;
  }
  state.liveRide.watchId = navigator.geolocation.watchPosition(
    (pos) => updateLiveRideFromCoords(pos.coords.latitude, pos.coords.longitude),
    (err) => {
      if (highAccuracy && err?.code === 3) {
        // High-accuracy GPS timed out indoors -> fall back cleanly to standard location
        attachRideWatcher(false);
        return;
      }
      if (!state.liveRide.hasLiveFix) {
        hudRideStatusText.textContent = "Waiting for GPS lock...";
      }
    },
    {
      enableHighAccuracy: highAccuracy,
      maximumAge: highAccuracy ? 5000 : 12000,
      timeout: highAccuracy ? 12000 : 20000
    }
  );
}

function beginVerifiedLiveRide(coords) {
  const check = evaluateRideEligibility(state.activeRoute, coords);
  if (!check.eligible) {
    syncLiveRideUI();
    showToast(`You're ${formatMetersShort(check.distToBoard)} from ${check.boardName}. Move within ${RIDE_BOARD_MAX_M} m to start.`);
    return;
  }

  state.liveRide.active = true;
  state.liveRide.routeShort = state.activeRoute.shortName;
  state.liveRide.followGps = true;
  state.liveRide.currentStopIdx = 0;
  state.liveRide.warnedDangerIds = new Set();
  state.liveRide.arrivedNotified = false;
  state.liveRide.hasLiveFix = false;
  syncLiveRideUI();
  updateLiveRideFromCoords(coords.lat, coords.lng);
  attachRideWatcher(true);
  showToast(`Tracking Bus ${state.activeRoute.shortName} live`);
}

function startLiveRide() {
  if (!state.activeRoute) return;
  if (!navigator.geolocation) {
    showToast("GPS is not supported on this device.");
    return;
  }

  // Always verify current distance before permitting ride start
  hudRideBtn.disabled = true;
  hudRideBtn.textContent = "Checking your distance...";

  navigator.geolocation.getCurrentPosition(
    (pos) => {
      state.userCoords = { lat: pos.coords.latitude, lng: pos.coords.longitude };
      mapCtrl.setUserLocation(state.userCoords.lat, state.userCoords.lng, false);
      beginVerifiedLiveRide(state.userCoords);
    },
    () => {
      if (state.userCoords) {
        beginVerifiedLiveRide(state.userCoords);
      } else {
        syncLiveRideUI();
        showToast("Turn on Location Services to start a live ride.");
      }
    },
    { enableHighAccuracy: true, maximumAge: 6000, timeout: 8000 }
  );
}

function stopLiveRide(notify = true) {
  if (state.liveRide.watchId !== null) {
    navigator.geolocation.clearWatch(state.liveRide.watchId);
    state.liveRide.watchId = null;
  }
  const wasActive = state.liveRide.active;
  state.liveRide.active = false;
  state.liveRide.routeShort = null;
  state.liveRide.hasLiveFix = false;
  syncLiveRideUI();
  if (wasActive && state.activeRoute) {
    renderRouteOnFullMap(state.activeRoute, false);
    if (notify) showToast("Ride tracking ended");
  }
}

function toggleLiveRide() {
  if (state.liveRide.active) stopLiveRide(true);
  else startLiveRide();
}

hudRideBtn?.addEventListener("click", toggleLiveRide);

if (mapCtrl?.map) {
  mapCtrl.map.on("dragstart", () => {
    if (state.liveRide.active) state.liveRide.followGps = false;
  });
}
document.getElementById("map-locate-btn")?.addEventListener("click", () => {
  if (state.liveRide.active) state.liveRide.followGps = true;
  setTimeout(syncLiveRideUI, 800);
});
'''

    p.write_text(js, encoding="utf-8")
    print("   OK: js/app.js updated.")


def patch_css_and_sw():
    print("3/4 Updating locked button styling in css/styles.css...")
    css_path = Path("css/styles.css")
    css = css_path.read_text(encoding="utf-8")
    marker = "/* ==================== LOCKED START RIDE STATE ===================="
    if marker in css:
        css = css[: css.index(marker)].rstrip()

    extra_css = """

/* ==================== LOCKED START RIDE STATE ==================== */
.hud-ride-btn:disabled {
  opacity: 0.58;
  cursor: not-allowed;
  background: rgba(142, 142, 147, 0.28);
  color: var(--text-secondary, #98989f);
  box-shadow: none;
}

.hud-ride-status.is-locked {
  background: rgba(142, 142, 147, 0.14);
  color: var(--text-secondary, #a1a1a6);
}

.hud-ride-status.is-locked .live-ride-dot {
  display: none;
}
"""
    css_path.write_text(css + extra_css, encoding="utf-8")

    print("4/4 Bumping sw.js cache cleanly...")
    sw_path = Path("sw.js")
    if sw_path.exists():
        sw = sw_path.read_text(encoding="utf-8")
        sw = re.sub(r"susnpc-v(\d+)", lambda m: f"susnpc-v{int(m.group(1)) + 1}", sw, count=1)
        sw_path.write_text(sw, encoding="utf-8")
    print("   OK: css/styles.css and sw.js updated.")


if __name__ == "__main__":
    build_osrm_road_shapes()
    patch_app_js()
    patch_css_and_sw()
    print("\nALL DONE: Imperia routes snapped to real roads and Start Ride gated to 200m.")
