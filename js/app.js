import { renderPass, resetPass, subscribePass } from "./pass.js";
import { MapController } from "./map.js";
import { mountCoast } from "./riviera.js";
import { drawNetwork } from "./network.js";
import { departures, imperiaTime } from "./timetable.mjs";

const byId = id => document.getElementById(id);
mountCoast(byId("riviera"), byId("drive"), byId("light"));
let fb = {};
const firebaseReady = import("./firebase.js").catch(() => ({}));

const FREEZE_MS = 15 * 60 * 1000;
const PING_TTL_MS = 30 * 60 * 1000;
const CONFIRM_RADIUS_M = 500;

const BOARDING_WALK_MAX_M = 1500;
const DEST_WALK_MAX_M = 850;
const PLACE_CENTROID_RADIUS_M = 2400;
const NEARBY_DEPARTURES_RADIUS_M = 1100;

const BUS_SPEED_MPS = 3.6;
const STOP_SPEED_MPS = 1.1;
const EXIT_DWELL_MS = 18000;
const KNOWN_STOP_RADIUS_M = 95;
const CANDIDATE_CLUSTER_M = 80;
const REQUIRED_STOP_VOTES = 3;

const PHOTON_BBOX = "7.45,43.75,8.20,44.18";

const BLOCKED_TERMS_RE = /\b(fuck|shit|bitch|asshole|bastard|cunt|whore|slut|retard|faggot|nigger|nigga|kike|spic|chink|tranny|kill yourself|kys|die|hate all|scum|vaffanculo|stronzo|merda|puttana|troia|coglione|frocio|negro|zingaro|terrone)\b/i;

const state = {
  stopsById: new Map(),
  routesByShort: new Map(),
  timings: {},
  baseStopsList: [],
  stopsList: [],
  uniqueStops: [],
  routes: [],
  userCoords: null,
  fromStop: null,
  toStop: null,
  previewRoute: null,
  activeRoute: null,
  foundStop: null,
  foundBus: null,
  activeTab: "home",
  lastMainTab: "home",
  authMode: "signin", // "signin" | "signup"
  communityType: "feature",
  communityFilter: "all",
  user: null,
  pings: [],
  communityStops: [],
  communityPosts: [],
  lastPingAt: 0,
  pendingAction: null,
  unsubUserProfile: null,
  unsubRewards: null,
  rewards: { earned: 0, pending: 0, approved: 0, history: [] },

  tracker: {
    watchId: null,
    wasMoving: false,
    inferredLine: null,
    recentPoints: [],
    lastPos: null,
    stoppedSince: null,
    lastPromptAt: 0,
    pendingSpot: null
  }
};

const mapCtrl = new MapController("map");
let shapesById = {};
let roadSegments = {};
let roadSegmentsLoaded = false;

const shapesPromise = fetch("data/imperia-shapes.json?v=4")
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
      } else if (surface === "maps" && state.activeTab === "maps" && state.activeRoute === route && !state.liveRide?.active) {
        renderRouteOnFullMap(route, true);
      }
    };
    if (state.previewRoute) rerenderTarget(state.previewRoute, "home");
    if (state.activeRoute) rerenderTarget(state.activeRoute, "maps");
    refreshNetwork();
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
  const path = `/${a.lng.toFixed(6)},${a.lat.toFixed(6)};${b.lng.toFixed(6)},${b.lat.toFixed(6)}?overview=full&geometries=geojson&continue_straight=true`;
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

// ==================== FUZZY & ALIAS SEARCH HELPERS ====================
const IMPERIA_CENTER = { lat: 43.886, lng: 8.033 };
const SEARCH_ALIASES = {
  uni: ["universita", "nizza"],
  university: ["universita", "nizza"],
  unige: ["universita", "nizza"],
  campus: ["universita", "nizza"],
  college: ["universita", "nizza"],
  commune: ["comune", "municipio", "matteotti"],
  comune: ["comune", "municipio", "matteotti"],
  municipality: ["comune", "municipio", "matteotti"],
  "town hall": ["comune", "municipio", "matteotti"],
  "city hall": ["comune", "municipio", "matteotti"],
  station: ["stazione", "fs"],
  train: ["stazione", "fs"],
  railway: ["stazione", "fs"],
  hospital: ["ospedale"],
  dante: ["dante", "nannollo"],
  oneglia: ["oneglia", "dante", "nannollo"],
  beach: ["mare", "spiaggia", "marina", "prino"]
};

function normSearchText(str) {
  return String(str || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9/\s]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function squashDoubleLetters(str) {
  return str.replace(/([a-z])\1+/g, "$1");
}

function boundedEditDistance(a, b, maxEdits = 2) {
  if (Math.abs(a.length - b.length) > maxEdits) return maxEdits + 1;
  if (a === b) return 0;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const curr = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const val = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      curr.push(val);
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxEdits) return maxEdits + 1;
    prev = curr;
  }
  return prev[b.length];
}

function scoreFuzzyToken(token, hayNorm, haySquashed, wordsNorm, wordsSquashed) {
  const tSq = squashDoubleLetters(token);
  if (hayNorm.includes(token)) {
    const isWordStart = wordsNorm.some((w) => w.startsWith(token));
    return isWordStart ? 82 : 68;
  }
  if (tSq.length >= 3 && haySquashed.includes(tSq)) {
    const isWordStart = wordsSquashed.some((w) => w.startsWith(tSq));
    return isWordStart ? 74 : 62;
  }
  if (token.length >= 4) {
    const maxErr = token.length >= 7 ? 2 : 1;
    let bestErr = maxErr + 1;
    for (let i = 0; i < wordsNorm.length; i++) {
      const w = wordsNorm[i];
      const wSq = wordsSquashed[i];
      const d1 = boundedEditDistance(token, w, maxErr);
      const d2 = boundedEditDistance(tSq, wSq, maxErr);
      // Also allow fuzzy match against prefix of longer stop words (e.g. "universit" vs "universita")
      const pref = w.length > token.length ? w.slice(0, token.length) : w;
      const d3 = pref.length >= 4 ? boundedEditDistance(token, pref, 1) : maxErr + 1;
      const best = Math.min(d1, d2, d3);
      if (best < bestErr) bestErr = best;
    }
    if (bestErr <= maxErr) return 54 - bestErr * 12;
  }
  return 0;
}
let freezeTimer = null;

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[ch]));
}

