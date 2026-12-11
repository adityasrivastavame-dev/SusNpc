import re
import subprocess
from pathlib import Path

MAP_PATH = Path("js/map.js")
APP_PATH = Path("js/app.js")
CSS_PATH = Path("css/styles.css")
SW_PATH = Path("sw.js")

backups = {
    p: p.read_text(encoding="utf-8")
    for p in (MAP_PATH, APP_PATH, CSS_PATH, SW_PATH)
    if p.exists()
}


def find_matching_brace(src: str, open_brace_idx: int) -> int:
    depth = 0
    mode = "code"
    i = open_brace_idx
    n = len(src)
    while i < n:
        ch = src[i]
        nxt = src[i + 1] if i + 1 < n else ""
        if mode == "code":
            if ch == "/" and nxt == "/":
                mode = "slc"
                i += 2
                continue
            if ch == "/" and nxt == "*":
                mode = "mlc"
                i += 2
                continue
            if ch == "'":
                mode = "sq"
            elif ch == '"':
                mode = "dq"
            elif ch == "`":
                mode = "tpl"
            elif ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1
                if depth == 0:
                    return i
        elif mode == "slc":
            if ch == "\n":
                mode = "code"
        elif mode == "mlc":
            if ch == "*" and nxt == "/":
                mode = "code"
                i += 2
                continue
        elif mode in ("sq", "dq", "tpl"):
            if ch == "\\":
                i += 2
                continue
            if (mode == "sq" and ch == "'") or (mode == "dq" and ch == '"') or (mode == "tpl" and ch == "`"):
                mode = "code"
        i += 1
    raise RuntimeError("Unbalanced braces while parsing JS file")


