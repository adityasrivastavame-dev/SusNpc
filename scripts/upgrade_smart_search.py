import json
import math
import re
from pathlib import Path

BUSES_PATH = Path("data/imperia-buses.json")
APP_JS_PATH = Path("js/app.js")
CSS_PATH = Path("css/styles.css")
SW_PATH = Path("sw.js")


def haversine(a1, o1, a2, o2):
    r = 6371000
    p1, p2 = math.radians(a1), math.radians(a2)
    dp, dl = math.radians(a2 - a1), math.radians(o2 - o1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.atan2(math.sqrt(a), math.sqrt(1 - a))


def build_anchored_landmarks():
    buses = json.loads(BUSES_PATH.read_text(encoding="utf-8"))
    raw_stops = buses.get("stops", [])
    stops = list(raw_stops.values()) if isinstance(raw_stops, dict) else list(raw_stops)
    stops_by_id = {st["id"]: st for st in stops if isinstance(st, dict) and "id" in st}

    def find_stop_near(name_patterns, lat, lng, max_m=1500):
        best = None
        best_score = -1e9
        for s in stops:
            d = haversine(lat, lng, s["lat"], s["lng"])
            if d > max_m:
                continue
            nm = s.get("name", "").lower()
            if any(p in nm for p in name_patterns):
                sc = len(s.get("lines", [])) * 40 - d
                if sc > best_score:
                    best_score = sc
                    best = s
        return best

    def collect_exact_ids(name_sub, lat, lng, max_m=300):
        return [
            s["id"]
            for s in stops
            if name_sub in s.get("name", "").lower()
            and haversine(lat, lng, s["lat"], s["lng"]) <= max_m
        ]

    # Curated core Imperia & Riviera landmarks anchored to exact local GTFS coordinates
    specs = [
        {
            "title": "Piazza Dante",
            "subtitle": "Imperia City Center · Oneglia Bus Hub",
            "lat": 43.89021,
            "lng": 8.03958,
            "anchor": (["nannollo", "dante"], 400),
            "isPlaceCentroid": False,
            "popular": True,
            "aliases": ["piazza dante", "dante", "oneglia", "city center", "center", "centro", "imperia center", "largo nannollo piana", "nannollo"],
        },
        {
            "title": "Università di Imperia",
            "subtitle": "Via Nizza · UniGe Campus",
            "lat": 43.87286,
            "lng": 8.01040,
            "exactStopName": "universit",
            "isPlaceCentroid": False,
            "popular": True,
            "aliases": ["universita", "university", "uni", "unige", "campus", "college", "via nizza", "polo universitario"],
        },
        {
            "title": "Stazione di Imperia",
            "subtitle": "Imperia Train Station · Via Argine Destro",
            "lat": 43.89728,
            "lng": 8.03118,
            "anchor": (["stazione", "fs"], 600),
            "isPlaceCentroid": False,
            "popular": True,
            "aliases": ["stazione", "stazione imperia", "imperia fs", "train station", "station", "railway", "trenitalia", "treno"],
        },
        {
            "title": "Comune di Imperia",
            "subtitle": "City Hall · Viale Giacomo Matteotti",
            "lat": 43.88930,
            "lng": 8.03320,
            "anchor": (["comune", "matteotti"], 500),
            "isPlaceCentroid": False,
            "popular": True,
            "aliases": ["comune", "commune", "comune di imperia", "municipio", "city hall", "town hall", "matteotti", "viale matteotti"],
        },
        {
            "title": "Ospedale di Imperia",
            "subtitle": "Via Sant'Agata · Civil Hospital",
            "lat": 43.88860,
            "lng": 8.03150,
            "anchor": (["ospedale", "sant'agata", "sant agata"], 1800),
            "isPlaceCentroid": False,
            "popular": True,
            "aliases": ["ospedale", "ospedale imperia", "hospital", "pronto soccorso", "sant agata"],
        },
        {
            "title": "Porto Maurizio",
            "subtitle": "Piazza Roma · Via Cascione Center",
            "lat": 43.87720,
            "lng": 8.01850,
            "anchor": (["piazza roma", "cascione", "porto maurizio", "roma"], 900),
            "isPlaceCentroid": False,
            "popular": True,
            "aliases": ["porto maurizio", "piazza roma", "via cascione", "cascione", "parasio", "duomo", "porto"],
        },
        {
            "title": "Borgo Marina",
            "subtitle": "Imperia Beach & Tourist Harbor",
            "lat": 43.87230,
            "lng": 8.01910,
            "anchor": (["marina", "spiaggia"], 800),
            "isPlaceCentroid": False,
            "popular": False,
            "aliases": ["borgo marina", "marina", "beach", "spiaggia", "spiaggia d oro", "porto turistico"],
        },
        {
            "title": "Calata Cuneo",
            "subtitle": "Oneglia Harborfront & Restaurants",
            "lat": 43.88620,
            "lng": 8.04220,
            "anchor": (["calata", "cuneo", "spianata"], 700),
            "isPlaceCentroid": False,
            "popular": False,
            "aliases": ["calata cuneo", "cuneo", "oneglia port", "harbor", "harbour"],
        },
        {
            "title": "Borgo Prino",
            "subtitle": "Imperia West Beachfront",
            "lat": 43.86890,
            "lng": 8.00560,
            "anchor": (["prino"], 900),
            "isPlaceCentroid": False,
            "popular": False,
            "aliases": ["borgo prino", "prino", "prino beach"],
        },
        {
            "title": "Borgo Foce",
            "subtitle": "Imperia Porto Maurizio Coast",
            "lat": 43.87030,
            "lng": 8.01210,
            "anchor": (["foce"], 800),
            "isPlaceCentroid": False,
            "popular": False,
            "aliases": ["borgo foce", "foce"],
        },
        {
            "title": "Piazza Ulisse Calvi",
            "subtitle": "Imperia Oneglia",
            "lat": 43.88840,
            "lng": 8.04070,
            "anchor": (["calvi"], 600),
            "isPlaceCentroid": False,
            "popular": False,
            "aliases": ["piazza calvi", "ulisse calvi", "calvi"],
        },
        {
            "title": "Piazza Mameli",
            "subtitle": "Imperia Porto Maurizio",
            "lat": 43.87780,
            "lng": 8.01560,
            "anchor": (["mameli"], 700),
            "isPlaceCentroid": False,
            "popular": False,
            "aliases": ["piazza mameli", "mameli"],
        },
        {
            "title": "Olio Carli / Museo dell'Olivo",
            "subtitle": "Via Garessio · Imperia",
            "lat": 43.89500,
            "lng": 8.03650,
            "anchor": (["garessio", "carli", "nobel"], 700),
            "isPlaceCentroid": False,
            "popular": False,
            "aliases": ["olio carli", "carli", "museo dell olivo", "via garessio"],
        },
        {
            "title": "Caramagna",
            "subtitle": "Imperia North-West",
            "lat": 43.89060,
            "lng": 8.00630,
            "anchor": (["caramagna"], 1000),
            "isPlaceCentroid": True,
            "popular": False,
            "aliases": ["caramagna"],
        },
        {
            "title": "Piani di Imperia",
            "subtitle": "Imperia Valley",
            "lat": 43.88250,
            "lng": 7.99770,
            "anchor": (["piani"], 1200),
            "isPlaceCentroid": True,
            "popular": False,
            "aliases": ["piani", "piani di imperia"],
        },
        {
            "title": "Castelvecchio",
            "subtitle": "Imperia Oneglia North",
            "lat": 43.90370,
            "lng": 8.03450,
            "anchor": (["castelvecchio"], 1000),
            "isPlaceCentroid": True,
            "popular": False,
            "aliases": ["castelvecchio"],
        },
        {
            "title": "Diano Marina",
            "subtitle": "Town Center · Line 12",
            "lat": 43.90980,
            "lng": 8.08150,
            "anchor": (["diano"], 1400),
            "isPlaceCentroid": True,
            "popular": False,
            "aliases": ["diano", "diano marina"],
        },
        {
            "title": "San Bartolomeo al Mare",
            "subtitle": "Riviera · Line 12",
            "lat": 43.92250,
            "lng": 8.10080,
            "anchor": (["bartolomeo"], 1400),
            "isPlaceCentroid": True,
            "popular": False,
            "aliases": ["san bartolomeo", "bartolomeo"],
        },
        {
            "title": "Andora (Stazione FS)",
            "subtitle": "Andora Terminal · Line 12",
            "lat": 43.95220,
            "lng": 8.14190,
            "anchor": (["andora"], 1800),
            "isPlaceCentroid": True,
            "popular": False,
            "aliases": ["andora", "andora fs", "andora station"],
        },
        {
            "title": "San Lorenzo al Mare",
            "subtitle": "Coast & Bike Path · Line 12",
            "lat": 43.85430,
            "lng": 7.96390,
            "anchor": (["lorenzo"], 1400),
            "isPlaceCentroid": True,
            "popular": False,
            "aliases": ["san lorenzo", "san lorenzo al mare"],
        },
        {
            "title": "Arma di Taggia",
            "subtitle": "Bus & Train Hub · Line 12",
            "lat": 43.83580,
            "lng": 7.85480,
            "anchor": (["arma", "taggia"], 1800),
            "isPlaceCentroid": True,
            "popular": False,
            "aliases": ["arma", "taggia", "arma di taggia"],
        },
        {
            "title": "Sanremo Autostazione",
            "subtitle": "Sanremo Central Bus Station · Line 12",
            "lat": 43.81600,
            "lng": 7.77930,
            "anchor": (["autostazione", "sanremo"], 1800),
            "isPlaceCentroid": True,
            "popular": False,
            "aliases": ["sanremo", "san remo", "sanremo station", "autostazione"],
        },
        {
            "title": "Dolcedo",
            "subtitle": "Val Prino · Line 23",
            "lat": 43.90700,
            "lng": 7.95160,
            "anchor": (["dolcedo"], 1500),
            "isPlaceCentroid": True,
            "popular": False,
            "aliases": ["dolcedo"],
        },
        {
            "title": "Bordighera",
            "subtitle": "Town Center",
            "lat": 43.77960,
            "lng": 7.66950,
            "anchor": (["bordighera"], 1800),
            "isPlaceCentroid": True,
            "popular": False,
            "aliases": ["bordighera"],
        },
        {
            "title": "Ventimiglia",
            "subtitle": "Town Center & Station",
            "lat": 43.79050,
            "lng": 7.60850,
            "anchor": (["ventimiglia"], 1800),
            "isPlaceCentroid": True,
            "popular": False,
            "aliases": ["ventimiglia"],
        },
    ]

    landmarks = []
    for sp in specs:
        lat, lng = sp["lat"], sp["lng"]
        exact_ids = []
        if "exactStopName" in sp:
            exact_ids = collect_exact_ids(sp["exactStopName"], lat, lng, 350)
            if exact_ids:
                first_s = stops_by_id[exact_ids[0]]
                lat, lng = first_s["lat"], first_s["lng"]
        elif "anchor" in sp:
            pats, max_m = sp["anchor"]
            hit = find_stop_near(pats, lat, lng, max_m)
            if hit:
                lat, lng = hit["lat"], hit["lng"]

        entry = {
            "title": sp["title"],
            "subtitle": sp["subtitle"],
            "lat": round(lat, 6),
            "lng": round(lng, 6),
            "isPlaceCentroid": bool(sp["isPlaceCentroid"]),
            "popular": bool(sp["popular"]),
            "aliases": sp["aliases"],
        }
        if exact_ids:
            entry["stopIds"] = exact_ids
        landmarks.append(entry)

    return landmarks


def patch_app_js(landmarks):
    print("1/3 Installing unified Google-style search in js/app.js...")
    js = APP_JS_PATH.read_text(encoding="utf-8")

    # Replace ONLY searchLocalStops..wireHybridAutocomplete without touching DOM vars below it
    start_idx = js.find("function searchLocalStops(query)")
    assert start_idx != -1, "Could not locate searchLocalStops in js/app.js"
    wire_idx = js.find("function wireHybridAutocomplete(", start_idx)
    assert wire_idx != -1, "Could not locate wireHybridAutocomplete in js/app.js"

    # Walk balanced braces for wireHybridAutocomplete
    i = js.index("{", wire_idx)
    depth = 0
    mode = "code"
    n = len(js)
    end_idx = -1
    while i < n:
        ch = js[i]
        nxt = js[i + 1] if i + 1 < n else ""
        if mode == "code":
            if ch == "/" and nxt == "/":
                mode = "slc"; i += 2; continue
            if ch == "/" and nxt == "*":
                mode = "mlc"; i += 2; continue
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
                    end_idx = i + 1
                    break
        elif mode == "slc":
            if ch == "\n":
                mode = "code"
        elif mode == "mlc":
            if ch == "*" and nxt == "/":
                mode = "code"; i += 2; continue
        elif mode in ("sq", "dq", "tpl"):
            if ch == "\\":
                i += 2; continue
            if (mode == "sq" and ch == "'") or (mode == "dq" and ch == '"') or (mode == "tpl" and ch == "`"):
                mode = "code"
        i += 1
    assert end_idx != -1, "Could not find closing brace of wireHybridAutocomplete"

    landmarks_json = json.dumps(landmarks, ensure_ascii=False, indent=2)

    new_search_engine = f'''const IMPERIA_LANDMARKS = {landmarks_json};

function searchLandmarks(query) {{
  const qNorm = normSearchText(query);
  const qSq = squashDoubleLetters(qNorm);
  const ref = state.userCoords || IMPERIA_CENTER;

  if (!qNorm) {{
    return IMPERIA_LANDMARKS.filter((l) => l.popular).map((l) => ({{
      type: "landmark",
      landmark: l,
      title: l.title,
      subtitle: l.subtitle,
      lat: l.lat,
      lng: l.lng,
      score: 100
    }}));
  }}

  const tokens = qNorm.split(" ").filter(Boolean);
  const results = [];

  for (const l of IMPERIA_LANDMARKS) {{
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
    else if ((l.aliases || []).some((a) => {{
      const an = normSearchText(a);
      return an === qNorm || squashDoubleLetters(an) === qSq;
    }})) directBonus = 122;
    else if (titleNorm.startsWith(qNorm) || titleSq.startsWith(qSq)) directBonus = 104;
    else if ((l.aliases || []).some((a) => {{
      const an = normSearchText(a);
      return an.startsWith(qNorm) || squashDoubleLetters(an).startsWith(qSq);
    }})) directBonus = 94;

    let tokenSum = 0;
    let matched = 0;
    for (const token of tokens) {{
      const sc = scoreFuzzyToken(token, combinedNorm, combinedSq, wordsNorm, wordsSq);
      if (sc > 0) {{
        matched += 1;
        tokenSum += sc;
      }}
    }}

    if (matched !== tokens.length && directBonus === 0) continue;

    const avgToken = tokens.length ? tokenSum / tokens.length : 0;
    const distKm = getDistanceMeters(ref.lat, ref.lng, l.lat, l.lng) / 1000;
    const proxBonus = Math.max(-18, 28 - distKm * 1.15);
    const totalScore = 45 + directBonus + avgToken + proxBonus + (l.popular ? 10 : 0);

    results.push({{
      type: "landmark",
      landmark: l,
      title: l.title,
      subtitle: l.subtitle,
      lat: l.lat,
      lng: l.lng,
      score: totalScore
    }});
  }}

  return results.sort((a, b) => b.score - a.score).slice(0, 5);
}}

function searchLocalStopsScored(query) {{
  const qNorm = normSearchText(query);
  const ref = state.userCoords || IMPERIA_CENTER;

  if (!qNorm) {{
    return [...state.uniqueStops]
      .sort(
        (a, b) =>
          getDistanceMeters(ref.lat, ref.lng, a.lat, a.lng) -
          getDistanceMeters(ref.lat, ref.lng, b.lat, b.lng)
      )
      .slice(0, 6)
      .map((s) => ({{ stop: s, score: 50, distKm: getDistanceMeters(ref.lat, ref.lng, s.lat, s.lng) / 1000 }}));
  }}

  const tokens = qNorm.split(" ").filter(Boolean);
  const aliasExpansions = new Set();
  if (SEARCH_ALIASES[qNorm]) SEARCH_ALIASES[qNorm].forEach((a) => aliasExpansions.add(a));
  tokens.forEach((t) => {{
    const tSq = squashDoubleLetters(t);
    if (SEARCH_ALIASES[t]) SEARCH_ALIASES[t].forEach((a) => aliasExpansions.add(a));
    if (SEARCH_ALIASES[tSq]) SEARCH_ALIASES[tSq].forEach((a) => aliasExpansions.add(a));
  }});
  const aliasList = Array.from(aliasExpansions);

  const scored = [];
  for (const s of state.uniqueStops) {{
    const hayNorm = normSearchText(s.name);
    const haySquashed = squashDoubleLetters(hayNorm);
    const wordsNorm = hayNorm.split(" ").filter(Boolean);
    const wordsSquashed = wordsNorm.map(squashDoubleLetters);

    let totalScore = 0;
    let matchedCount = 0;

    for (const token of tokens) {{
      let tScore = scoreFuzzyToken(token, hayNorm, haySquashed, wordsNorm, wordsSquashed);
      if (tScore === 0 && (s.lines || []).some((l) => l.toLowerCase() === token)) {{
        tScore = 58;
      }}
      if (tScore === 0) {{
        const tAliases = SEARCH_ALIASES[token] || SEARCH_ALIASES[squashDoubleLetters(token)] || [];
        for (const al of tAliases) {{
          const alScore = scoreFuzzyToken(al, hayNorm, haySquashed, wordsNorm, wordsSquashed);
          if (alScore > tScore) tScore = Math.round(alScore * 0.85);
        }}
      }}
      if (tScore > 0) {{
        matchedCount += 1;
        totalScore += tScore;
      }}
    }}

    if (matchedCount < tokens.length && aliasList.length > 0) {{
      let bestAlias = 0;
      for (const al of aliasList) {{
        const sc = scoreFuzzyToken(al, hayNorm, haySquashed, wordsNorm, wordsSquashed);
        if (sc > bestAlias) bestAlias = sc;
      }}
      if (bestAlias > 0) {{
        matchedCount = tokens.length;
        totalScore = Math.max(totalScore, bestAlias * 0.88);
      }}
    }}

    if (matchedCount !== tokens.length) continue;

    let avgScore = totalScore / Math.max(1, tokens.length);
    if (hayNorm === qNorm) avgScore += 36;
    else if (hayNorm.startsWith(qNorm)) avgScore += 24;
    else if (haySquashed.startsWith(squashDoubleLetters(qNorm))) avgScore += 18;

    // Hub importance bonus (30-line hubs beat 1-line stops) + strong Imperia proximity curve
    const lineBonus = Math.min(24, (s.lines?.length || 1) * 1.6);
    const distKm = getDistanceMeters(ref.lat, ref.lng, s.lat, s.lng) / 1000;
    const proxBonus = distKm <= 3.5 ? (30 - distKm * 3.5) : Math.max(-45, 18 - distKm * 2.4);

    scored.push({{ stop: s, score: avgScore + lineBonus + proxBonus, distKm }});
  }}

  return scored
    .sort((a, b) => b.score - a.score || a.distKm - b.distKm)
    .slice(0, 8);
}}

function searchLocalStops(query) {{
  return searchLocalStopsScored(query).map((x) => x.stop);
}}

function searchMatchingBusLines(query) {{
  const qNorm = normSearchText(query);
  if (!qNorm) return [];
  const tokens = qNorm.split(" ").filter(Boolean);
  const scored = [];

  for (const r of state.routes) {{
    const raw = `${{r.shortName}} ${{r.displayName || ""}} ${{(r.directions || []).map((d) => d.headsign || "").join(" ")}}`;
    const hayNorm = normSearchText(raw);
    const haySquashed = squashDoubleLetters(hayNorm);
    const wordsNorm = hayNorm.split(" ").filter(Boolean);
    const wordsSquashed = wordsNorm.map(squashDoubleLetters);

    let total = 0;
    let ok = true;
    for (const token of tokens) {{
      const sc = scoreFuzzyToken(token, hayNorm, haySquashed, wordsNorm, wordsSquashed);
      if (sc <= 0) {{
        ok = false;
        break;
      }}
      total += sc;
    }}
    if (!ok) continue;
    const isExactNum = normSearchText(r.shortName) === qNorm;
    if (isExactNum) total += 90;
    scored.push({{ route: r, score: total, isExactNum }});
  }}

  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);
}}

const placeSearchCache = new Map();

async function searchPhotonPlaces(query, signal) {{
  const ref = state.userCoords || IMPERIA_CENTER;
  const cacheKey = `${{normSearchText(query)}}|${{ref.lat.toFixed(2)}},${{ref.lng.toFixed(2)}}`;
  if (placeSearchCache.has(cacheKey)) return placeSearchCache.get(cacheKey);

  const bbox = typeof PHOTON_BBOX === "string" ? PHOTON_BBOX : "7.49,43.74,8.20,44.12";
  const photonUrl =
    `https://photon.komoot.io/api/?q=${{encodeURIComponent(query)}}` +
    `&lat=${{ref.lat.toFixed(4)}}&lon=${{ref.lng.toFixed(4)}}&location_bias_scale=0.6&bbox=${{bbox}}&limit=8`;

  let results = [];
  try {{
    const res = await fetch(photonUrl, {{ signal }});
    if (res.ok) {{
      const data = await res.json();
      results = (data.features || []).map((f) => {{
        const p = f.properties || {{}};
        const [lng, lat] = f.geometry.coordinates;
        const title = p.name || p.street || "Place";
        const locality = p.city || p.town || p.village || p.county || "";
        const subParts = [p.street && p.street !== title ? p.street : "", locality].filter(Boolean);
        const isPlaceCentroid = ["city", "town", "village", "municipality", "locality", "suburb"].includes(p.type);
        const osmVal = String(p.osm_value || "").toLowerCase();
        const isImportant = ["square", "pedestrian", "university", "hospital", "station", "townhall", "attraction", "marketplace", "bus_station"].includes(osmVal);
        return {{
          isPlace: true,
          isPlaceCentroid,
          isImportant,
          title,
          subtitle: subParts.join(", ") || "Provincia di Imperia",
          cityNorm: normSearchText(locality),
          lat,
          lng
        }};
      }});
    }}
  }} catch (err) {{
    if (err?.name === "AbortError") throw err;
  }}

  // Free OpenStreetMap Nominatim fallback if Photon returned fewer than 2 strong local results
  const imperiaHits = results.filter((r) => getDistanceMeters(ref.lat, ref.lng, r.lat, r.lng) <= 8000);
  if (imperiaHits.length < 2 && query.trim().length >= 3) {{
    try {{
      const nomUrl =
        `https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&bounded=1` +
        `&viewbox=7.49,44.12,8.20,43.74&limit=6&q=${{encodeURIComponent(query)}}`;
      const nRes = await fetch(nomUrl, {{ signal, headers: {{ "Accept-Language": "it,en" }} }});
      if (nRes.ok) {{
        const nData = await nRes.json();
        const nomPlaces = (nData || []).map((item) => {{
          const addr = item.address || {{}};
          const lat = parseFloat(item.lat);
          const lng = parseFloat(item.lon);
          const title = item.name || addr.road || addr.pedestrian || (item.display_name || "").split(",")[0] || "Place";
          const locality = addr.city || addr.town || addr.village || addr.municipality || "Imperia";
          const subParts = [addr.road && addr.road !== title ? addr.road : "", locality].filter(Boolean);
          const isPlaceCentroid = ["city", "town", "village", "municipality", "suburb"].includes(item.addresstype);
          return {{
            isPlace: true,
            isPlaceCentroid,
            isImportant: ["square", "university", "hospital", "station", "townhall", "pedestrian"].includes(item.type),
            title,
            subtitle: subParts.join(", ") || "Provincia di Imperia",
            cityNorm: normSearchText(locality),
            lat,
            lng
          }};
        }}).filter((x) => Number.isFinite(x.lat) && Number.isFinite(x.lng));
        results = [...results, ...nomPlaces];
      }}
    }} catch (err) {{
      if (err?.name === "AbortError") throw err;
    }}
  }}

  // Deduplicate nearby identical places
  const unique = [];
  for (const r of results) {{
    const dup = unique.find(
      (u) =>
        normSearchText(u.title) === normSearchText(r.title) &&
        getDistanceMeters(u.lat, u.lng, r.lat, r.lng) < 180
    );
    if (!dup) unique.push(r);
  }}

  if (placeSearchCache.size > 80) placeSearchCache.clear();
  placeSearchCache.set(cacheKey, unique);
  return unique;
}}

function scoreExternalPlace(place, query) {{
  const qNorm = normSearchText(query);
  const qSq = squashDoubleLetters(qNorm);
  const ref = state.userCoords || IMPERIA_CENTER;
  const titleNorm = normSearchText(place.title);
  const titleSq = squashDoubleLetters(titleNorm);
  const fullNorm = normSearchText(`${{place.title}} ${{place.subtitle}}`);
  const wordsNorm = fullNorm.split(" ").filter(Boolean);
  const wordsSq = wordsNorm.map(squashDoubleLetters);
  const tokens = qNorm.split(" ").filter(Boolean);

  let score = 0;
  if (titleNorm === qNorm || titleSq === qSq) score += 108;
  else if (titleNorm.startsWith(qNorm) || titleSq.startsWith(qSq)) score += 88;
  else {{
    let sum = 0;
    for (const t of tokens) sum += scoreFuzzyToken(t, fullNorm, squashDoubleLetters(fullNorm), wordsNorm, wordsSq);
    score += tokens.length ? sum / tokens.length : 0;
  }}

  if (place.isImportant) score += 14;
  if (place.cityNorm === "imperia") score += 22;

  const distKm = getDistanceMeters(ref.lat, ref.lng, place.lat, place.lng) / 1000;
  const proxBonus = distKm <= 4 ? (28 - distKm * 3.5) : Math.max(-45, 16 - distKm * 2.2);
  return score + proxBonus;
}}

function wireHybridAutocomplete(inputEl, listEl, clearBtnEl, snapNoteEl, onPick, allowBusLinePick = false) {{
  let combinedItems = [];
  let activeIdx = -1;
  let debounceId = null;
  let controller = null;
  let lastPlaceItems = [];

  const updateClearBtn = () => {{
    if (clearBtnEl) clearBtnEl.classList.toggle("hidden", inputEl.value.trim().length === 0);
  }};

  const selectItem = (item) => {{
    if (!item) return;
    listEl.classList.add("hidden");
    activeIdx = -1;

    if (item.type === "route") {{
      inputEl.value = `Bus ${{item.route.shortName}} · ${{item.route.displayName}}`;
      updateClearBtn();
      if (snapNoteEl) snapNoteEl.classList.add("hidden");
      inspectBusLineOnHome(item.route);
      return;
    }}

    if (item.type === "landmark") {{
      const l = item.landmark;
      inputEl.value = l.title;
      updateClearBtn();
      const nearest = findNearestStop(l.lat, l.lng);
      if (l.stopIds && l.stopIds.length > 0) {{
        const firstStop = state.stopsById.get(l.stopIds[0]);
        if (snapNoteEl) snapNoteEl.classList.add("hidden");
        onPick({{
          id: l.stopIds[0],
          name: l.title,
          lat: l.lat,
          lng: l.lng,
          stopIds: l.stopIds,
          lines: firstStop?.lines || [],
          isPlace: false,
          isPlaceCentroid: false
        }});
      }} else {{
        if (snapNoteEl && nearest?.stop) {{
          snapNoteEl.textContent = `Nearest stop: ${{nearest.stop.name}} (${{nearest.distance}}m)`;
          snapNoteEl.classList.remove("hidden");
        }}
        onPick({{
          name: l.title,
          lat: l.lat,
          lng: l.lng,
          isPlace: true,
          isPlaceCentroid: !!l.isPlaceCentroid,
          stopIds: nearest?.stop?.stopIds || [],
          lines: nearest?.stop?.lines || []
        }});
      }}
      return;
    }}

    if (item.type === "stop") {{
      const s = item.stop;
      inputEl.value = s.name;
      updateClearBtn();
      if (snapNoteEl) snapNoteEl.classList.add("hidden");
      onPick(s);
      return;
    }}

    if (item.type === "place") {{
      const pl = item.place;
      inputEl.value = pl.title;
      updateClearBtn();
      const nearest = findNearestStop(pl.lat, pl.lng);
      if (snapNoteEl && nearest?.stop) {{
        snapNoteEl.textContent = `Nearest stop: ${{nearest.stop.name}} (${{nearest.distance}}m)`;
        snapNoteEl.classList.remove("hidden");
      }}
      onPick({{
        name: pl.title,
        lat: pl.lat,
        lng: pl.lng,
        isPlace: true,
        isPlaceCentroid: !!pl.isPlaceCentroid,
        stopIds: nearest?.stop?.stopIds || [],
        lines: nearest?.stop?.lines || []
      }});
    }}
  }};

  const renderDropdown = (queryText) => {{
    const q = queryText.trim();
    const qNorm = normSearchText(q);
    combinedItems = [];
    activeIdx = -1;

    if (!qNorm) {{
      // Empty focus: show Popular Imperia spots + nearest stops right away
      const pop = searchLandmarks("");
      const nearStops = searchLocalStopsScored("").slice(0, 3);
      let html = `<li class="sug-group-label">Popular in Imperia</li>`;
      pop.forEach((lm) => {{
        const idx = combinedItems.length;
        combinedItems.push(lm);
        html += `
          <li class="sug-item" data-idx="${{idx}}">
            <div class="sug-main">
              <span class="sug-title">${{escapeHtml(lm.title)}}</span>
              <span class="sug-sub">${{escapeHtml(lm.subtitle)}}</span>
            </div>
            <span class="sug-tag landmark-tag">Hub</span>
          </li>`;
      }});
      if (nearStops.length) {{
        html += `<li class="sug-group-label">Nearest Bus Stops</li>`;
        nearStops.forEach(({{ stop, distKm }}) => {{
          const idx = combinedItems.length;
          combinedItems.push({{ type: "stop", stop }});
          const distLabel = distKm < 1 ? `${{Math.round(distKm * 1000)}}m` : `${{distKm.toFixed(1)}}km`;
          const linesTxt = (stop.lines || []).slice(0, 4).join(", ");
          html += `
            <li class="sug-item" data-idx="${{idx}}">
              <div class="sug-main">
                <span class="sug-title">${{escapeHtml(stop.name)}}</span>
                <span class="sug-sub">${{escapeHtml(linesTxt ? `Bus ${{linesTxt}} · ${{distLabel}}` : distLabel)}}</span>
              </div>
              <span class="sug-tag">Stop</span>
            </li>`;
        }});
      }}
      listEl.innerHTML = html;
      listEl.classList.remove("hidden");
      return;
    }}

    // Unified Google-style ranked list: merge Landmarks + Stops + Live OSM/Photon Places
    const unified = [];

    const lmHits = searchLandmarks(q);
    lmHits.forEach((lm) => unified.push(lm));

    const stopHits = searchLocalStopsScored(q);
    stopHits.forEach(({{ stop, score, distKm }}) => {{
      const linesTxt = (stop.lines || []).slice(0, 5).join(", ");
      const distTxt = distKm < 1 ? `${{Math.round(distKm * 1000)}}m` : `${{distKm.toFixed(1)}}km`;
      unified.push({{
        type: "stop",
        stop,
        title: stop.name,
        subtitle: linesTxt ? `Bus ${{linesTxt}} · ${{distTxt}}` : distTxt,
        lat: stop.lat,
        lng: stop.lng,
        score
      }});
    }});

    lastPlaceItems.forEach((pl) => {{
      unified.push({{
        type: "place",
        place: pl,
        title: pl.title,
        subtitle: pl.subtitle,
        lat: pl.lat,
        lng: pl.lng,
        score: scoreExternalPlace(pl, q)
      }});
    }});

    if (allowBusLinePick) {{
      const busHits = searchMatchingBusLines(q);
      busHits.forEach(({{ route, score, isExactNum }}) => {{
        // Exact bus numbers (e.g. "12", "23", "30/2") rise to top; route names sit naturally in list
        const busScore = isExactNum ? 240 : Math.min(115, score);
        unified.push({{
          type: "route",
          route,
          title: `Bus ${{route.shortName}} · ${{route.displayName}}`,
          subtitle: "View full route & stops on map",
          lat: null,
          lng: null,
          score: busScore
        }});
      }});
    }}

    unified.sort((a, b) => b.score - a.score);

    // Deduplicate nearby near-identical entries (e.g. Landmark Piazza Dante vs Photon Piazza Dante)
    const deduped = [];
    for (const item of unified) {{
      if (deduped.length >= 7) break;
      if (item.lat != null && item.lng != null) {{
        const iNorm = normSearchText(item.title);
        const isDup = deduped.some((kept) => {{
          if (kept.lat == null || kept.lng == null) return false;
          const d = getDistanceMeters(kept.lat, kept.lng, item.lat, item.lng);
          const kNorm = normSearchText(kept.title);
          return d < 160 && (kNorm === iNorm || kNorm.includes(iNorm) || iNorm.includes(kNorm));
        }});
        if (isDup) continue;
      }}
      deduped.push(item);
    }}

    if (deduped.length === 0) {{
      listEl.innerHTML = `<li class="sug-empty">No matching places or stops found</li>`;
      listEl.classList.remove("hidden");
      return;
    }}

    let html = "";
    deduped.forEach((item) => {{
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
        <li class="sug-item" data-idx="${{idx}}">
          <div class="sug-main">
            <span class="sug-title">${{escapeHtml(item.title)}}</span>
            <span class="sug-sub">${{escapeHtml(item.subtitle)}}</span>
          </div>
          <span class="${{tagClass}}">${{tagText}}</span>
        </li>`;
    }});

    listEl.innerHTML = html;
    listEl.classList.remove("hidden");
  }};

  const triggerSearch = () => {{
    updateClearBtn();
    const val = inputEl.value.trim();
    lastPlaceItems = [];

    if (!val) {{
      if (controller) controller.abort();
      clearTimeout(debounceId);
      if (snapNoteEl) snapNoteEl.classList.add("hidden");
      onPick(null);
      renderDropdown("");
      return;
    }}

    // Instant 0ms render for Landmarks + Stops + Bus Lines
    renderDropdown(val);

    // Fetch live Photon + Nominatim results in parallel and smoothly re-rank
    clearTimeout(debounceId);
    if (val.length < 2) return;
    debounceId = setTimeout(async () => {{
      if (controller) controller.abort();
      controller = new AbortController();
      try {{
        const places = await searchPhotonPlaces(val, controller.signal);
        if (inputEl.value.trim() !== val) return;
        lastPlaceItems = places;
        renderDropdown(val);
      }} catch {{
        // aborted or offline
      }}
    }}, 180);
  }};

  inputEl.addEventListener("input", triggerSearch);
  inputEl.addEventListener("focus", () => {{
    renderDropdown(inputEl.value);
  }});

  inputEl.addEventListener("keydown", (e) => {{
    if (listEl.classList.contains("hidden") || combinedItems.length === 0) return;
    const rows = listEl.querySelectorAll(".sug-item");
    if (e.key === "ArrowDown") {{
      e.preventDefault();
      activeIdx = (activeIdx + 1) % combinedItems.length;
      rows.forEach((r, i) => r.classList.toggle("is-active", i === activeIdx));
    }} else if (e.key === "ArrowUp") {{
      e.preventDefault();
      activeIdx = (activeIdx - 1 + combinedItems.length) % combinedItems.length;
      rows.forEach((r, i) => r.classList.toggle("is-active", i === activeIdx));
    }} else if (e.key === "Enter") {{
      e.preventDefault();
      const pick = combinedItems[activeIdx >= 0 ? activeIdx : 0];
      if (pick) selectItem(pick);
    }} else if (e.key === "Escape") {{
      listEl.classList.add("hidden");
    }}
  }});

  // Use mousedown/pointerdown so selection fires cleanly before input blur on desktop & iOS
  listEl.addEventListener("mousedown", (e) => {{
    const li = e.target.closest(".sug-item");
    if (!li) return;
    e.preventDefault();
    const idx = Number(li.dataset.idx);
    if (Number.isInteger(idx) && combinedItems[idx]) selectItem(combinedItems[idx]);
  }});

  document.addEventListener("click", (e) => {{
    if (!inputEl.contains(e.target) && !listEl.contains(e.target)) {{
      listEl.classList.add("hidden");
    }}
  }});

  if (clearBtnEl) {{
    clearBtnEl.addEventListener("click", () => {{
      inputEl.value = "";
      updateClearBtn();
      if (snapNoteEl) snapNoteEl.classList.add("hidden");
      listEl.classList.add("hidden");
      onPick(null);
      inputEl.focus();
    }});
  }}
}}

'''

    js = js[:start_idx] + new_search_engine.rstrip() + js[end_idx:]
    assert "const fromInput" in js or "let fromInput" in js, "Safety check failed: fromInput declaration missing!" 
    APP_JS_PATH.write_text(js, encoding="utf-8")
    print("   OK: js/app.js updated.")


def patch_css_and_sw():
    print("2/3 Styling hub badge & keyboard highlight in css/styles.css...")
    css = CSS_PATH.read_text(encoding="utf-8")
    marker = "/* ==================== UNIFIED SMART SEARCH ===================="
    if marker in css:
        css = css[: css.index(marker)].rstrip()

    extra_css = """

/* ==================== UNIFIED SMART SEARCH ==================== */
.sug-tag.landmark-tag {
  background: rgba(10, 132, 255, 0.16);
  color: #0a84ff;
  font-weight: 600;
}

.sug-item.is-active {
  background: rgba(10, 132, 255, 0.12);
}

.sug-empty {
  padding: 12px 14px;
  font-size: 13px;
  color: var(--text-secondary, #8e8e93);
  list-style: none;
}
"""
    CSS_PATH.write_text(css + extra_css, encoding="utf-8")

    print("3/3 Bumping sw.js cache...")
    if SW_PATH.exists():
        sw = SW_PATH.read_text(encoding="utf-8")
        sw = re.sub(r"susnpc-v(\d+)", lambda m: f"susnpc-v{int(m.group(1)) + 1}", sw, count=1)
        SW_PATH.write_text(sw, encoding="utf-8")
    print("   OK: css/styles.css and sw.js updated.")


if __name__ == "__main__":
    landmarks = build_anchored_landmarks()
    print(f"Anchored {len(landmarks)} Imperia & Riviera landmarks to local GTFS hubs:")
    for lm in landmarks[:6]:
        print(f"   - {lm['title']} ({lm['lat']}, {lm['lng']}) | {lm['subtitle']}")
    patch_app_js(landmarks)
    patch_css_and_sw()
    print("\nALL DONE: Google-style free search with instant Imperia landmarks is live.")