function getDistanceMeters(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(lat2 - lat1);
  const dLng = rad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function formatWalk(meters) {
  if (meters <= 150) return "Board here";
  const mins = Math.max(2, Math.round(meters / 75));
  return `${meters}m (~${mins} min walk)`;
}

function formatTimeAgo(ts) {
  const mins = Math.max(1, Math.round((Date.now() - ts) / 60000));
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.round(hrs / 24)}d ago`;
}

function getActivePings() {
  const now = Date.now();
  return state.pings.filter((p) => {
    const expiresAt = p.expiresAt || (p.createdAt + PING_TTL_MS);
    return now < expiresAt;
  });
}

function getPingMinsLeft(ping) {
  const expiresAt = ping.expiresAt || (ping.createdAt + PING_TTL_MS);
  return Math.max(1, Math.ceil((expiresAt - Date.now()) / 60000));
}

function showToast(msg) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.add("hidden"), 3200);
}

function getRouteDisplayName(shortName) {
  const r = state.routesByShort.get(shortName);
  if (!r) return `Bus ${shortName}`;
  return r.displayName || r.directions?.[0]?.headsign || `Bus ${shortName}`;
}

function friendlyAuthError(err) {
  const code = err?.code || "";
  if (code.includes("invalid-credential") || code.includes("wrong-password") || code.includes("user-not-found")) {
    return "Incorrect email or password.";
  }
  if (code.includes("email-already-in-use")) {
    return "An account with this email already exists. Switch to Sign in.";
  }
  if (code.includes("weak-password")) {
    return "Password must be at least 6 characters.";
  }
  if (code.includes("unauthorized-domain")) {
    return "Add 127.0.0.1 to Firebase Console → Auth → Settings → Authorized domains.";
  }
  if (code.includes("popup-closed-by-user")) {
    return "Sign-in window was closed.";
  }
  return err?.message || "Authentication failed.";
}

// ==================== TIMETABLE HELPERS ====================
function getUpcomingDepartures(stopIds, shortName, limitCount = 3) {
  return departures(state.timings, stopIds, shortName, limitCount);
}

function formatEtaLabel(dep) {
  if (!dep) return { primary: "—", secondary: "No time" };
  if (dep.dayLabel) return { primary: dep.time, secondary: dep.dayLabel };
  if (dep.diffMins <= 1) return { primary: dep.time, secondary: "now" };
  if (dep.diffMins < 60) return { primary: dep.time, secondary: `in ${dep.diffMins} min` };
  const hrs = Math.floor(dep.diffMins / 60);
  const rem = dep.diffMins % 60;
  return { primary: dep.time, secondary: `in ${hrs}h ${rem}m` };
}

// ==================== DATA LOADING + LIVE COMMUNITY STOPS ====================
function rebuildStopIndexes() {
  state.stopsList = [...state.baseStopsList];
  state.stopsById.clear();
  state.stopsList.forEach((s) => state.stopsById.set(s.id, s));

  // Merge verified Firestore community stops into local network
  state.communityStops.forEach((stopObj) => {
    if (state.stopsById.has(stopObj.id)) return;
    state.stopsList.push(stopObj);
    state.stopsById.set(stopObj.id, stopObj);

    const busLine = stopObj.lines?.[0];
    const route = busLine ? state.routesByShort.get(busLine) : null;
    if (route) {
      (route.directions || []).forEach((dir) => {
        if (dir.stopIds.includes(stopObj.id)) return;
        let bestInsertIdx = -1;
        let bestDist = Infinity;
        dir.stopIds.forEach((sid, idx) => {
          const s = state.stopsById.get(sid);
          if (!s) return;
          const d = getDistanceMeters(stopObj.lat, stopObj.lng, s.lat, s.lng);
          if (d < bestDist) {
            bestDist = d;
            bestInsertIdx = idx + 1;
          }
        });
        if (bestInsertIdx !== -1 && bestDist <= 1500) {
          dir.stopIds.splice(bestInsertIdx, 0, stopObj.id);
        }
      });
    }
  });

  const byName = new Map();
  state.stopsList.forEach((stop) => {
    const key = stop.name.trim().toLowerCase();
    if (!byName.has(key)) {
      byName.set(key, {
        name: stop.name.trim(),
        lat: stop.lat,
        lng: stop.lng,
        stopIds: [stop.id],
        lines: new Set(stop.lines || [])
      });
    } else {
      const entry = byName.get(key);
      entry.stopIds.push(stop.id);
      (stop.lines || []).forEach((l) => entry.lines.add(l));
    }
  });

  state.uniqueStops = Array.from(byName.values())
    .map((g) => ({ ...g, lines: Array.from(g.lines) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

async function loadBusData() {
  try {
    const [busRes, timeRes] = await Promise.all([
      fetch("data/imperia-buses.json"),
      fetch("data/imperia-timings.json").catch(() => null)
    ]);

    if (!busRes.ok) throw new Error("Missing data/imperia-buses.json");
    const json = await busRes.json();
    if (timeRes && timeRes.ok) {
      state.timings = await timeRes.json();
    }

    state.baseStopsList = json.stops || [];
    state.routes = json.routes || [];
    state.routesByShort.clear();
    state.routes.forEach((r) => state.routesByShort.set(r.shortName, r));
    rebuildStopIndexes();
  } catch (err) {
    showToast("Could not load bus data. Run python3 scripts/parse_gtfs.py");
    console.error(err);
  }
}

function findNearestStop(lat, lng, lineFilter = null) {
  let nearest = null;
  let minDist = Infinity;
  const pool = lineFilter
    ? state.stopsList.filter((s) => (s.lines || []).includes(lineFilter))
    : state.uniqueStops;

  pool.forEach((stop) => {
    const d = getDistanceMeters(lat, lng, stop.lat, stop.lng);
    if (d < minDist) {
      minDist = d;
      nearest = stop;
    }
  });
  return nearest ? { stop: nearest, distance: Math.round(minDist) } : null;
}

// ==================== ALL-PAIRS ROUTE MATCHER ====================
function getDangerStopIdsForRoute(route) {
  const activePings = getActivePings();
  const dangerIds = new Set();
  (route.orderedStops || []).forEach((stop) => {
    const hit = activePings.some(
      (p) =>
        getDistanceMeters(p.lat, p.lng, stop.lat, stop.lng) <= 220 &&
        (p.busLine === route.shortName || getDistanceMeters(p.lat, p.lng, stop.lat, stop.lng) <= 130)
    );
    if (hit) dangerIds.add(stop.id);
  });
  return dangerIds;
}

function findMatchingRoutes(fromPoint, toPoint) {
  if (!fromPoint || !toPoint) return [];

  const fromNameNorm = normSearchText(fromPoint.name || "");
  const toNameNorm = normSearchText(toPoint.name || "");
  const fromStopIdSet = new Set(Array.isArray(fromPoint.stopIds) ? fromPoint.stopIds : (fromPoint.id ? [fromPoint.id] : []));
  const toStopIdSet = new Set(Array.isArray(toPoint.stopIds) ? toPoint.stopIds : (toPoint.id ? [toPoint.id] : []));

  const fromIsExactStop = !fromPoint.isLocation && !fromPoint.isPlace && !fromPoint.isPlaceCentroid && fromStopIdSet.size > 0;
  const toIsExactStop = !toPoint.isLocation && !toPoint.isPlace && !toPoint.isPlaceCentroid && toStopIdSet.size > 0;
  const directDist = getDistanceMeters(fromPoint.lat, fromPoint.lng, toPoint.lat, toPoint.lng);

  const runSearchPass = (origRadius, destRadius, allowNearDropForExact) => {
    const matches = [];

    state.routes.forEach((route) => {
      (route.directions || []).forEach((dir) => {
        const ids = dir.stopIds || [];
        if (ids.length < 2) return;

        const boardCandidates = [];
        const dropCandidates = [];

        for (let idx = 0; idx < ids.length; idx++) {
          const s = state.stopsById.get(ids[idx]);
          if (!s) continue;
          const sNameNorm = normSearchText(s.name);

          const dOrig = getDistanceMeters(fromPoint.lat, fromPoint.lng, s.lat, s.lng);
          const isExactOrig = fromIsExactStop && (fromStopIdSet.has(s.id) || (fromNameNorm && sNameNorm === fromNameNorm));
          const effOrig = isExactOrig ? 0 : dOrig;
          if (effOrig <= origRadius) {
            boardCandidates.push({ idx, dist: effOrig, realDist: dOrig });
          }

          const dDest = getDistanceMeters(toPoint.lat, toPoint.lng, s.lat, s.lng);
          const isExactDest = toIsExactStop && (toStopIdSet.has(s.id) || (toNameNorm && sNameNorm === toNameNorm));
          if (isExactDest) {
            dropCandidates.push({ idx, dist: 0, realDist: dDest });
          } else if (allowNearDropForExact || !toIsExactStop) {
            if (dDest <= destRadius) {
              dropCandidates.push({ idx, dist: dDest, realDist: dDest });
            }
          }
        }

        if (boardCandidates.length === 0 || dropCandidates.length === 0) return;

        let bestPair = null;
        let bestPairScore = Infinity;

        for (const b of boardCandidates) {
          for (const d of dropCandidates) {
            if (b.idx >= d.idx) continue;
            const pairScore = b.dist + d.dist * 1.35 + (d.idx - b.idx) * 14;
            if (pairScore < bestPairScore) {
              bestPairScore = pairScore;
              bestPair = { b, d };
            }
          }
        }

        if (!bestPair) return;

        const slice = ids.slice(bestPair.b.idx, bestPair.d.idx + 1);
        const orderedStops = slice.map((id) => state.stopsById.get(id)).filter(Boolean);
        if (orderedStops.length < 2) return;

        const boardStop = orderedStops[0];
        const dropStop = orderedStops[orderedStops.length - 1];
        const walkToBoardM = Math.round(bestPair.b.realDist);
        const walkFromDropM = Math.round(bestPair.d.realDist);

        // Reject bus rides where total walking exceeds or barely beats walking directly
        if (directDist < 650 && walkToBoardM + walkFromDropM > directDist + 80) return;
        if (directDist >= 650 && walkToBoardM + walkFromDropM > directDist * 0.75) return;

        const departures = getUpcomingDepartures(boardStop.id, route.shortName, 3);
        const shapeId = dir.shapeId || null;
        const candidate = {
          shortName: route.shortName,
          displayName: route.displayName || dir.headsign || `Toward ${dropStop.name}`,
          headsign: dir.endName ? `Toward ${dir.endName}` : (dir.headsign || route.displayName),
          orderedStops,
          shapeId,
          shapeCoords: sliceShapeForStops(shapeId, orderedStops, false),
          boardStop,
          dropStop,
          walkToBoardM,
          walkFromDropM,
          walkOrigin: walkToBoardM > 140 && !fromPoint.isPlaceCentroid ? { lat: fromPoint.lat, lng: fromPoint.lng } : null,
          departures
        };
        candidate.dangerStopIds = getDangerStopIdsForRoute(candidate);
        candidate.alertsCount = candidate.dangerStopIds.size;
        matches.push(candidate);
      });
    });

    const deduped = new Map();
    matches.forEach((m) => {
      const prev = deduped.get(m.shortName);
      if (!prev) {
        deduped.set(m.shortName, m);
        return;
      }
      const mWalk = m.walkToBoardM + m.walkFromDropM;
      const pWalk = prev.walkToBoardM + prev.walkFromDropM;
      const mDiff = m.departures[0]?.diffMins ?? Infinity;
      const pDiff = prev.departures[0]?.diffMins ?? Infinity;
      if (mWalk + 120 < pWalk || (Math.abs(mWalk - pWalk) <= 120 && mDiff < pDiff)) {
        deduped.set(m.shortName, m);
      }
    });

    return Array.from(deduped.values()).sort((a, b) => {
      const aWalk = a.walkToBoardM + a.walkFromDropM;
      const bWalk = b.walkToBoardM + b.walkFromDropM;
      const aDiff = a.departures[0]?.diffMins ?? Infinity;
      const bDiff = b.departures[0]?.diffMins ?? Infinity;
      if (Math.abs(aWalk - bWalk) > 250) return aWalk - bWalk;
      if (aDiff !== bDiff) return aDiff - bDiff;
      return aWalk - bWalk;
    });
  };

  // Tier 1: Strict accurate corridor matching (eliminates off-route valley buses)
  const strictOrig = fromPoint.isPlaceCentroid ? 900 : (fromIsExactStop ? 240 : 340);
  const strictDest = toPoint.isPlaceCentroid ? 900 : (toIsExactStop ? 140 : 300);
  let results = runSearchPass(strictOrig, strictDest, true);

  // Tier 2: Walk-assisted fallback ONLY if zero direct corridor buses were found
  if (results.length === 0) {
    const looseOrig = fromPoint.isPlaceCentroid ? 1400 : 650;
    const looseDest = toPoint.isPlaceCentroid ? 1400 : 550;
    results = runSearchPass(looseOrig, looseDest, true);
  }

  return results;
}

function findNearbyBusesWithNearestBoarding(origin) {
  const bestPerLine = new Map();

  state.stopsList.forEach((stop) => {
    const dist = Math.round(getDistanceMeters(origin.lat, origin.lng, stop.lat, stop.lng));
    if (dist > NEARBY_DEPARTURES_RADIUS_M) return;

    (stop.lines || []).forEach((line) => {
      const prev = bestPerLine.get(line);
      if (!prev || dist < prev.walkToBoardM) {
        bestPerLine.set(line, {
          shortName: line,
          displayName: getRouteDisplayName(line),
          boardStop: stop,
          walkToBoardM: dist,
          departures: getUpcomingDepartures(stop.id, line, 3)
        });
      }
    });
  });

  return Array.from(bestPerLine.values()).sort((a, b) => {
    const aDiff = a.departures[0]?.diffMins ?? Infinity;
    const bDiff = b.departures[0]?.diffMins ?? Infinity;
    if (aDiff !== bDiff) return aDiff - bDiff;
    return a.walkToBoardM - b.walkToBoardM;
  });
}

// ==================== NAVIGATION & SMOOTH LAYERED TRANSITIONS ====================
const appShell = document.querySelector(".app-shell");
const navButtons = document.querySelectorAll(".nav-item[data-tab]");
const topAccountBtn = document.getElementById("top-account-btn");
function switchTab(tab) {
  if (tab !== "account") state.lastMainTab = tab;
  state.activeTab = tab;
  if (tab === "home" || tab === "maps") {
    appShell.dataset.baseTab = tab;
    appShell.dataset.overlayTab = "none";
  } else {
    appShell.dataset.overlayTab = tab;
  }
  window.scrollTo(0, 0);
  navButtons.forEach((btn) => btn.classList.toggle("active", btn.dataset.tab === tab));
  topAccountBtn.classList.toggle("active", tab === "account");

  if (tab === "home") {
    renderHomeRoutesOrDepartures();
    mapCtrl.renderPings(getActivePings());
  } else if (tab === "maps") {
    initMap();
    mapCtrl.invalidateSize();
    mapCtrl.renderBaseStops(state.stopsList);
    mapCtrl.renderPings(getActivePings());
    const routeToShow = state.activeRoute;
    if (routeToShow) {
      renderRouteOnFullMap(routeToShow, true);
    }
    refreshNetwork();
  } else if (tab === "community") {
    renderCommunityFeed();
  } else if (tab === "account") {
    renderAccount();
  }
}

byId("brand").onclick = () => switchTab("home");
navButtons.forEach((btn) => btn.addEventListener("click", () => switchTab(btn.dataset.tab)));

topAccountBtn.addEventListener("click", () => {
  if (state.activeTab === "account") {
    switchTab(state.lastMainTab || "home");
  } else {
    switchTab("account");
  }
});

document.getElementById("account-back-btn")?.addEventListener("click", () => {
  switchTab(state.lastMainTab || "home");
});

// ==================== REAL FIREBASE AUTH GATE ====================
const authModal = document.getElementById("auth-modal");
const authTitleEl = document.getElementById("auth-title");
const authNameInput = document.getElementById("signin-name");
const authEmailInput = document.getElementById("signin-email");
const authPassInput = document.getElementById("signin-password");
const authErrorEl = document.getElementById("auth-error");
const emailAuthSubmitBtn = document.getElementById("email-auth-submit");
const authModeToggleBtn = document.getElementById("auth-mode-toggle");

function setAuthMode(mode) {
  state.authMode = mode;
  const isSignup = mode === "signup";
  authTitleEl.textContent = isSignup ? "Create your account" : "Sign in to continue";
  authNameInput.classList.toggle("hidden", !isSignup);
  authNameInput.required = isSignup;
  emailAuthSubmitBtn.textContent = isSignup ? "Create account" : "Sign in with Email";
  authModeToggleBtn.textContent = isSignup
    ? "Already have an account? Sign in"
    : "New here? Create an account";
  authErrorEl.classList.add("hidden");
}

authModeToggleBtn.addEventListener("click", () => {
  setAuthMode(state.authMode === "signin" ? "signup" : "signin");
});

function requireAuth(actionFn) {
  if (!fb.isFirebaseConfigured) {
    showToast("Live services unavailable. You can still browse buses and maps.");
    return;
  }
  if (state.user) {
    actionFn();
    return;
  }
  state.pendingAction = actionFn;
  setAuthMode("signin");
  authModal.classList.remove("hidden");
}

function runPendingAuthAction() {
  if (state.pendingAction) {
    const next = state.pendingAction;
    state.pendingAction = null;
    next();
  }
}

document.getElementById("google-signin-btn").addEventListener("click", async () => {
  authErrorEl.classList.add("hidden");
  try {
    await fb.signInGoogle();
    authModal.classList.add("hidden");
    showToast("Signed in with Google");
  } catch (err) {
    authErrorEl.textContent = friendlyAuthError(err);
    authErrorEl.classList.remove("hidden");
  }
});

document.getElementById("email-signin-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  authErrorEl.classList.add("hidden");

  const name = authNameInput.value.trim();
  const email = authEmailInput.value.trim();
  const password = authPassInput.value;

  emailAuthSubmitBtn.disabled = true;
  try {
    if (state.authMode === "signup") {
      await fb.signUpEmail(name, email, password);
      showToast(`Welcome, ${name || "rider"}!`);
    } else {
      await fb.signInEmail(email, password);
      showToast("Signed in");
    }
    authPassInput.value = "";
    authModal.classList.add("hidden");
  } catch (err) {
    authErrorEl.textContent = friendlyAuthError(err);
    authErrorEl.classList.remove("hidden");
  } finally {
    emailAuthSubmitBtn.disabled = false;
  }
});

document.getElementById("close-auth-btn").addEventListener("click", () => {
  state.pendingAction = null;
  authModal.classList.add("hidden");
});

// ==================== HYBRID SEARCH ====================
const IMPERIA_LANDMARKS = [
  {
    "title": "Piazza Dante",
    "subtitle": "Imperia City Center · Oneglia Bus Hub",
    "lat": 43.89021,
    "lng": 8.03958,
    "isPlaceCentroid": false,
    "popular": true,
    "aliases": [
      "piazza dante",
      "dante",
      "oneglia",
      "city center",
      "center",
      "centro",
      "imperia center",
      "largo nannollo piana",
      "nannollo"
    ]
  },
  {
    "title": "Università di Imperia",
    "subtitle": "Via Nizza · UniGe Campus",
    "lat": 43.872897,
    "lng": 8.010497,
    "isPlaceCentroid": false,
    "popular": true,
    "aliases": [
      "universita",
      "university",
      "uni",
      "unige",
      "campus",
      "college",
      "via nizza",
      "polo universitario"
    ],
    "stopIds": [
      "31015",
      "32039"
    ]
  },
  {
    "title": "Stazione di Imperia",
    "subtitle": "Imperia Train Station · Via Argine Destro",
    "lat": 43.89692,
    "lng": 8.03167,
    "isPlaceCentroid": false,
    "popular": true,
    "aliases": [
      "stazione",
      "stazione imperia",
      "imperia fs",
      "train station",
      "station",
      "railway",
      "trenitalia",
      "treno"
    ]
  },
  {
    "title": "Comune di Imperia",
    "subtitle": "City Hall · Viale Giacomo Matteotti",
    "lat": 43.889411,
    "lng": 8.033207,
    "isPlaceCentroid": false,
    "popular": true,
    "aliases": [
      "comune",
      "commune",
      "comune di imperia",
      "municipio",
      "city hall",
      "town hall",
      "matteotti",
      "viale matteotti"
    ]
  },
  {
    "title": "Ospedale di Imperia",
    "subtitle": "Via Sant'Agata · Civil Hospital",
    "lat": 43.89098,
    "lng": 8.03383,
    "isPlaceCentroid": false,
    "popular": true,
    "aliases": [
      "ospedale",
      "ospedale imperia",
      "hospital",
      "pronto soccorso",
      "sant agata"
    ]
  },
  {
    "title": "Porto Maurizio",
    "subtitle": "Piazza Roma · Via Cascione Center",
    "lat": 43.878285,
    "lng": 8.016057,
    "isPlaceCentroid": false,
    "popular": true,
    "aliases": [
      "porto maurizio",
      "piazza roma",
      "via cascione",
      "cascione",
      "parasio",
      "duomo",
      "porto"
    ]
  },
  {
    "title": "Borgo Marina",
    "subtitle": "Imperia Beach & Tourist Harbor",
    "lat": 43.8723,
    "lng": 8.0191,
    "isPlaceCentroid": false,
    "popular": false,
    "aliases": [
      "borgo marina",
      "marina",
      "beach",
      "spiaggia",
      "spiaggia d oro",
      "porto turistico"
    ]
  },
  {
    "title": "Calata Cuneo",
    "subtitle": "Oneglia Harborfront & Restaurants",
    "lat": 43.8862,
    "lng": 8.0422,
    "isPlaceCentroid": false,
    "popular": false,
    "aliases": [
      "calata cuneo",
      "cuneo",
      "oneglia port",
      "harbor",
      "harbour"
    ]
  },
  {
    "title": "Borgo Prino",
    "subtitle": "Imperia West Beachfront",
    "lat": 43.870343,
    "lng": 8.003092,
    "isPlaceCentroid": false,
    "popular": false,
    "aliases": [
      "borgo prino",
      "prino",
      "prino beach"
    ]
  },
  {
    "title": "Borgo Foce",
    "subtitle": "Imperia Porto Maurizio Coast",
    "lat": 43.8703,
    "lng": 8.0121,
    "isPlaceCentroid": false,
    "popular": false,
    "aliases": [
      "borgo foce",
      "foce"
    ]
  },
  {
    "title": "Piazza Ulisse Calvi",
    "subtitle": "Imperia Oneglia",
    "lat": 43.888756,
    "lng": 8.044811,
    "isPlaceCentroid": false,
    "popular": false,
    "aliases": [
      "piazza calvi",
      "ulisse calvi",
      "calvi"
    ]
  },
  {
    "title": "Piazza Mameli",
    "subtitle": "Imperia Porto Maurizio",
    "lat": 43.8778,
    "lng": 8.0156,
    "isPlaceCentroid": false,
    "popular": false,
    "aliases": [
      "piazza mameli",
      "mameli"
    ]
  },
  {
    "title": "Olio Carli / Museo dell'Olivo",
    "subtitle": "Via Garessio · Imperia",
    "lat": 43.895345,
    "lng": 8.037446,
    "isPlaceCentroid": false,
    "popular": false,
    "aliases": [
      "olio carli",
      "carli",
      "museo dell olivo",
      "via garessio"
    ]
  },
  {
    "title": "Caramagna",
    "subtitle": "Imperia North-West",
    "lat": 43.8906,
    "lng": 8.0063,
    "isPlaceCentroid": true,
    "popular": false,
    "aliases": [
      "caramagna"
    ]
  },
  {
    "title": "Piani di Imperia",
    "subtitle": "Imperia Valley",
    "lat": 43.883962,
    "lng": 7.9949,
    "isPlaceCentroid": true,
    "popular": false,
    "aliases": [
      "piani",
      "piani di imperia"
    ]
  },
  {
    "title": "Castelvecchio",
    "subtitle": "Imperia Oneglia North",
    "lat": 43.902581,
    "lng": 8.030743,
    "isPlaceCentroid": true,
    "popular": false,
    "aliases": [
      "castelvecchio"
    ]
  },
  {
    "title": "Diano Marina",
    "subtitle": "Town Center · Line 12",
    "lat": 43.90841,
    "lng": 8.08216,
    "isPlaceCentroid": true,
    "popular": false,
    "aliases": [
      "diano",
      "diano marina"
    ]
  },
  {
    "title": "San Bartolomeo al Mare",
    "subtitle": "Riviera · Line 12",
    "lat": 43.92123,
    "lng": 8.10126,
    "isPlaceCentroid": true,
    "popular": false,
    "aliases": [
      "san bartolomeo",
      "bartolomeo"
    ]
  },
  {
    "title": "Andora (Stazione FS)",
    "subtitle": "Andora Terminal · Line 12",
    "lat": 43.94958,
    "lng": 8.14377,
    "isPlaceCentroid": true,
    "popular": false,
    "aliases": [
      "andora",
      "andora fs",
      "andora station"
    ]
  },
  {
    "title": "San Lorenzo al Mare",
    "subtitle": "Coast & Bike Path · Line 12",
    "lat": 43.8536,
    "lng": 7.9638,
    "isPlaceCentroid": true,
    "popular": false,
    "aliases": [
      "san lorenzo",
      "san lorenzo al mare"
    ]
  },
  {
    "title": "Arma di Taggia",
    "subtitle": "Bus & Train Hub · Line 12",
    "lat": 43.83471,
    "lng": 7.85494,
    "isPlaceCentroid": true,
    "popular": false,
    "aliases": [
      "arma",
      "taggia",
      "arma di taggia"
    ]
  },
  {
    "title": "Sanremo Autostazione",
    "subtitle": "Sanremo Central Bus Station · Line 12",
    "lat": 43.8183,
    "lng": 7.7785,
    "isPlaceCentroid": true,
    "popular": false,
    "aliases": [
      "sanremo",
      "san remo",
      "sanremo station",
      "autostazione"
    ]
  },
  {
    "title": "Dolcedo",
    "subtitle": "Val Prino · Line 23",
    "lat": 43.9071,
    "lng": 7.95179,
    "isPlaceCentroid": true,
    "popular": false,
    "aliases": [
      "dolcedo"
    ]
  },
  {
    "title": "Bordighera",
    "subtitle": "Town Center",
    "lat": 43.77785,
    "lng": 7.66941,
    "isPlaceCentroid": true,
    "popular": false,
    "aliases": [
      "bordighera"
    ]
  },
  {
    "title": "Ventimiglia",
    "subtitle": "Town Center & Station",
    "lat": 43.79195,
    "lng": 7.60751,
    "isPlaceCentroid": true,
    "popular": false,
    "aliases": [
      "ventimiglia"
    ]
  }
];

function searchLandmarks(query) {
  const qNorm = normSearchText(query);
  const qSq = squashDoubleLetters(qNorm);
  const ref = state.userCoords || IMPERIA_CENTER;

  if (!qNorm) {
    return IMPERIA_LANDMARKS.filter((l) => l.popular).map((l) => ({
      type: "landmark",
      landmark: l,
      title: l.title,
      subtitle: l.subtitle,
      lat: l.lat,
      lng: l.lng,
      score: 100
    }));
  }

  const tokens = qNorm.split(" ").filter(Boolean);
  const results = [];

  for (const l of IMPERIA_LANDMARKS) {
    const titleNorm = normSearchText(l.title);
    const titleSq = squashDoubleLetters(titleNorm);
    const aliasTexts = [l.title, l.subtitle, ...(l.aliases || [])].map(normSearchText);
    const combinedNorm = aliasTexts.join(" ");
    const combinedSq = squashDoubleLetters(combinedNorm);
    const wordsNorm = combinedNorm.split(" ").filter(Boolean);
    const wordsSq = wordsNorm.map(squashDoubleLetters);

    // Exact or prefix match on title or any primary alias gets Google-style #1 priority
    let directBonus = 0;
    if (titleNorm === qNorm || titleSq === qSq) directBonus = 130;
    else if ((l.aliases || []).some((a) => {
      const an = normSearchText(a);
      return an === qNorm || squashDoubleLetters(an) === qSq;
    })) directBonus = 122;
    else if (titleNorm.startsWith(qNorm) || titleSq.startsWith(qSq)) directBonus = 104;
    else if ((l.aliases || []).some((a) => {
      const an = normSearchText(a);
      return an.startsWith(qNorm) || squashDoubleLetters(an).startsWith(qSq);
    })) directBonus = 94;

    let tokenSum = 0;
    let matched = 0;
    for (const token of tokens) {
      const sc = scoreFuzzyToken(token, combinedNorm, combinedSq, wordsNorm, wordsSq);
      if (sc > 0) {
        matched += 1;
        tokenSum += sc;
      }
    }

    if (matched !== tokens.length && directBonus === 0) continue;

    const avgToken = tokens.length ? tokenSum / tokens.length : 0;
    const distKm = getDistanceMeters(ref.lat, ref.lng, l.lat, l.lng) / 1000;
    const proxBonus = Math.max(-18, 28 - distKm * 1.15);
    const totalScore = 45 + directBonus + avgToken + proxBonus + (l.popular ? 10 : 0);

    results.push({
      type: "landmark",
      landmark: l,
      title: l.title,
      subtitle: l.subtitle,
      lat: l.lat,
      lng: l.lng,
      score: totalScore
    });
  }

  return results.sort((a, b) => b.score - a.score).slice(0, 5);
}

function searchLocalStopsScored(query) {
  const qNorm = normSearchText(query);
  const ref = state.userCoords || IMPERIA_CENTER;

  if (!qNorm) {
    return [...state.uniqueStops]
      .sort(
        (a, b) =>
          getDistanceMeters(ref.lat, ref.lng, a.lat, a.lng) -
          getDistanceMeters(ref.lat, ref.lng, b.lat, b.lng)
      )
      .slice(0, 6)
      .map((s) => ({ stop: s, score: 50, distKm: getDistanceMeters(ref.lat, ref.lng, s.lat, s.lng) / 1000 }));
  }

  const tokens = qNorm.split(" ").filter(Boolean);
  const aliasExpansions = new Set();
  if (SEARCH_ALIASES[qNorm]) SEARCH_ALIASES[qNorm].forEach((a) => aliasExpansions.add(a));
  tokens.forEach((t) => {
    const tSq = squashDoubleLetters(t);
    if (SEARCH_ALIASES[t]) SEARCH_ALIASES[t].forEach((a) => aliasExpansions.add(a));
    if (SEARCH_ALIASES[tSq]) SEARCH_ALIASES[tSq].forEach((a) => aliasExpansions.add(a));
  });
  const aliasList = Array.from(aliasExpansions);

  const scored = [];
  for (const s of state.uniqueStops) {
    const hayNorm = normSearchText(s.name);
    const haySquashed = squashDoubleLetters(hayNorm);
    const wordsNorm = hayNorm.split(" ").filter(Boolean);
    const wordsSquashed = wordsNorm.map(squashDoubleLetters);

    let totalScore = 0;
    let matchedCount = 0;

    for (const token of tokens) {
      let tScore = scoreFuzzyToken(token, hayNorm, haySquashed, wordsNorm, wordsSquashed);
      if (tScore === 0 && (s.lines || []).some((l) => l.toLowerCase() === token)) {
        tScore = 58;
      }
      if (tScore === 0) {
        const tAliases = SEARCH_ALIASES[token] || SEARCH_ALIASES[squashDoubleLetters(token)] || [];
        for (const al of tAliases) {
          const alScore = scoreFuzzyToken(al, hayNorm, haySquashed, wordsNorm, wordsSquashed);
          if (alScore > tScore) tScore = Math.round(alScore * 0.85);
        }
      }
      if (tScore > 0) {
        matchedCount += 1;
        totalScore += tScore;
      }
    }

    if (matchedCount < tokens.length && aliasList.length > 0) {
      let bestAlias = 0;
      for (const al of aliasList) {
        const sc = scoreFuzzyToken(al, hayNorm, haySquashed, wordsNorm, wordsSquashed);
        if (sc > bestAlias) bestAlias = sc;
      }
      if (bestAlias > 0) {
        matchedCount = tokens.length;
        totalScore = Math.max(totalScore, bestAlias * 0.88);
      }
    }

    if (matchedCount !== tokens.length) continue;

    let avgScore = totalScore / Math.max(1, tokens.length);
    if (hayNorm === qNorm) avgScore += 36;
    else if (hayNorm.startsWith(qNorm)) avgScore += 24;
    else if (haySquashed.startsWith(squashDoubleLetters(qNorm))) avgScore += 18;

    // Hub importance bonus (30-line hubs beat 1-line stops) + strong Imperia proximity curve
    const lineBonus = Math.min(24, (s.lines?.length || 1) * 1.6);
    const distKm = getDistanceMeters(ref.lat, ref.lng, s.lat, s.lng) / 1000;
    const proxBonus = distKm <= 3.5 ? (30 - distKm * 3.5) : Math.max(-45, 18 - distKm * 2.4);

    scored.push({ stop: s, score: avgScore + lineBonus + proxBonus, distKm });
  }

  return scored
    .sort((a, b) => b.score - a.score || a.distKm - b.distKm)
    .slice(0, 8);
}

function searchLocalStops(query) {
  return searchLocalStopsScored(query).map((x) => x.stop);
}

function searchMatchingBusLines(query) {
  const qNorm = normSearchText(query);
  if (!qNorm) return [];
  const tokens = qNorm.split(" ").filter(Boolean);
  const scored = [];

  for (const r of state.routes) {
    const raw = `${r.shortName} ${r.displayName || ""} ${(r.directions || []).map((d) => d.headsign || "").join(" ")}`;
    const hayNorm = normSearchText(raw);
    const haySquashed = squashDoubleLetters(hayNorm);
    const wordsNorm = hayNorm.split(" ").filter(Boolean);
    const wordsSquashed = wordsNorm.map(squashDoubleLetters);

    let total = 0;
    let ok = true;
    for (const token of tokens) {
      const sc = scoreFuzzyToken(token, hayNorm, haySquashed, wordsNorm, wordsSquashed);
      if (sc <= 0) {
        ok = false;
        break;
      }
      total += sc;
    }
    if (!ok) continue;
    const isExactNum = normSearchText(r.shortName) === qNorm;
    if (isExactNum) total += 90;
    scored.push({ route: r, score: total, isExactNum });
  }

  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);
}

const placeSearchCache = new Map();

async function searchPhotonPlaces(query, signal) {
  const ref = state.userCoords || IMPERIA_CENTER;
  const cacheKey = `${normSearchText(query)}|${ref.lat.toFixed(2)},${ref.lng.toFixed(2)}`;
  if (placeSearchCache.has(cacheKey)) return placeSearchCache.get(cacheKey);

  const bbox = typeof PHOTON_BBOX === "string" ? PHOTON_BBOX : "7.49,43.74,8.20,44.12";
  const photonUrl =
    `https://photon.komoot.io/api/?q=${encodeURIComponent(query)}` +
    `&lat=${ref.lat.toFixed(4)}&lon=${ref.lng.toFixed(4)}&location_bias_scale=0.6&bbox=${bbox}&limit=8`;

  let results = [];
  try {
    const res = await fetch(photonUrl, { signal });
    if (res.ok) {
      const data = await res.json();
      results = (data.features || []).map((f) => {
        const p = f.properties || {};
        const [lng, lat] = f.geometry.coordinates;
        const title = p.name || p.street || "Place";
        const locality = p.city || p.town || p.village || p.county || "";
        const subParts = [p.street && p.street !== title ? p.street : "", locality].filter(Boolean);
        const isPlaceCentroid = ["city", "town", "village", "municipality", "locality", "suburb"].includes(p.type);
        const osmVal = String(p.osm_value || "").toLowerCase();
        const isImportant = ["square", "pedestrian", "university", "hospital", "station", "townhall", "attraction", "marketplace", "bus_station"].includes(osmVal);
        return {
          isPlace: true,
          isPlaceCentroid,
          isImportant,
          title,
          subtitle: subParts.join(", ") || "Provincia di Imperia",
          cityNorm: normSearchText(locality),
          lat,
          lng
        };
      });
    }
  } catch (err) {
    if (err?.name === "AbortError") throw err;
  }

  // Free OpenStreetMap Nominatim fallback if Photon returned fewer than 2 strong local results
  const imperiaHits = results.filter((r) => getDistanceMeters(ref.lat, ref.lng, r.lat, r.lng) <= 8000);
  if (imperiaHits.length < 2 && query.trim().length >= 3) {
    try {
      const nomUrl =
        `https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&bounded=1` +
        `&viewbox=7.49,44.12,8.20,43.74&limit=6&q=${encodeURIComponent(query)}`;
      const nRes = await fetch(nomUrl, { signal, headers: { "Accept-Language": "it,en" } });
      if (nRes.ok) {
        const nData = await nRes.json();
        const nomPlaces = (nData || []).map((item) => {
          const addr = item.address || {};
          const lat = parseFloat(item.lat);
          const lng = parseFloat(item.lon);
          const title = item.name || addr.road || addr.pedestrian || (item.display_name || "").split(",")[0] || "Place";
          const locality = addr.city || addr.town || addr.village || addr.municipality || "Imperia";
          const subParts = [addr.road && addr.road !== title ? addr.road : "", locality].filter(Boolean);
          const isPlaceCentroid = ["city", "town", "village", "municipality", "suburb"].includes(item.addresstype);
          return {
            isPlace: true,
            isPlaceCentroid,
            isImportant: ["square", "university", "hospital", "station", "townhall", "pedestrian"].includes(item.type),
            title,
            subtitle: subParts.join(", ") || "Provincia di Imperia",
            cityNorm: normSearchText(locality),
            lat,
            lng
          };
        }).filter((x) => Number.isFinite(x.lat) && Number.isFinite(x.lng));
        results = [...results, ...nomPlaces];
      }
    } catch (err) {
      if (err?.name === "AbortError") throw err;
    }
  }

  // Deduplicate nearby identical places
  const unique = [];
  for (const r of results) {
    const dup = unique.find(
      (u) =>
        normSearchText(u.title) === normSearchText(r.title) &&
        getDistanceMeters(u.lat, u.lng, r.lat, r.lng) < 180
    );
    if (!dup) unique.push(r);
  }

  if (placeSearchCache.size > 80) placeSearchCache.clear();
  placeSearchCache.set(cacheKey, unique);
  return unique;
}