def patch_map_js():
    print("1/4 Patching js/map.js with directional navigation arrow & receding blue polyline...")
    src = MAP_PATH.read_text(encoding="utf-8")

    # Remove any previous run's injected block for clean idempotency
    start_tag = "  // ==================== LIVE RIDE NAVIGATION (MAP) ===================="
    end_tag = "  // ==================== END LIVE RIDE NAVIGATION (MAP) ===================="
    if start_tag in src and end_tag in src:
        s_i = src.index(start_tag)
        e_i = src.index(end_tag) + len(end_tag)
        src = src[:s_i].rstrip() + "\n" + src[e_i:].lstrip("\n")

    # Guard setUserLocation so background GPS ticks never draw a duplicate dot over the nav arrow
    if "if (this._rideNavActive)" not in src:
        m_set_user = re.search(r"setUserLocation\s*\([^)]*\)\s*\{", src)
        assert m_set_user, "Could not locate setUserLocation in js/map.js"
        guard = (
            "\n    if (this._rideNavActive) {\n"
            "      if (arguments[2]) this.focusRideNavigation();\n"
            "      return;\n"
            "    }"
        )
        src = src[: m_set_user.end()] + guard + src[m_set_user.end() :]

    # Ensure clearRoute also tears down any active nav arrow
    if "this.clearRideNavigation();" not in src:
        m_clear = re.search(r"clearRoute\s*\([^)]*\)\s*\{", src)
        if m_clear:
            src = src[: m_clear.end()] + "\n    this.clearRideNavigation();" + src[m_clear.end() :]

    # Find exact closing brace of class MapController
    m_cls = re.search(r"class\s+MapController\b[^{]*\{", src)
    assert m_cls, "Could not locate class MapController in js/map.js"
    cls_close_idx = find_matching_brace(src, m_cls.end() - 1)

    nav_methods = r'''

  // ==================== LIVE RIDE NAVIGATION (MAP) ====================
  _ensureRideNavLayer() {
    if (!this.map) return null;
    if (!this.rideNavLayer) {
      this.rideNavLayer = L.layerGroup().addTo(this.map);
    }
    return this.rideNavLayer;
  }

  _setStaticUserMarkerVisible(visible) {
    if (!this.map) return;
    const candidates = [this.userMarker, this.userDot, this.userLocationMarker, this.userLayer];
    for (const layer of candidates) {
      if (!layer) continue;
      if (typeof layer.setStyle === "function") {
        layer.setStyle({ opacity: visible ? 1 : 0, fillOpacity: visible ? 1 : 0 });
      } else if (typeof layer.setOpacity === "function") {
        layer.setOpacity(visible ? 1 : 0);
      } else if (typeof layer.eachLayer === "function") {
        layer.eachLayer((child) => {
          if (typeof child.setStyle === "function") {
            child.setStyle({ opacity: visible ? 1 : 0, fillOpacity: visible ? 1 : 0 });
          } else if (typeof child.setOpacity === "function") {
            child.setOpacity(visible ? 1 : 0);
          }
        });
      }
    }
  }

  _bearingDeg(lat1, lng1, lat2, lng2) {
    const r = Math.PI / 180;
    const p1 = lat1 * r;
    const p2 = lat2 * r;
    const dl = (lng2 - lng1) * r;
    const y = Math.sin(dl) * Math.cos(p2);
    const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
    return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
  }

  _unwrapNavAngle(prevAngle, targetAngle) {
    if (prevAngle === null || prevAngle === undefined || !Number.isFinite(prevAngle)) {
      return targetAngle;
    }
    const diff = ((((targetAngle - prevAngle) % 360) + 540) % 360) - 180;
    return prevAngle + diff;
  }

  _distM(lat1, lng1, lat2, lng2) {
    const R = 6371000;
    const r = Math.PI / 180;
    const dLat = (lat2 - lat1) * r;
    const dLng = (lng2 - lng1) * r;
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  _projectOntoPath(lat, lng, coords, lastSegIdx) {
    const n = coords.length;
    const cosLat = Math.cos((lat * Math.PI) / 180);

    const projectSeg = (i) => {
      const a = coords[i];
      const b = coords[i + 1];
      const ax = (a[1] - lng) * cosLat;
      const ay = a[0] - lat;
      const bx = (b[1] - lng) * cosLat;
      const by = b[0] - lat;
      const dx = bx - ax;
      const dy = by - ay;
      const lenSq = dx * dx + dy * dy;
      let t = lenSq > 1e-14 ? -(ax * dx + ay * dy) / lenSq : 0;
      t = Math.max(0, Math.min(1, t));
      const snapLat = a[0] + t * (b[0] - a[0]);
      const snapLng = a[1] + t * (b[1] - a[1]);
      const px = ax + t * dx;
      const py = ay + t * dy;
      const distM = Math.hypot(px, py) * 111320;
      return { segIdx: i, t, snapLat, snapLng, distM };
    };

    const hasPrev = Number.isInteger(lastSegIdx) && lastSegIdx >= 0 && lastSegIdx < n - 1;
    const winStart = hasPrev ? Math.max(0, lastSegIdx - 2) : 0;
    const winEnd = hasPrev ? Math.min(n - 2, lastSegIdx + 65) : n - 2;

    let best = null;
    let bestScore = Infinity;
    for (let i = winStart; i <= winEnd; i++) {
      const res = projectSeg(i);
      const backPenalty = hasPrev && i < lastSegIdx ? 28 : 0;
      const score = res.distM + backPenalty;
      if (score < bestScore) {
        bestScore = score;
        best = res;
      }
    }

    // Global recovery only if rider jumped far ahead (e.g. exiting a tunnel)
    if (hasPrev && (!best || best.distM > 140)) {
      let globalBest = null;
      for (let i = 0; i <= n - 2; i++) {
        const res = projectSeg(i);
        if (!globalBest || res.distM < globalBest.distM) globalBest = res;
      }
      if (globalBest && (!best || globalBest.distM + 40 < best.distM)) {
        best = globalBest;
      }
    }

    return best || { segIdx: 0, t: 0, snapLat: coords[0][0], snapLng: coords[0][1], distM: 0 };
  }

  _escapeNavText(str) {
    return String(str || "").replace(/[&<>"']/g, (ch) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[ch]));
  }

  updateRideNavigation(opts = {}) {
    if (!this.map) return;
    const {
      lat,
      lng,
      heading = null,
      speed = null,
      busShortName = "",
      shapeCoords = null,
      orderedStops = [],
      dangerStopIds = new Set(),
      currentStopIdx = 0,
      followGps = true,
      zoomIn = false
    } = opts;

    if (typeof lat !== "number" || typeof lng !== "number") return;
    const navLayer = this._ensureRideNavLayer();
    if (!navLayer) return;

    const coords =
      Array.isArray(shapeCoords) && shapeCoords.length >= 2
        ? shapeCoords
        : orderedStops.map((s) => [s.lat, s.lng]);
    if (coords.length < 2) return;

    const isDark = this.darkQuery?.matches;
    const routeColor = isDark ? "#0a84ff" : "#007aff";

    // Entering live navigation mode: remove full static blue line and hide static blue dot
    if (!this._rideNavActive) {
      this._rideNavActive = true;
      this.stopAnimation?.();
      this.routeLayer?.clearLayers();
      this._setStaticUserMarkerVisible(false);
      this._navSegIdx = null;
      this._navLastAngle = null;
      this._navPrevRawPos = null;
      this._navStopsSig = "";
    }

    // 1. Project GPS onto the road polyline monotonically so the blue line shortens as you advance
    const proj = this._projectOntoPath(lat, lng, coords, this._navSegIdx);
    const isSnapped = proj.distM <= 85;
    if (proj.distM <= 160 || this._navSegIdx === null) {
      this._navSegIdx = proj.segIdx;
    }

    const arrowLat = isSnapped ? proj.snapLat : lat;
    const arrowLng = isSnapped ? proj.snapLng : lng;

    // 2. Remaining blue route strictly ahead of the arrow (traveled portion disappears behind you)
    const remaining = [[proj.snapLat, proj.snapLng]];
    for (let i = proj.segIdx + 1; i < coords.length; i++) {
      remaining.push(coords[i]);
    }
    if (remaining.length < 2) {
      remaining.push(coords[coords.length - 1]);
    }

    if (!this._navRemainingLine) {
      this._navRemainingLine = L.polyline(remaining, {
        renderer: this.canvasRenderer,
        color: routeColor,
        weight: 5,
        opacity: 0.96,
        lineCap: "round",
        lineJoin: "round",
        smoothFactor: 0.35
      }).addTo(navLayer);
    } else {
      this._navRemainingLine.setLatLngs(remaining);
      this._navRemainingLine.setStyle({ color: routeColor });
    }

    // 3. Draw only upcoming stops (passed stops clear cleanly behind you)
    const dangerSig = Array.from(dangerStopIds || []).sort().join(",");
    const stopsSig = `${currentStopIdx}|${orderedStops.length}|${dangerSig}|${isDark ? 1 : 0}`;
    if (stopsSig !== this._navStopsSig) {
      this._navStopsSig = stopsSig;
      if (!this._navStopsLayer) {
        this._navStopsLayer = L.layerGroup().addTo(navLayer);
      } else {
        this._navStopsLayer.clearLayers();
      }
      orderedStops.forEach((stop, idx) => {
        if (idx < currentStopIdx) return;
        const isDanger = dangerStopIds?.has(stop.id);
        const isDest = idx === orderedStops.length - 1;
        L.circleMarker([stop.lat, stop.lng], {
          renderer: this.canvasRenderer,
          radius: isDanger ? 7 : isDest ? 6.5 : 3.5,
          color: isDanger ? "#c62828" : routeColor,
          weight: 2,
          fillColor: isDanger ? "#c62828" : "#ffffff",
          fillOpacity: 1
        })
          .bindPopup(`<strong>${this._escapeNavText(stop.name)}</strong>${isDanger ? "<br>Active alert reported here" : ""}`)
          .addTo(this._navStopsLayer);
      });
    }

    // 4. Compute smooth directional heading (road lookahead ~28m when on-route; GPS/motion bearing if off-route)
    let targetBearing = null;
    if (isSnapped && remaining.length >= 2) {
      let acc = 0;
      let lookPt = remaining[remaining.length - 1];
      for (let i = 1; i < remaining.length; i++) {
        acc += this._distM(remaining[i - 1][0], remaining[i - 1][1], remaining[i][0], remaining[i][1]);
        if (acc >= 28) {
          lookPt = remaining[i];
          break;
        }
      }
      if (this._distM(remaining[0][0], remaining[0][1], lookPt[0], lookPt[1]) >= 2) {
        targetBearing = this._bearingDeg(remaining[0][0], remaining[0][1], lookPt[0], lookPt[1]);
      }
    }
    if (targetBearing === null && typeof heading === "number" && Number.isFinite(heading) && (speed === null || speed > 1.0)) {
      targetBearing = heading;
    }
    if (targetBearing === null && this._navPrevRawPos) {
      const moved = this._distM(this._navPrevRawPos.lat, this._navPrevRawPos.lng, lat, lng);
      if (moved >= 5) {
        targetBearing = this._bearingDeg(this._navPrevRawPos.lat, this._navPrevRawPos.lng, lat, lng);
      }
    }
    if (targetBearing === null) {
      targetBearing = this._navLastAngle !== null ? this._navLastAngle : 0;
    }
    this._navPrevRawPos = { lat, lng };
    const smoothAngle = this._unwrapNavAngle(this._navLastAngle, targetBearing);
    this._navLastAngle = smoothAngle;

    // 5. Create or smoothly update the Google-Maps-style navigation arrow + Bus badge
    const busLabel = busShortName ? `Bus ${busShortName}` : "Live";
    if (!this._navArrowMarker) {
      const html = `
        <div class="ride-nav-wrap">
          <div class="ride-nav-bus-pill">${this._escapeNavText(busLabel)}</div>
          <div class="ride-nav-pulse"></div>
          <div class="ride-nav-puck">
            <div class="ride-nav-arrow-rotator" style="transform: rotate(${smoothAngle.toFixed(1)}deg);">
              <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
                <path d="M12 2.2L4.8 20.2L12 16.2L19.2 20.2L12 2.2Z" fill="${routeColor}" />
              </svg>
            </div>
          </div>
        </div>
      `;
      const icon = L.divIcon({
        className: "ride-nav-icon",
        html,
        iconSize: [44, 44],
        iconAnchor: [22, 22]
      });
      this._navArrowMarker = L.marker([arrowLat, arrowLng], {
        icon,
        interactive: false,
        zIndexOffset: 1000
      }).addTo(navLayer);
    } else {
      this._navArrowMarker.setLatLng([arrowLat, arrowLng]);
      const el = this._navArrowMarker.getElement();
      if (el) {
        const rot = el.querySelector(".ride-nav-arrow-rotator");
        if (rot) rot.style.transform = `rotate(${smoothAngle.toFixed(1)}deg)`;
        const pill = el.querySelector(".ride-nav-bus-pill");
        if (pill && pill.textContent !== busLabel) pill.textContent = busLabel;
      }
    }

    // 6. Follow camera smoothly along the route
    if (followGps) {
      if (zoomIn) {
        const targetZoom = Math.max(this.map.getZoom(), 16.5);
        this.map.setView([arrowLat, arrowLng], targetZoom, { animate: true, duration: 0.55 });
      } else {
        this.map.panTo([arrowLat, arrowLng], { animate: true, duration: 0.45 });
      }
    }
  }

  focusRideNavigation() {
    if (!this.map || !this._navArrowMarker) return;
    const pos = this._navArrowMarker.getLatLng();
    const targetZoom = Math.max(this.map.getZoom(), 16.5);
    this.map.setView(pos, targetZoom, { animate: true, duration: 0.45 });
  }

  clearRideNavigation() {
    this._rideNavActive = false;
    this._navRemainingLine = null;
    this._navStopsLayer = null;
    this._navArrowMarker = null;
    this._navSegIdx = null;
    this._navLastAngle = null;
    this._navPrevRawPos = null;
    this._navStopsSig = "";
    if (this.rideNavLayer) {
      this.rideNavLayer.clearLayers();
    }
    this._setStaticUserMarkerVisible(true);
  }
  // ==================== END LIVE RIDE NAVIGATION (MAP) ====================
'''

    src = src[:cls_close_idx].rstrip() + nav_methods + "\n" + src[cls_close_idx:]
    MAP_PATH.write_text(src, encoding="utf-8")
    print("   OK: js/map.js updated.")