function scoreExternalPlace(place, query) {
  const qNorm = normSearchText(query);
  const qSq = squashDoubleLetters(qNorm);
  const ref = state.userCoords || IMPERIA_CENTER;
  const titleNorm = normSearchText(place.title);
  const titleSq = squashDoubleLetters(titleNorm);
  const fullNorm = normSearchText(`${place.title} ${place.subtitle}`);
  const wordsNorm = fullNorm.split(" ").filter(Boolean);
  const wordsSq = wordsNorm.map(squashDoubleLetters);
  const tokens = qNorm.split(" ").filter(Boolean);

  let score = 0;
  if (titleNorm === qNorm || titleSq === qSq) score += 108;
  else if (titleNorm.startsWith(qNorm) || titleSq.startsWith(qSq)) score += 88;
  else {
    let sum = 0;
    for (const t of tokens) sum += scoreFuzzyToken(t, fullNorm, squashDoubleLetters(fullNorm), wordsNorm, wordsSq);
    score += tokens.length ? sum / tokens.length : 0;
  }

  if (place.isImportant) score += 14;
  if (place.cityNorm === "imperia") score += 22;

  const distKm = getDistanceMeters(ref.lat, ref.lng, place.lat, place.lng) / 1000;
  const proxBonus = distKm <= 4 ? (28 - distKm * 3.5) : Math.max(-45, 16 - distKm * 2.2);
  return score + proxBonus;
}

function wireHybridAutocomplete(inputEl, listEl, clearBtnEl, snapNoteEl, onPick, allowBusLinePick = false) {
  let combinedItems = [];
  let activeIdx = -1;
  let debounceId = null;
  let controller = null;
  let lastPlaceItems = [];

  const updateClearBtn = () => {
    if (clearBtnEl) clearBtnEl.classList.toggle("hidden", inputEl.value.trim().length === 0);
  };

  const selectItem = (item) => {
    if (!item) return;
    clearTimeout(debounceId);
    controller?.abort();
    listEl.classList.add("hidden");
    activeIdx = -1;
    lastPlaceItems = [];
    inputEl.blur();

    if (item.type === "route") {
      inputEl.value = state.toStop?.name || "";
      updateClearBtn();
      if (snapNoteEl) snapNoteEl.classList.add("hidden");
      inspectBusLineOnHome(item.route);
      return;
    }

    if (item.type === "landmark") {
      const l = item.landmark;
      inputEl.value = l.title;
      updateClearBtn();
      const nearest = findNearestStop(l.lat, l.lng);
      if (l.stopIds && l.stopIds.length > 0) {
        const firstStop = state.stopsById.get(l.stopIds[0]);
        if (snapNoteEl) snapNoteEl.classList.add("hidden");
        onPick({
          id: l.stopIds[0],
          name: l.title,
          lat: l.lat,
          lng: l.lng,
          stopIds: l.stopIds,
          lines: firstStop?.lines || [],
          isPlace: false,
          isPlaceCentroid: false
        });
      } else {
        if (snapNoteEl && nearest?.stop) {
          snapNoteEl.textContent = `Nearest stop: ${nearest.stop.name} (${nearest.distance}m)`;
          snapNoteEl.classList.remove("hidden");
        }
        onPick({
          name: l.title,
          lat: l.lat,
          lng: l.lng,
          isPlace: true,
          isPlaceCentroid: !!l.isPlaceCentroid,
          stopIds: nearest?.stop?.stopIds || [],
          lines: nearest?.stop?.lines || []
        });
      }
      return;
    }

    if (item.type === "stop") {
      const s = item.stop;
      inputEl.value = s.name;
      updateClearBtn();
      if (snapNoteEl) snapNoteEl.classList.add("hidden");
      onPick(s);
      return;
    }

    if (item.type === "place") {
      const pl = item.place;
      inputEl.value = pl.title;
      updateClearBtn();
      const nearest = findNearestStop(pl.lat, pl.lng);
      if (snapNoteEl && nearest?.stop) {
        snapNoteEl.textContent = `Nearest stop: ${nearest.stop.name} (${nearest.distance}m)`;
        snapNoteEl.classList.remove("hidden");
      }
      onPick({
        name: pl.title,
        lat: pl.lat,
        lng: pl.lng,
        isPlace: true,
        isPlaceCentroid: !!pl.isPlaceCentroid,
        stopIds: nearest?.stop?.stopIds || [],
        lines: nearest?.stop?.lines || []
      });
    }
  };

  const renderDropdown = (queryText) => {
    const q = queryText.trim();
    const qNorm = normSearchText(q);
    combinedItems = [];
    activeIdx = -1;

    if (!qNorm) {
      // Empty focus: show Popular Imperia spots + nearest stops right away
      const pop = searchLandmarks("");
      const nearStops = searchLocalStopsScored("").slice(0, 3);
      let html = `<li class="sug-group-label">Popular in Imperia</li>`;
      pop.forEach((lm) => {
        const idx = combinedItems.length;
        combinedItems.push(lm);
        html += `
          <li class="sug-item" data-idx="${idx}">
            <div class="sug-main">
              <span class="sug-title">${escapeHtml(lm.title)}</span>
              <span class="sug-sub">${escapeHtml(lm.subtitle)}</span>
            </div>
            <span class="sug-tag landmark-tag">Hub</span>
          </li>`;
      });
      if (nearStops.length) {
        html += `<li class="sug-group-label">Nearest Bus Stops</li>`;
        nearStops.forEach(({ stop, distKm }) => {
          const idx = combinedItems.length;
          combinedItems.push({ type: "stop", stop });
          const distLabel = distKm < 1 ? `${Math.round(distKm * 1000)}m` : `${distKm.toFixed(1)}km`;
          const linesTxt = (stop.lines || []).slice(0, 4).join(", ");
          html += `
            <li class="sug-item" data-idx="${idx}">
              <div class="sug-main">
                <span class="sug-title">${escapeHtml(stop.name)}</span>
                <span class="sug-sub">${escapeHtml(linesTxt ? `Bus ${linesTxt} · ${distLabel}` : distLabel)}</span>
              </div>
              <span class="sug-tag">Stop</span>
            </li>`;
        });
      }
      listEl.innerHTML = html;
      listEl.classList.remove("hidden");
      return;
    }

    // Unified Google-style ranked list: merge Landmarks + Stops + Live OSM/Photon Places
    const unified = [];

    const lmHits = searchLandmarks(q);
    lmHits.forEach((lm) => unified.push(lm));

    const stopHits = searchLocalStopsScored(q);
    stopHits.forEach(({ stop, score, distKm }) => {
      const linesTxt = (stop.lines || []).slice(0, 5).join(", ");
      const distTxt = distKm < 1 ? `${Math.round(distKm * 1000)}m` : `${distKm.toFixed(1)}km`;
      unified.push({
        type: "stop",
        stop,
        title: stop.name,
        subtitle: linesTxt ? `Bus ${linesTxt} · ${distTxt}` : distTxt,
        lat: stop.lat,
        lng: stop.lng,
        score
      });
    });

    lastPlaceItems.forEach((pl) => {
      unified.push({
        type: "place",
        place: pl,
        title: pl.title,
        subtitle: pl.subtitle,
        lat: pl.lat,
        lng: pl.lng,
        score: scoreExternalPlace(pl, q)
      });
    });

    if (allowBusLinePick) {
      const busHits = searchMatchingBusLines(q);
      busHits.forEach(({ route, score, isExactNum }) => {
        // Exact bus numbers (e.g. "12", "23", "30/2") rise to top; route names sit naturally in list
        const busScore = isExactNum ? 240 : Math.min(115, score);
        unified.push({
          type: "route",
          route,
          title: `Bus ${route.shortName} · ${route.displayName}`,
          subtitle: "View full route & stops on map",
          lat: null,
          lng: null,
          score: busScore
        });
      });
    }

    unified.sort((a, b) => b.score - a.score);

    // Deduplicate nearby near-identical entries (e.g. Landmark Piazza Dante vs Photon Piazza Dante)
    const deduped = [];
    for (const item of unified) {
      if (deduped.length >= 7) break;
      if (item.lat != null && item.lng != null) {
        const iNorm = normSearchText(item.title);
        const isDup = deduped.some((kept) => {
          if (kept.lat == null || kept.lng == null) return false;
          const d = getDistanceMeters(kept.lat, kept.lng, item.lat, item.lng);
          const kNorm = normSearchText(kept.title);
          return d < 160 && (kNorm === iNorm || kNorm.includes(iNorm) || iNorm.includes(kNorm));
        });
        if (isDup) continue;
      }
      deduped.push(item);
    }

    if (deduped.length === 0) {
      listEl.innerHTML = `<li class="sug-empty">No matching places or stops found</li>`;
      listEl.classList.remove("hidden");
      return;
    }

    let html = "";
    deduped.forEach((item) => {
      const idx = combinedItems.length;
      combinedItems.push(item);
      const tagClass =
        item.type === "landmark"
          ? "sug-tag landmark-tag"
          : item.type === "place" || item.type === "route"
            ? "sug-tag place-tag"
            : "sug-tag";
      const tagText =
        item.type === "landmark"
          ? "Place"
          : item.type === "place"
            ? "Map"
            : item.type === "route"
              ? "Bus"
              : "Stop";
      html += `
        <li class="sug-item" data-idx="${idx}">
          <div class="sug-main">
            <span class="sug-title">${escapeHtml(item.title)}</span>
            <span class="sug-sub">${escapeHtml(item.subtitle)}</span>
          </div>
          <span class="${tagClass}">${tagText}</span>
        </li>`;
    });

    listEl.innerHTML = html;
    listEl.classList.remove("hidden");
  };

  const triggerSearch = () => {
    updateClearBtn();
    const val = inputEl.value.trim();
    lastPlaceItems = [];

    if (!val) {
      if (controller) controller.abort();
      clearTimeout(debounceId);
      if (snapNoteEl) snapNoteEl.classList.add("hidden");
      onPick(null);
      renderDropdown("");
      return;
    }

    // Discard the previous selection as soon as the rider changes its text.
    if (snapNoteEl) snapNoteEl.classList.add("hidden");
    if ((inputEl.id === "from-input" && state.fromStop) ||
        (inputEl.id === "to-input" && state.toStop)) onPick(null);

    // Rank the bundled landmarks, stops and lines before remote results arrive.
    renderDropdown(val);

    // Fetch live Photon + Nominatim results in parallel and smoothly re-rank
    clearTimeout(debounceId);
    if (val.length < 2) return;
    debounceId = setTimeout(async () => {
      if (controller) controller.abort();
      controller = new AbortController();
      try {
        const places = await searchPhotonPlaces(val, controller.signal);
        if (inputEl.value.trim() !== val || listEl.classList.contains("hidden")) return;
        lastPlaceItems = places;
        renderDropdown(val);
      } catch {
        // aborted or offline
      }
    }, 180);
  };

  inputEl.addEventListener("input", triggerSearch);
  inputEl.addEventListener("focus", () => {
    renderDropdown(inputEl.value);
  });

  inputEl.addEventListener("keydown", (e) => {
    if (listEl.classList.contains("hidden") || combinedItems.length === 0) return;
    const rows = listEl.querySelectorAll(".sug-item");
    if (e.key === "ArrowDown") {
      e.preventDefault();
      activeIdx = (activeIdx + 1) % combinedItems.length;
      rows.forEach((r, i) => r.classList.toggle("is-active", i === activeIdx));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      activeIdx = (activeIdx - 1 + combinedItems.length) % combinedItems.length;
      rows.forEach((r, i) => r.classList.toggle("is-active", i === activeIdx));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const pick = combinedItems[activeIdx >= 0 ? activeIdx : 0];
      if (pick) selectItem(pick);
    } else if (e.key === "Escape") {
      listEl.classList.add("hidden");
    }
    if (e.key.startsWith("Arrow")) rows[activeIdx]?.scrollIntoView({block:"nearest"});
  });

  // Use mousedown/pointerdown so selection fires cleanly before input blur on desktop & iOS
  listEl.addEventListener("mousedown", (e) => {
    const li = e.target.closest(".sug-item");
    if (!li) return;
    e.preventDefault();
    const idx = Number(li.dataset.idx);
    if (Number.isInteger(idx) && combinedItems[idx]) selectItem(combinedItems[idx]);
  });

  document.addEventListener("click", (e) => {
    if (!inputEl.contains(e.target) && !listEl.contains(e.target)) {
      listEl.classList.add("hidden");
    }
  });

  if (clearBtnEl) {
    clearBtnEl.addEventListener("click", () => {
      inputEl.value = "";
      updateClearBtn();
      if (snapNoteEl) snapNoteEl.classList.add("hidden");
      listEl.classList.add("hidden");
      onPick(null);
      inputEl.focus();
    });
  }
}