def patch_app_js():
    print("2/4 Wiring live navigation arrow & receding blue line into js/app.js...")
    js = APP_PATH.read_text(encoding="utf-8")

    # 1. Prevent async road-snapping redraw from clobbering an active live ride
    old_async_maps = 'else if (surface === "maps" && state.activeTab === "maps" && state.activeRoute === route) {'
    new_async_maps = 'else if (surface === "maps" && state.activeTab === "maps" && state.activeRoute === route && !state.liveRide?.active) {'
    if old_async_maps in js:
        js = js.replace(old_async_maps, new_async_maps, 1)

    # 2. Prevent renderRouteOnFullMap from overwriting active live navigation when returning to Maps tab
    old_full_draw = """  if (redrawRoute) {
    mapCtrl.renderRoute(stops, dangerStopIds, {
      animate: true,
      walkFrom: route.walkOrigin || null,
      shapeCoords: route.shapeCoords
    });
  }"""
    new_full_draw = """  const isSameLiveRide = !!(state.liveRide?.active && state.liveRide.routeShort === route.shortName);
  if (redrawRoute && !isSameLiveRide) {
    mapCtrl.clearRideNavigation?.();
    mapCtrl.renderRoute(stops, dangerStopIds, {
      animate: true,
      walkFrom: route.walkOrigin || null,
      shapeCoords: route.shapeCoords
    });
  } else if (isSameLiveRide && state.userCoords) {
    updateLiveRideFromCoords(
      state.userCoords.lat,
      state.userCoords.lng,
      state.liveRide.lastHeading ?? null,
      state.liveRide.lastSpeed ?? null
    );
  }"""
    if "const isSameLiveRide =" not in js:
        assert old_full_draw in js, "Could not locate renderRoute block inside renderRouteOnFullMap in js/app.js"
        js = js.replace(old_full_draw, new_full_draw, 1)

    # 3. Replace LIVE "START RIDE" JOURNEY TRACKER section with Google-Maps-style nav integration
    ride_marker = '// ==================== LIVE "START RIDE" JOURNEY TRACKER ===================='
    assert ride_marker in js, "Could not locate LIVE START RIDE marker in js/app.js"

    new_live_ride = r'''// ==================== LIVE "START RIDE" JOURNEY TRACKER ====================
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
  hasLiveFix: false,
  hasZoomedIn: false,
  lastHeading: null,
  lastSpeed: null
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

function updateLiveRideFromCoords(lat, lng, heading = null, speed = null) {
  const route = state.activeRoute;
  if (!state.liveRide.active || !route || !route.orderedStops?.length) return;

  const stops = route.orderedStops;
  state.userCoords = { lat, lng };
  state.liveRide.hasLiveFix = true;
  if (typeof heading === "number" && Number.isFinite(heading)) state.liveRide.lastHeading = heading;
  if (typeof speed === "number" && Number.isFinite(speed)) state.liveRide.lastSpeed = speed;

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
  const dangerStopIds = getDangerStopIdsForRoute(route);

  // Update Google-Maps-style directional arrow + bus badge + receding blue road line
  const shouldZoomIn = !state.liveRide.hasZoomedIn;
  state.liveRide.hasZoomedIn = true;
  mapCtrl.updateRideNavigation({
    lat,
    lng,
    heading: state.liveRide.lastHeading,
    speed: state.liveRide.lastSpeed,
    busShortName: route.shortName,
    shapeCoords: route.shapeCoords || stops.map((s) => [s.lat, s.lng]),
    orderedStops: stops,
    dangerStopIds,
    currentStopIdx: bestIdx,
    followGps: state.liveRide.followGps,
    zoomIn: shouldZoomIn
  });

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
    hudRideStatusText.textContent = `On Bus ${route.shortName} · ${stopsLeft} ${stopWord} left · ${formatMetersShort(distToDest)} to ${destStop.name}`;
  }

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
    (pos) =>
      updateLiveRideFromCoords(
        pos.coords.latitude,
        pos.coords.longitude,
        pos.coords.heading,
        pos.coords.speed
      ),
    (err) => {
      if (highAccuracy && err?.code === 3) {
        attachRideWatcher(false);
        return;
      }
      if (!state.liveRide.hasLiveFix) {
        hudRideStatusText.textContent = "Waiting for GPS lock...";
      }
    },
    {
      enableHighAccuracy: highAccuracy,
      maximumAge: highAccuracy ? 3000 : 10000,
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
  state.liveRide.hasZoomedIn = false;
  state.liveRide.lastHeading = null;
  state.liveRide.lastSpeed = null;
  syncLiveRideUI();
  updateLiveRideFromCoords(coords.lat, coords.lng, coords.heading ?? null, coords.speed ?? null);
  attachRideWatcher(true);
  showToast(`Navigating on Bus ${state.activeRoute.shortName}`);
}

function startLiveRide() {
  if (!state.activeRoute) return;
  if (!navigator.geolocation) {
    showToast("GPS is not supported on this device.");
    return;
  }

  hudRideBtn.disabled = true;
  hudRideBtn.textContent = "Checking your distance...";

  navigator.geolocation.getCurrentPosition(
    (pos) => {
      state.userCoords = { lat: pos.coords.latitude, lng: pos.coords.longitude };
      beginVerifiedLiveRide({
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
        heading: pos.coords.heading,
        speed: pos.coords.speed
      });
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
  state.liveRide.hasZoomedIn = false;
  mapCtrl.clearRideNavigation?.();
  syncLiveRideUI();
  if (wasActive && state.activeRoute) {
    renderRouteOnFullMap(state.activeRoute, true);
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
  if (state.liveRide.active) {
    state.liveRide.followGps = true;
    mapCtrl.focusRideNavigation?.();
    return;
  }
  setTimeout(syncLiveRideUI, 800);
});
'''

    js = js[: js.index(ride_marker)].rstrip() + "\n\n" + new_live_ride
    APP_PATH.write_text(js, encoding="utf-8")
    print("   OK: js/app.js updated.")