const fromInput = document.getElementById("from-input");
const toInput = document.getElementById("to-input");
const clearFromBtn = document.getElementById("clear-from-btn");
const clearToBtn = document.getElementById("clear-to-btn");
const fromSnapNote = document.getElementById("from-snap-note");
const toSnapNote = document.getElementById("to-snap-note");
const routesHeadingEl = document.getElementById("routes-heading");
const routesListEl = document.getElementById("routes-list");
const routesCountEl = document.getElementById("routes-count");
const homeMapLabel = document.getElementById("home-map-label");

wireHybridAutocomplete(fromInput, document.getElementById("from-suggestions"), clearFromBtn, fromSnapNote, (stop) => {
  state.fromStop = stop;
  renderHomeRoutesOrDepartures();
}, false);

wireHybridAutocomplete(toInput, document.getElementById("to-suggestions"), clearToBtn, toSnapNote, (stop) => {
  state.toStop = stop;
  renderHomeRoutesOrDepartures();
}, true);

document.getElementById("swap-btn").addEventListener("click", () => {
  const temp = state.fromStop;
  state.fromStop = state.toStop;
  state.toStop = temp;
  fromInput.value = state.fromStop ? state.fromStop.name : "";
  toInput.value = state.toStop ? state.toStop.name : "";
  fromSnapNote.classList.add("hidden");
  toSnapNote.classList.add("hidden");
  clearFromBtn.classList.toggle("hidden", !fromInput.value);
  clearToBtn.classList.toggle("hidden", !toInput.value);
  renderHomeRoutesOrDepartures();
});

document.getElementById("gps-from-btn").addEventListener("click", () => {
  const previous = fromInput.value;
  detectUserLocation((nearest) => {
    if (previous !== fromInput.value) return;
    state.fromStop = {
      name: `Current location (near ${nearest.stop.name})`,
      lat: state.userCoords.lat,
      lng: state.userCoords.lng,
      isLocation: true,
      stopIds: nearest.stop.stopIds,
      lines: nearest.stop.lines
    };
    fromInput.value = "Current location";
    fromSnapNote.textContent = `Nearest stop: ${nearest.stop.name} (${nearest.distance}m) · checking nearby buses`;
    fromSnapNote.classList.remove("hidden");
    clearFromBtn.classList.remove("hidden");
    startSilentBackgroundTracking();
    renderHomeRoutesOrDepartures();
  });
});

function refreshNetwork() {
  const full = state.activeTab === "maps";
  if (full && mapCtrl.map) return;
  const trip = full ? state.activeRoute : state.previewRoute;
  drawNetwork(byId(full ? "network" : "overview"), roadSegments, state.stopsList, trip, state.fromStop, getActivePings());
}

function previewRouteOnHomeMap(route) {
  state.previewRoute = route;
  homeMapLabel.textContent = route ? `${route.shortName} · Open map` : "Open map";
  refreshNetwork();
}

function openTrip(route) {
  if (state.liveRide.active && state.activeRoute !== route) {
    switchTab("maps");
    showToast("End the current ride before switching lines.");
    return;
  }
  state.activeRoute = route;
  switchTab("maps");
}

function inspectBusLineOnHome(routeObj) {
  const dir = routeObj.directions?.[0];
  if (!dir) return;
  const orderedStops = dir.stopIds.map((id) => state.stopsById.get(id)).filter(Boolean);
  if (orderedStops.length < 2) return;

  // The directory previews the entire pattern starting at its first stop.
  const boardStop = orderedStops[0];
  const routePreview = {
    shortName: routeObj.shortName,
    displayName: routeObj.displayName,
    orderedStops,
    shapeId: dir.shapeId || null,
    shapeCoords: getFullShapeCoords(dir.shapeId, orderedStops),
    isFullLine: true,
    boardStop,
    walkToBoardM: 0,
    walkOrigin: null,
    departures: getUpcomingDepartures(boardStop.id, routeObj.shortName, 3)
  };
  openTrip(routePreview);
}

const badgeColors = ["#1a59bc","#bb3924","#107363","#704399","#9e3e73","#265478"];
const badgeColor = line => badgeColors[parseInt(line, 10) % badgeColors.length] || badgeColors[0];
function lineName(value) {
  return value.toLowerCase().replace(/\b[a-z]/g, c => c.toUpperCase()).replaceAll(" - ", " – ");
}

function renderHomeRoutesOrDepartures() {
  if (state.activeTab !== "home") return;
  const { fromStop, toStop } = state;
  const rows = !fromStop ? [] : toStop ? findMatchingRoutes(fromStop, toStop) : findNearbyBusesWithNearestBoarding(fromStop);
  previewRouteOnHomeMap(toStop ? rows[0] || null : null);
  routesHeadingEl.textContent = toStop ? "Direct buses" : "Nearby departures";
  routesCountEl.textContent = fromStop
    ? `${rows.length} ${rows.length === 1 ? "line" : "lines"} · Scheduled times in Imperia`
    : "Choose a starting point to see departures.";
  if (!rows.length) {
    routesListEl.innerHTML = fromStop ? `<p class="card meta-text">${toStop ? "No direct bus found. Try a nearby stop or browse all buses." : "No stops within 1.1 km. Choose another starting point."}</p>` : "";
    return;
  }
  routesListEl.innerHTML = rows.map((row, i) => {
    const eta = formatEtaLabel(row.departures[0]);
    const hint = row.boardStop.name + (row.walkToBoardM > 150 ? " · " + formatWalk(row.walkToBoardM) : "");
    return `
      <button class="route-card" data-idx="${i}" type="button">
        <span class="route-card-left">
          <span class="line-badge" style="--badge:${badgeColor(row.shortName)}">${escapeHtml(row.shortName)}</span>
          <span style="min-width:0">
            <span class="route-title">${escapeHtml(lineName(row.displayName))}</span>
            <span class="route-next">${escapeHtml(hint)}</span>
          </span>
        </span>
        <span class="route-right">
          <span class="eta-time">${escapeHtml(eta.primary)}</span>
          <span class="eta-sub">${row.alertsCount ? "⚠ " : ""}${escapeHtml(eta.secondary)}</span>
        </span>
      </button>`;
  }).join("");
  routesListEl.onclick = e => {
    const button = e.target.closest(".route-card");
    if (!button) return;
    const row = rows[button.dataset.idx];
    if (row.orderedStops) return openTrip(row);
    const route = state.routesByShort.get(row.shortName);
    const id = row.boardStop.id;
    const dir = route?.directions.find(d => d.stopIds.includes(id) && d.stopIds.indexOf(id) < d.stopIds.length-1);
    if (!dir) return route ? inspectBusLineOnHome(route) : showToast("No stop sequence available.");
    const orderedStops = dir.stopIds.slice(dir.stopIds.indexOf(id)).map(key => state.stopsById.get(key)).filter(Boolean);
    openTrip({ ...row, orderedStops, walkOrigin: row.walkToBoardM > 140 ? fromStop : null });
  };
}

const allBusesModal = document.getElementById("all-buses-modal");
const allBusesListEl = document.getElementById("all-buses-list");
const allBusesFilterEl = document.getElementById("all-buses-filter");
const allBusesSubEl = document.getElementById("all-buses-sub");

function renderAllBusesSheet(filter = "") {
  const q = filter.trim().toLowerCase();
  const list = state.routes.filter((r) => {
    if (!q) return true;
    return `${r.shortName} ${r.displayName || ""}`.toLowerCase().includes(q);
  });

  allBusesSubEl.textContent = `${list.length} of ${state.routes.length} Riviera Trasporti lines`;
  allBusesListEl.innerHTML = !list.length ? '<p class="meta-text">No lines found. Try a different town or number.</p>' : list
    .map(
      (r) => `
        <button class="found-bus-option" data-short="${escapeHtml(r.shortName)}" type="button">
          <span class="found-bus-badge" style="--badge:${badgeColor(r.shortName)}">${escapeHtml(r.shortName)}</span>
          <div style="min-width: 0;">
            <div class="found-bus-name">${escapeHtml(lineName(r.displayName))}</div>
            <div class="found-bus-sub">${r.directions?.[0]?.stopIds?.length || 0} stops · ${r.directions?.length || 1} pattern${(r.directions?.length || 1) > 1 ? "s" : ""}</div>
          </div>
        </button>
      `
    )
    .join("");

  allBusesListEl.querySelectorAll("button[data-short]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const routeObj = state.routesByShort.get(btn.dataset.short);
      allBusesModal.classList.add("hidden");
      if (state.activeTab !== "home") switchTab("home");
      if (routeObj) inspectBusLineOnHome(routeObj);
    });
  });
}

document.getElementById("dock-buses-btn")?.addEventListener("click", () => {
  allBusesFilterEl.value = "";
  renderAllBusesSheet("");
  allBusesModal.classList.remove("hidden");
});

document.getElementById("open-all-buses-btn").addEventListener("click", () => {
  allBusesFilterEl.value = "";
  renderAllBusesSheet("");
  allBusesModal.classList.remove("hidden");
});

allBusesFilterEl.addEventListener("input", () => renderAllBusesSheet(allBusesFilterEl.value));
document.getElementById("close-all-buses-btn").addEventListener("click", () => {
  allBusesModal.classList.add("hidden");
});

document.getElementById("expand-map-btn").addEventListener("click", () => {
  if (state.previewRoute) openTrip(state.previewRoute);
  else switchTab("maps");
});

// ==================== FULL MAP HUD ====================
function renderRouteOnFullMap(route, redrawRoute = true) {
  const hud = document.getElementById("route-hud");
  const dangerBanner = document.getElementById("danger-banner");
  const pillText = document.getElementById("map-pill-text");
  const stopListEl = document.getElementById("hud-stop-list");

  const stops = route.orderedStops;
  const dangerStopIds = getDangerStopIdsForRoute(route);
  const firstDangerIndex = stops.findIndex((s) => dangerStopIds.has(s.id));

  if (state.liveRide?.active && state.liveRide.routeShort !== route.shortName) {
    stopLiveRide(false);
  }
  if (!route._roadSnapped) {
    const built = buildRoadCoordsForStops(stops);
    if (built.coords) route.shapeCoords = built.coords;
    if (built.missingPairs.length === 0 && roadSegmentsLoaded) route._roadSnapped = true;
  }
  const isSameLiveRide = !!(state.liveRide?.active && state.liveRide.routeShort === route.shortName);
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
  }
  ensureRoadSnappedRoute(route, "maps");
  mapCtrl.renderPings(getActivePings());

  route.departures = getUpcomingDepartures(route.boardStop.id, route.shortName);
  const eta = formatEtaLabel(route.departures[0]);
  pillText.textContent = `${route.shortName} · ${stops[0].name}`;
  document.getElementById("hud-line-badge").textContent = route.shortName;
  byId("hud-headsign").textContent = lineName(route.displayName);
  byId("hud-line-badge").style.setProperty("--badge", badgeColor(route.shortName));
  document.getElementById("hud-stops-meta").textContent = eta.primary !== "—"
    ? `Next ${eta.primary} (${eta.secondary}) · ${stops.length - 1} stops`
    : `${stops.length - 1} stops to ${stops[stops.length - 1].name}`;

  document.getElementById("hud-board-label").textContent =
    route.walkToBoardM > 150 ? `Board (${formatWalk(route.walkToBoardM)})` : "Board at";
  document.getElementById("hud-current-stop").textContent = stops[0].name;
  document.getElementById("hud-next-stop").textContent = stops[1]?.name || stops[0].name;

  if (firstDangerIndex !== -1) {
    const flaggedStop = stops[firstDangerIndex];
    const earlierStop = firstDangerIndex > 0 ? stops[firstDangerIndex - 1] : null;
    const matchingPing = getActivePings().find(
      (p) => getDistanceMeters(p.lat, p.lng, flaggedStop.lat, flaggedStop.lng) <= 220
    );
    const expNote = matchingPing ? ` (expires in ${getPingMinsLeft(matchingPing)}m)` : "";
    dangerBanner.textContent = earlierStop
      ? `Alert near ${flaggedStop.name}${expNote}. Stay alert or step off 1 stop earlier at ${earlierStop.name}.`
      : `Alert right at ${flaggedStop.name}${expNote}. Stay alert on bus ${route.shortName}.`;
    dangerBanner.classList.remove("hidden");
  } else {
    dangerBanner.classList.add("hidden");
  }

  stopListEl.innerHTML = stops
    .map((s, idx) => {
      const isDanger = dangerStopIds.has(s.id);
      const tag = idx === 0 ? "Board" : idx === stops.length - 1 ? "Exit" : isDanger ? "Alert" : "";
      return `<li class="${isDanger ? "is-danger" : ""}"><span>${escapeHtml(s.name)}</span><span class="meta-text">${tag}</span></li>`;
    })
    .join("");

  hud.classList.remove("hidden");
  syncLiveRideUI();
  if (redrawRoute && state.userCoords) refreshRideProximityCheck();
}

document.getElementById("hud-clear-btn").addEventListener("click", () => {
  stopLiveRide(false);
  state.activeRoute = null;
  state.previewRoute = null;
  mapCtrl.clearRoute();
  document.getElementById("route-hud").classList.add("hidden");
  document.getElementById("map-pill-text").textContent = "Imperia Live Map";
  homeMapLabel.textContent = "Open map";
  refreshNetwork();
});

document.getElementById("live-status-pill").addEventListener("click", () => {
  requireAuth(() => switchTab("maps"));
});

document.getElementById("map-locate-btn").addEventListener("click", () => {
  detectUserLocation((nearest) => {
    mapCtrl.setUserLocation(state.userCoords.lat, state.userCoords.lng, true);
    showToast(`Near ${nearest.stop.name}`);
  });
});

// ==================== LIVE COMMUNITY TAB ====================
const commInput = document.getElementById("comm-input");
const commCharCount = document.getElementById("comm-char-count");
const commError = document.getElementById("comm-error");
const commFeed = document.getElementById("community-feed");

document.querySelectorAll(".seg-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".seg-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    state.communityType = btn.dataset.type;
    commInput.placeholder =
      state.communityType === "feature"
        ? "Suggest a useful feature to improve this app..."
        : "Share a helpful bus or route tip for Imperia riders...";
  });
});

document.querySelectorAll("#community-filter-bar .filter-chip").forEach((chip) => {
  chip.addEventListener("click", () => {
    document.querySelectorAll("#community-filter-bar .filter-chip").forEach((c) => c.classList.remove("active"));
    chip.classList.add("active");
    state.communityFilter = chip.dataset.cat;
    renderCommunityFeed();
  });
});

commInput.addEventListener("input", () => {
  commCharCount.textContent = `${commInput.value.length}/220`;
  commError.classList.add("hidden");
});

function isRespectfulPost(text) {
  if (text.length < 8) return "Write at least a short sentence so others can understand your idea.";
  if (BLOCKED_TERMS_RE.test(text)) return "Keep posts constructive — hate speech or abusive language isn't allowed.";
  const letters = text.replace(/[^a-zA-Z]/g, "");
  if (letters.length >= 16 && letters === letters.toUpperCase()) {
    return "Avoid posting in all caps — keep feedback calm and readable.";
  }
  return null;
}

document.getElementById("community-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const text = commInput.value.trim();
  const violation = isRespectfulPost(text);
  if (violation) {
    commError.textContent = violation;
    commError.classList.remove("hidden");
    return;
  }

  requireAuth(async () => {
    try {
      await fb.createCommunityPost({
        uid: state.user.uid,
        author: state.user.name || "Imperia Rider",
        type: state.communityType,
        text
      });
      commInput.value = "";
      commCharCount.textContent = "0/220";
      commError.classList.add("hidden");
      showToast("Posted to Community");
    } catch (err) {
      commError.textContent = err.message || "Could not post right now.";
      commError.classList.remove("hidden");
    }
  });
});

function renderCommunityFeed() {
  const viewerUid = state.user?.uid || "";
  const posts = state.communityPosts
    .filter((p) => state.communityFilter === "all" || p.type === state.communityFilter)
    .sort((a, b) => (b.upvotes || 0) - (a.upvotes || 0) || b.createdAt - a.createdAt);

  if (posts.length === 0) {
    commFeed.innerHTML = `<div class="card squircle meta-text">No posts yet. Share the first feature idea or Imperia bus insight above.</div>`;
    return;
  }

  commFeed.innerHTML = posts
    .map((p) => {
      const hasUpvoted = viewerUid && (p.upvotedBy || []).includes(viewerUid);
      const isFeature = p.type === "feature";
      return `
        <article class="card squircle post-card">
          <div class="post-meta">
            <span class="post-author">${escapeHtml(p.author || "Rider")}</span>
            <span class="post-badge ${isFeature ? "is-feature" : ""}">${isFeature ? "Feature idea" : "Route insight"}</span>
          </div>
          <p class="post-body">${escapeHtml(p.text)}</p>
          <div class="post-footer">
            <span class="meta-text">${formatTimeAgo(p.createdAt)}</span>
            <button class="upvote-btn ${hasUpvoted ? "upvoted" : ""}" data-post-id="${escapeHtml(p.id)}" type="button">
              <span>▲</span>
              <span>${p.upvotes || 0}</span>
            </button>
          </div>
        </article>
      `;
    })
    .join("");

  commFeed.querySelectorAll(".upvote-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      requireAuth(async () => {
        const post = state.communityPosts.find((p) => p.id === btn.dataset.postId);
        if (!post) return;
        const already = (post.upvotedBy || []).includes(state.user.uid);
        try {
          await fb.togglePostUpvote(post.id, state.user.uid, already);
        } catch (err) {
          showToast(err.message || "Could not update vote.");
        }
      });
    });
  });
}

// ==================== SILENT BACKGROUND TRACKER (3-USER FIRESTORE CONSENSUS) ====================
const stopVerifyModal = document.getElementById("stop-verify-modal");
const verifyStopTitle = document.getElementById("verify-stop-title");
const verifyStopPlace = document.getElementById("verify-stop-place");
const verifyStopMeta = document.getElementById("verify-stop-meta");
const verifyStopNameInput = document.getElementById("verify-stop-name-input");

function hasKnownStopForLineNear(lat, lng, busLine) {
  return state.stopsList.some(
    (s) => (s.lines || []).includes(busLine) && getDistanceMeters(lat, lng, s.lat, s.lng) <= KNOWN_STOP_RADIUS_M
  );
}