def patch_css_and_sw():
    print("3/4 Adding navigation arrow & bus badge styling in css/styles.css...")
    css = CSS_PATH.read_text(encoding="utf-8")
    marker = "/* ==================== LIVE RIDE NAVIGATION ARROW ===================="
    if marker in css:
        css = css[: css.index(marker)].rstrip()

    nav_css = """

/* ==================== LIVE RIDE NAVIGATION ARROW ==================== */
.ride-nav-icon {
  background: transparent;
  border: none;
  overflow: visible !important;
  pointer-events: none;
}

.ride-nav-wrap {
  position: relative;
  width: 44px;
  height: 44px;
  display: flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
}

.ride-nav-bus-pill {
  position: absolute;
  bottom: 46px;
  left: 50%;
  transform: translateX(-50%);
  padding: 4px 10px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 700;
  letter-spacing: 0.01em;
  white-space: nowrap;
  color: #ffffff;
  background: rgba(20, 20, 24, 0.9);
  border: 1px solid rgba(255, 255, 255, 0.18);
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.35);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
}

@media (prefers-color-scheme: light) {
  .ride-nav-bus-pill {
    color: #1d1d1f;
    background: rgba(255, 255, 255, 0.94);
    border: 1px solid rgba(0, 0, 0, 0.08);
    box-shadow: 0 4px 14px rgba(0, 0, 0, 0.16);
  }
}

.ride-nav-pulse {
  position: absolute;
  width: 44px;
  height: 44px;
  border-radius: 50%;
  background: rgba(10, 132, 255, 0.24);
  animation: navPuckPulse 2s ease-out infinite;
}

@keyframes navPuckPulse {
  0% { transform: scale(0.75); opacity: 0.75; }
  100% { transform: scale(1.65); opacity: 0; }
}

.ride-nav-puck {
  position: relative;
  width: 36px;
  height: 36px;
  border-radius: 50%;
  background: #ffffff;
  border: 2.5px solid #0a84ff;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.32);
  display: flex;
  align-items: center;
  justify-content: center;
}

.ride-nav-arrow-rotator {
  display: flex;
  align-items: center;
  justify-content: center;
  transition: transform 0.35s linear;
  will-change: transform;
}
"""
    CSS_PATH.write_text(css + nav_css, encoding="utf-8")

    print("4/4 Bumping sw.js cache version...")
    if SW_PATH.exists():
        sw = SW_PATH.read_text(encoding="utf-8")
        sw = re.sub(r"susnpc-v(\d+)", lambda m: f"susnpc-v{int(m.group(1)) + 1}", sw, count=1)
        SW_PATH.write_text(sw, encoding="utf-8")
    print("   OK: css/styles.css and sw.js updated.")


def verify_js():
    for path in ("js/map.js", "js/app.js"):
        res = subprocess.run(["node", "--check", path], capture_output=True, text=True)
        if res.returncode != 0:
            raise RuntimeError(f"Syntax error in {path}:\n{res.stderr}")
    print("JS SYNTAX OK: js/map.js and js/app.js verified cleanly.")


if __name__ == "__main__":
    try:
        patch_map_js()
        patch_app_js()
        patch_css_and_sw()
        verify_js()
        print("\nALL DONE: Test locally on Live Server before pushing.")
    except Exception as err:
        print(f"\nERROR: {err}\nRolling back all modified files so nothing is broken...")
        for p, orig in backups.items():
            p.write_text(orig, encoding="utf-8")
        raise