function inferBusLineFromRecentPoints(points) {
  if (state.activeRoute?.shortName) return state.activeRoute.shortName;
  if (!points || points.length === 0) return null;

  const lineHits = new Map();
  points.forEach((pt) => {
    state.stopsList.forEach((s) => {
      if (getDistanceMeters(pt.lat, pt.lng, s.lat, s.lng) <= 120) {
        (s.lines || []).forEach((l) => lineHits.set(l, (lineHits.get(l) || 0) + 1));
      }
    });
  });

  let bestLine = null;
  let bestCount = 0;
  lineHits.forEach((count, line) => {
    if (count > bestCount) {
      bestCount = count;
      bestLine = line;
    }
  });
  return bestCount >= 2 ? bestLine : null;
}

async function reverseGeocodeLabel(lat, lng) {
  try {
    const res = await fetch(`https://photon.komoot.io/reverse?lat=${lat}&lon=${lng}`);
    if (!res.ok) return `${lat.toFixed(4)}, ${lng.toFixed(4)}`;
    const json = await res.json();
    const p = json.features?.[0]?.properties;
    if (!p) return `${lat.toFixed(4)}, ${lng.toFixed(4)}`;
    return [p.name, p.street].filter(Boolean).join(" · ") || p.city || `${lat.toFixed(4)}, ${lng.toFixed(4)}`;
  } catch {
    return `${lat.toFixed(4)}, ${lng.toFixed(4)}`;
  }
}

async function triggerSilentStopPopup(lat, lng, busLine) {
  state.tracker.pendingSpot = { lat, lng, busLine };
  state.tracker.lastPromptAt = Date.now();

  verifyStopTitle.textContent = `Is this a stop for Bus ${busLine}?`;
  verifyStopPlace.textContent = "Checking street...";
  verifyStopMeta.textContent = `When ${REQUIRED_STOP_VOTES} riders confirm, this stop is added (+1 pt each)`;
  verifyStopNameInput.value = "";
  stopVerifyModal.classList.remove("hidden");

  const label = await reverseGeocodeLabel(lat, lng);
  verifyStopPlace.textContent = label;
  verifyStopNameInput.placeholder = `Optional stop name (${label})`;
}

function startSilentBackgroundTracking() {
  if (!navigator.geolocation || state.tracker.watchId !== null) return;

  state.tracker.watchId = navigator.geolocation.watchPosition(
    (pos) => {
      const { latitude: lat, longitude: lng, speed } = pos.coords;
      const now = Date.now();
      const t = state.tracker;

      state.userCoords = { lat, lng };
      mapCtrl.setUserLocation(lat, lng, false);

      let speedMps = typeof speed === "number" && speed >= 0 ? speed : 0;
      if (speedMps === 0 && t.lastPos) {
        const dt = (now - t.lastPos.time) / 1000;
        if (dt >= 2) {
          speedMps = getDistanceMeters(t.lastPos.lat, t.lastPos.lng, lat, lng) / dt;
        }
      }
      t.lastPos = { lat, lng, time: now };

      if (speedMps >= BUS_SPEED_MPS) {
        t.wasMoving = true;
        t.stoppedSince = null;
        t.recentPoints.push({ lat, lng, time: now });
        if (t.recentPoints.length > 20) t.recentPoints.shift();
        t.inferredLine = inferBusLineFromRecentPoints(t.recentPoints) || t.inferredLine;
      } else if (t.wasMoving && speedMps <= STOP_SPEED_MPS) {
        if (!t.stoppedSince) t.stoppedSince = now;
        if (now - t.stoppedSince >= EXIT_DWELL_MS && now - t.lastPromptAt > 180000) {
          const line = state.activeRoute?.shortName || t.inferredLine;
          t.wasMoving = false;
          t.stoppedSince = null;
          t.recentPoints = [];
          if (line && !hasKnownStopForLineNear(lat, lng, line)) {
            triggerSilentStopPopup(lat, lng, line);
          }
        }
      }
    },
    () => {},
    { enableHighAccuracy: true, maximumAge: 4000, timeout: 12000 }
  );
}

document.getElementById("verify-yes-btn").addEventListener("click", () => {
  requireAuth(async () => {
    const spot = state.tracker.pendingSpot;
    if (!spot) return;

    const customName = verifyStopNameInput.value.trim() || verifyStopPlace.textContent.trim();
    try {
      const res = await fb.voteForUnmappedStop({
        uid: state.user.uid,
        busLine: spot.busLine,
        lat: spot.lat,
        lng: spot.lng,
        suggestedName: customName,
        clusterRadiusM: CANDIDATE_CLUSTER_M,
        requiredVotes: REQUIRED_STOP_VOTES,
        distFn: getDistanceMeters
      });

      if (res.status === "promoted") {
        showToast(`Stop "${res.name}" verified & live! +1 pt awarded to all 3 riders.`);
      } else if (res.status === "duplicate") {
        showToast(`You already confirmed this spot (${res.count}/${REQUIRED_STOP_VOTES}).`);
      } else {
        showToast(`Confirmed (${res.count}/${REQUIRED_STOP_VOTES}) · ${REQUIRED_STOP_VOTES - res.count} more needed.`);
      }
      stopVerifyModal.classList.add("hidden");
    } catch (err) {
      showToast(err.message || "Could not submit stop confirmation.");
    }
  });
});

document.getElementById("verify-no-btn").addEventListener("click", () => stopVerifyModal.classList.add("hidden"));
document.getElementById("close-verify-btn").addEventListener("click", () => stopVerifyModal.classList.add("hidden"));

// ==================== "FOUND HIM" (LIVE FIRESTORE PINGS + 15-MIN FREEZE) ====================
const foundModal = document.getElementById("found-modal");
const foundStopNameEl = document.getElementById("found-stop-name");
const foundStopDistEl = document.getElementById("found-stop-dist");
const foundBusListEl = document.getElementById("found-bus-list");
const submitFoundBtn = document.getElementById("submit-found-btn");
const foundSearchInput = document.getElementById("found-stop-search");

function openFoundSheet() {
  requireAuth(() => {
    state.foundStop = null;
    state.foundBus = null;
    foundBusListEl.replaceChildren();
    foundSearchInput.value = "";
    foundModal.classList.remove("hidden");
    updateFreezeUI();

    if (state.userCoords) {
      const nearest = findNearestStop(state.userCoords.lat, state.userCoords.lng);
      if (nearest) setFoundStop(nearest.stop, `${nearest.distance} m from your location`);
    } else {
      detectUserLocation(
        (nearest) => {
          if (!state.foundStop) setFoundStop(nearest.stop, `${nearest.distance} m from your location`);
        },
        () => {
          if (state.foundStop) return;
          foundStopNameEl.textContent = "Pick your stop below";
          foundStopDistEl.textContent = "Location unavailable";
        }
      );
    }
  });
}

function setFoundStop(stop, distLabel) {
  if (!stop) return;
  state.foundStop = stop;
  state.foundBus = null;
  foundStopNameEl.textContent = stop.name;
  foundStopDistEl.textContent = distLabel;

  const nearbyLines = new Set(stop.lines || []);
  state.stopsList.forEach((s) => {
    if (getDistanceMeters(stop.lat, stop.lng, s.lat, s.lng) <= 500) {
      (s.lines || []).forEach((l) => nearbyLines.add(l));
    }
  });

  foundBusListEl.innerHTML = Array.from(nearbyLines)
    .map((line) => {
      const displayName = getRouteDisplayName(line);
      const nextDep = getUpcomingDepartures(stop.stopIds || [stop.id], line, 1)[0];
      const eta = formatEtaLabel(nextDep);
      const subText = nextDep ? `Next at ${eta.primary} (${eta.secondary})` : "Riviera Trasporti";

      return `
        <button class="found-bus-option" data-line="${escapeHtml(line)}" type="button">
          <span class="found-bus-badge">${escapeHtml(line)}</span>
          <div style="min-width: 0;">
            <div class="found-bus-name">${escapeHtml(displayName)}</div>
            <div class="found-bus-sub">${escapeHtml(subText)}</div>
          </div>
        </button>
      `;
    })
    .join("");

  foundBusListEl.querySelectorAll(".found-bus-option").forEach((btn) => {
    btn.addEventListener("click", () => {
      foundBusListEl.querySelectorAll(".found-bus-option").forEach((b) => b.classList.remove("selected"));
      btn.classList.add("selected");
      state.foundBus = btn.dataset.line;
      updateFreezeUI();
    });
  });

  updateFreezeUI();
}

function updateFreezeUI() {
  clearInterval(freezeTimer);
  const lastPing = Math.max(state.lastPingAt, state.user?.lastPingAt || 0);
  const remaining = FREEZE_MS - (Date.now() - lastPing);

  if (remaining > 0) {
    const tick = () => {
      const left = FREEZE_MS - (Date.now() - Math.max(state.lastPingAt, state.user?.lastPingAt || 0));
      if (left <= 0) {
        clearInterval(freezeTimer);
        submitFoundBtn.textContent = "Confirm Alert";
        submitFoundBtn.disabled = !(state.foundStop && state.foundBus);
        return;
      }
      const mins = Math.floor(left / 60000);
      const secs = String(Math.floor((left % 60000) / 1000)).padStart(2, "0");
      submitFoundBtn.textContent = `Freeze active · ${mins}:${secs}`;
      submitFoundBtn.disabled = true;
    };
    tick();
    freezeTimer = setInterval(tick, 1000);
  } else {
    submitFoundBtn.textContent = "Confirm Alert";
    submitFoundBtn.disabled = !(state.foundStop && state.foundBus);
  }
}

wireHybridAutocomplete(foundSearchInput, document.getElementById("found-stop-suggestions"), null, null, (stop) => {
  if (stop) {
    const needsSnap = stop.isLocation || stop.isPlace || !Array.isArray(stop.stopIds) || stop.stopIds.length === 0;
    if (needsSnap) {
      const nearest = findNearestStop(stop.lat, stop.lng);
      if (nearest?.stop) {
        setFoundStop(nearest.stop, `Nearest stop to ${stop.name} (${nearest.distance}m)`);
      }
    } else {
      setFoundStop(stop, `Selected stop · ${(stop.lines || []).slice(0, 5).join(", ")}`);
    }
  }
}, false);

document.getElementById("found-redetect-btn").addEventListener("click", () => {
  detectUserLocation((nearest) => setFoundStop(nearest.stop, `${nearest.distance} m from your location`));
});

submitFoundBtn.addEventListener("click", async () => {
  if (!state.user || !state.foundStop || !state.foundBus) return;
  const lastPing = Math.max(state.lastPingAt, state.user.lastPingAt || 0);
  if (Date.now() - lastPing < FREEZE_MS) return;

  submitFoundBtn.disabled = true;
  const busLabel = `${state.foundBus} · ${getRouteDisplayName(state.foundBus)}`;
  const activePings = getActivePings();
  const existing = activePings.find(
    (p) =>
      p.busLine === state.foundBus &&
      getDistanceMeters(p.lat, p.lng, state.foundStop.lat, state.foundStop.lng) <= CONFIRM_RADIUS_M
  );

  try {
    if (existing) {
      if ((existing.confirmedBy || []).includes(state.user.uid)) {
        showToast("You already reported or confirmed this alert.");
        foundModal.classList.add("hidden");
        return;
      }
      await fb.confirmLivePing({ ping: existing, uid: state.user.uid });
      showToast("Confirmation sent · 2 pts in review");
    } else {
      await fb.createLivePing({
        uid: state.user.uid,
        busLine: state.foundBus,
        busLabel,
        stopName: state.foundStop.name,
        lat: state.foundStop.lat,
        lng: state.foundStop.lng,
        ttlMs: PING_TTL_MS
      });
      showToast("Report sent · 10 pts in review");
    }

    state.lastPingAt = Date.now();
    foundModal.classList.add("hidden");
  } catch (err) {
    showToast(err.code === "permission-denied"
      ? "This report may be closed or on cooldown. Check your pass."
      : "Could not send the alert. Please try again.");
  } finally {
    updateFreezeUI();
  }
});

document.getElementById("global-found-btn").addEventListener("click", openFoundSheet);
document.getElementById("close-found-btn").addEventListener("click", () => {
  clearInterval(freezeTimer);
  foundModal.classList.add("hidden");
});

// ==================== TOP BAR STATUS & ACCOUNT ====================
function updateLiveStatusPill() {
  const count = getActivePings().length;
  const pill = document.getElementById("live-status-pill");
  const text = document.getElementById("live-status-text");

  pill.classList.toggle("has-alerts", count > 0);
  pill.classList.toggle("offline", !fb.isFirebaseConfigured);
  text.textContent = !fb.isFirebaseConfigured ? "Alerts" : count > 0 ? `${count} alert${count > 1 ? "s" : ""}` : "Clear";
}

function updateTopAccountBadge() {
  const el = document.getElementById("top-account-avatar");
  if (state.user?.name) {
    el.textContent = state.user.name.slice(0, 1).toUpperCase();
  } else {
    el.innerHTML = `
      <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <circle cx="12" cy="8" r="4"></circle>
        <path d="M5 20c1.6-3.4 4.3-5 7-5s5.4 1.6 7 5"></path>
      </svg>`;
  }
}

function renderAccount() {
  const avatar = document.getElementById("account-avatar");
  const nameEl = document.getElementById("account-name");
  const emailEl = document.getElementById("account-email");
  const authBtn = document.getElementById("account-auth-btn");
  const profileSubEl = document.getElementById("profile-summary-sub");

  const inputName = document.getElementById("profile-display-name");
  const inputStop = document.getElementById("profile-home-stop");
  const inputBus = document.getElementById("profile-usual-bus");
  const inputEmergency = document.getElementById("profile-emergency");

  renderRewards();

  updateTopAccountBadge();

  if (!state.user) {
    avatar.textContent = "?";
    nameEl.textContent = "Guest";
    emailEl.textContent = "Sign in to sync profile & alerts";
    authBtn.textContent = "Sign in";
    profileSubEl.textContent = "Add regular stop, bus, or emergency contact";
    inputName.value = "";
    inputStop.value = "";
    inputBus.value = "";
    inputEmergency.value = "";
    return;
  }

  avatar.textContent = (state.user.name || "R").slice(0, 1).toUpperCase();
  nameEl.textContent = state.user.name;
  emailEl.textContent = state.user.email;
  authBtn.textContent = "Sign out";

  const savedBits = [state.user.homeStop, state.user.usualBus ? `Bus ${state.user.usualBus}` : ""].filter(Boolean);
  profileSubEl.textContent = savedBits.length > 0 ? savedBits.join(" · ") : "Add regular stop, bus, or emergency contact";

  inputName.value = state.user.name || "";
  inputStop.value = state.user.homeStop || "";
  inputBus.value = state.user.usualBus || "";
  inputEmergency.value = state.user.emergencyContact || "";

}
function renderRewards(gain = 0) {
  const uid = state.user?.uid;
  const rewards = state.rewards;
  const reportsCountEl = byId("reports-count-text");
  const activityEl = byId("activity-list");
  const stops = state.communityStops.filter(s => uid && s.rewardVersion === 1 && s.contributors?.includes(uid));
  const points = (state.user?.points || 0) + rewards.earned + stops.length;
  renderPass(points, rewards.approved, rewards.pending, !!uid, gain);
  const history = [
    ...rewards.history,
    ...stops.map(s => ({ busLabel: "New stop · Bus " + s.lines[0], stopName: s.name,
      status: "Verified · +1 pt", createdAt: s.createdAt })),
    ...(state.user?.history || [])
  ].sort((a, b) => b.createdAt - a.createdAt);
  reportsCountEl.textContent = history.length > 0
    ? `${history.length} item${history.length === 1 ? "" : "s"}`
    : "No activity yet";

  activityEl.innerHTML = history.length === 0
    ? `<li class="meta-text">No activity submitted yet.</li>`
    : history
        .map(
          (h) => `
            <li class="activity-item">
              <div style="min-width:0">
                <strong>${escapeHtml(h.busLabel || h.busLine || "Activity")}</strong>
                <div class="meta-text">${escapeHtml(h.stopName || "")}</div>
              </div>
              <span class="meta-text">${escapeHtml(h.status || "")}</span>
            </li>
          `
        )
        .join("");
}

document.getElementById("profile-details-form").addEventListener("submit", (e) => {
  e.preventDefault();
  requireAuth(async () => {
    const updates = {
      name: document.getElementById("profile-display-name").value.trim() || state.user.name,
      homeStop: document.getElementById("profile-home-stop").value.trim(),
      usualBus: document.getElementById("profile-usual-bus").value.trim(),
      emergencyContact: document.getElementById("profile-emergency").value.trim()
    };
    try {
      await fb.saveUserProfile(state.user.uid, updates);
      document.getElementById("profile-accordion").open = false;
      showToast("Saved to your account");
    } catch (err) {
      showToast(err.message || "Could not save profile.");
    }
  });
});

document.getElementById("account-auth-btn").addEventListener("click", async () => {
  if (state.user) {
    await fb.logoutUser();
    showToast("Signed out");
  } else {
    requireAuth(() => renderAccount());
  }
});

// ==================== GPS HELPER ====================
function detectUserLocation(onSuccess, onFail) {
  if (!navigator.geolocation) {
    if (onFail) onFail();
    return;
  }
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      state.userCoords = { lat: pos.coords.latitude, lng: pos.coords.longitude };
      const nearest = findNearestStop(state.userCoords.lat, state.userCoords.lng);
      if (nearest && onSuccess) onSuccess(nearest);
    },
    () => {
      if (onFail) onFail();
      else showToast("Allow location access or search any stop.");
    },
    { enableHighAccuracy: true, timeout: 8000 }
  );
}

// ==================== WIRE LIVE FIREBASE LISTENERS ====================
function connectFirebaseRealtime() {
  if (!fb.isFirebaseConfigured) {
    return;
  }

  fb.watchAuth((fbUser) => {
    state.unsubRewards?.();
    state.unsubRewards = null;
    state.rewards = { earned: 0, pending: 0, approved: 0, history: [] };
    state.lastPingAt = 0;
    resetPass();
    if (state.unsubUserProfile) {
      state.unsubUserProfile();
      state.unsubUserProfile = null;
    }

    if (!fbUser) {
      state.user = null;
      state.lastPingAt = 0;
      renderAccount();
      renderCommunityFeed();
      return;
    }

    // Immediate optimistic auth state, then hydrate live Firestore profile
    state.user = {
      uid: fbUser.uid,
      name: fbUser.displayName || fbUser.email?.split("@")[0] || "Imperia Rider",
      email: fbUser.email || "",
      points: 0,
      pendingPoints: 0,
      confirmedReports: 0,
      lastPingAt: 0,
      history: []
    };
    renderAccount();
    state.unsubRewards = subscribePass(fb, fbUser.uid, {
      receipts(summary, gain) {
        state.rewards = summary;
        renderRewards(gain);
      },
      cooldown(time) {
        state.lastPingAt = Math.max(state.lastPingAt, time);
        if (!foundModal.classList.contains("hidden")) updateFreezeUI();
      },
      reviewed(line, status) {
        showToast(status === "approved" ? `Bus ${line} verified · Points awarded` : `Bus ${line} declined · No points`);
      }
    });
    runPendingAuthAction();

    state.unsubUserProfile = fb.watchUserProfile(fbUser.uid, (profile) => {
      if (state.user?.uid !== fbUser.uid) return;
      state.user = profile;
      state.lastPingAt = Math.max(state.lastPingAt, profile.lastPingAt || 0);
      renderAccount();
      renderCommunityFeed();
    });
  });

  // Real-time pings across all Imperia phones
  fb.watchActivePings(PING_TTL_MS, (livePings) => {
    state.pings = livePings;
    updateLiveStatusPill();
    mapCtrl.renderPings(getActivePings());
    renderHomeRoutesOrDepartures();
    if (state.activeTab === "maps" && state.activeRoute) {
      renderRouteOnFullMap(state.activeRoute, false);
    }
  });

  // Real-time Community posts & upvotes
  fb.watchCommunityPosts((posts) => {
    state.communityPosts = posts;
    renderCommunityFeed();
  });

  // Real-time verified 3-rider community stops
  fb.watchCommunityStops((stops) => {
    state.communityStops = stops;
    renderRewards();
    rebuildStopIndexes();
    mapCtrl.renderBaseStops(state.stopsList);
  });
}

// ==================== BOOT ====================

function initMap() {
  if (mapCtrl.map || !window.L) return;
  mapCtrl.init();
  byId("network").hidden = true;
  mapCtrl.map.on("dragstart", () => {
    if (state.liveRide.active) state.liveRide.followGps = false;
  });
  if (state.userCoords) mapCtrl.setUserLocation(state.userCoords.lat, state.userCoords.lng, true);
}

function initShortcuts() {
  const names = ["Stazione di Imperia", "Università di Imperia", "Porto Maurizio", "Sanremo Autostazione"];
  const list = byId("quick-list");
  for (const name of names) {
    const place = IMPERIA_LANDMARKS.find(l => l.title === name);
    const button = document.createElement("button");
    button.className = "quick";
    button.append(document.querySelector(".place svg").cloneNode(true), name.replace(" di Imperia", "").replace(" Autostazione", ""));
    button.title = name;
    button.onclick = () => {
      state.toStop = { ...place, name, isPlace:true };
      toInput.value = name;
      clearToBtn.classList.remove("hidden");
      toSnapNote.classList.add("hidden");
      renderHomeRoutesOrDepartures();
      if (!state.fromStop) fromInput.focus();
      else byId("routes-section").scrollIntoView({block:"start"});
    };
    list.append(button);
  }
}

async function boot() {
  const tick = () => byId("clock").textContent = imperiaTime().text;
  tick();
  setInterval(tick, 10000);
  await loadBusData();
  state.fromStop = { ...IMPERIA_LANDMARKS[0], name:"Piazza Dante", isPlace:true };
  fromInput.value = state.fromStop.name;
  clearFromBtn.classList.remove("hidden");
  initShortcuts();
  renderHomeRoutesOrDepartures();
  renderAccount();
  renderCommunityFeed();
  updateLiveStatusPill();
  firebaseReady.then(module => {
    fb = module;
    connectFirebaseRealtime();
    updateLiveStatusPill();
  });
  // Only restore GPS automatically if the rider has already granted access.
  navigator.permissions?.query({name:"geolocation"}).then(status => {
    if (status.state === "granted" && fromInput.value === "Piazza Dante") byId("gps-from-btn").click();
  }).catch(() => {});
  new ResizeObserver(refreshNetwork).observe(byId("overview"));
  window.addEventListener("load", () => {
    if (state.activeTab === "maps" && !mapCtrl.map && window.L) switchTab("maps");
  });

  let lastActivePingKey = "";
  setInterval(() => {
    const active = getActivePings();
    const key = active.map((p) => p.id).join(",");
    updateLiveStatusPill();
    if (key !== lastActivePingKey) {
      lastActivePingKey = key;
      mapCtrl.renderPings(active);
      renderHomeRoutesOrDepartures();
      refreshNetwork();
      if (state.activeTab === "maps" && state.activeRoute) {
        renderRouteOnFullMap(state.activeRoute, false);
      }
    }
  }, 15000);

  setInterval(() => {
    renderHomeRoutesOrDepartures();
    if (state.activeTab === "maps" && state.activeRoute && !state.liveRide.active) {
      renderRouteOnFullMap(state.activeRoute, false);
    }
  }, 60000);

  window.addEventListener("resize", () => {
    mapCtrl.invalidateSize();
    refreshNetwork();
  });
}

boot();
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js").catch(() => {});
}

// ==================== LIVE "START RIDE" JOURNEY TRACKER ====================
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

  const route = state.activeRoute;
  hudRideBtn.disabled = true;
  hudRideBtn.textContent = "Checking your distance...";

  navigator.geolocation.getCurrentPosition(
    (pos) => {
      state.userCoords = { lat: pos.coords.latitude, lng: pos.coords.longitude };
      if (state.activeRoute !== route || state.liveRide.active) return;
      beginVerifiedLiveRide({
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
        heading: pos.coords.heading,
        speed: pos.coords.speed
      });
    },
    () => {
      if (state.activeRoute !== route || state.liveRide.active) return;
      syncLiveRideUI();
      showToast("Turn on Location Services to start a live ride.");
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
  else if (!mapCtrl.map) showToast("Connect to the live map to start tracking.");
  else requireAuth(startLiveRide);
}

hudRideBtn?.addEventListener("click", toggleLiveRide);

document.getElementById("map-locate-btn")?.addEventListener("click", () => {
  if (state.liveRide.active) {
    state.liveRide.followGps = true;
    mapCtrl.focusRideNavigation?.();
    return;
  }
  setTimeout(syncLiveRideUI, 800);
});

// Keep keyboard navigation in the active sheet and restore the opener on close.
for (const modal of document.querySelectorAll(".modal-backdrop")) {
  const close = modal.querySelector('[id^="close-"]');
  let opener;
  new MutationObserver(() => {
    if (modal.classList.contains("hidden")) {
      opener?.focus({preventScroll:true});
      return;
    }
    opener = document.activeElement;
    (modal.querySelector("#all-buses-filter") || close)?.focus({preventScroll:true});
  }).observe(modal, { attributes:true, attributeFilter:["class"] });
  modal.addEventListener("keydown", event => {
    if (event.key === "Escape") close?.click();
    if (event.key !== "Tab") return;
    const items = [...modal.querySelectorAll("input:enabled, button:enabled")].filter(el => el.getClientRects().length);
    const first = items[0], last = items.at(-1);
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });
}
