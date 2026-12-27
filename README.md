<div align="center">
  <br />
  <a href="https://susnpc.vercel.app">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="assets/icons/logo-light.png" />
      <source media="(prefers-color-scheme: light)" srcset="assets/icons/logo-dark.png" />
      <img alt="SusNpc" src="assets/icons/logo-dark.png" width="176" />
    </picture>
  </a>

  <h2>Imperia transit, actually readable.</h2>
  <p>Road-accurate bus routing, local landmark search, and live rider alerts for Riviera Trasporti.</p>

  <p>
    <a href="https://susnpc.vercel.app"><strong>Open susnpc.vercel.app</strong></a>
    &nbsp;&middot;&nbsp;
    <a href="#the-product">The Product</a>
    &nbsp;&middot;&nbsp;
    <a href="#under-the-hood">Under the Hood</a>
    &nbsp;&middot;&nbsp;
    <a href="#run-it-yourself">Run It Yourself</a>
  </p>
  <br />
</div>

---

<div align="center">
  <table>
    <tr>
      <td align="center" width="25%">
        <h3>76</h3>
        <sub>Riviera Trasporti lines</sub>
      </td>
      <td align="center" width="25%">
        <h3>0 ms</h3>
        <sub>Local hub search</sub>
      </td>
      <td align="center" width="25%">
        <h3>200 m</h3>
        <sub>GPS ride verification</sub>
      </td>
      <td align="center" width="25%">
        <h3>0 KB</h3>
        <sub>Frontend frameworks</sub>
      </td>
    </tr>
  </table>
</div>

<br />

The official Riviera Trasporti feed calls Piazza Dante *Largo Nannollo Piana*, draws straight lines across the river between stops, and leaves riders guessing what is happening on the bus right now.

**SusNpc** fixes the daily commute in Imperia. Every stop-to-stop leg is pre-snapped to real streets, search understands how locals actually name places, and live alerts expire automatically so stale reports never clutter the map. Built in plain HTML, CSS, and ES modules so it opens fast on mobile data and installs cleanly as a PWA.

<!--
  SCREENSHOT SHOWCASE
  Drop 3 iPhone screenshots in assets/screenshots/ and remove the comment tags:

<div align="center">
  <br />
  <table>
    <tr>
      <td align="center" width="33%">
        <img src="assets/screenshots/home.png" alt="Search" width="235" /><br />
        <sub><strong>Search</strong> &middot; Hubs &amp; directional matches</sub>
      </td>
      <td align="center" width="33%">
        <img src="assets/screenshots/map.png" alt="Live Map" width="235" /><br />
        <sub><strong>Live Map</strong> &middot; Street curves &amp; ride mode</sub>
      </td>
      <td align="center" width="33%">
        <img src="assets/screenshots/found.png" alt="Found Him" width="235" /><br />
        <sub><strong>Found Him</strong> &middot; Two-tap anonymous alerts</sub>
      </td>
    </tr>
  </table>
  <br />
</div>
-->

---

## The Product

**Riviera pass** awards points after admin review. Open Account to see your pass, activity and progress through five ranks. [Set up the review queue and Firestore permissions](REWARDS.md) before deploying the rewards feature.

<table>
  <tr>
    <td width="50%" valign="top">
      <h4>Streets, Not Straight Lines</h4>
      Every consecutive stop pair across all 76 lines is pre-snapped to real Imperia roads via OSRM and stitched on the client. Strict directional matching keeps inland valley buses out of coastal searches like Piazza Dante to Università.
    </td>
    <td width="50%" valign="top">
      <h4>Search That Knows Imperia</h4>
      Type <code>Piazza Dante</code>, <code>uni</code>, <code>commune</code>, or a rough typo. Curated local hubs resolve instantly alongside fuzzy accent/double-letter stop matching, backed by live Photon and OpenStreetMap Nominatim results.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h4>GPS-Gated Ride Tracking</h4>
      Start Ride unlocks only when you are within 200 m of your boarding stop (or 150 m of the route). Once active, it follows your position along the road path, counts down stops left, and flags alerts 1–2 stops ahead.
    </td>
    <td width="50%" valign="top">
      <h4>Two-Tap Anonymous Alerts</h4>
      Detects your nearest stop, lists only the lines passing through it, and broadcasts live over Firestore. Every alert carries a 30-minute lifespan, community confirmations, and a 15-minute cooldown against spam.
    </td>
  </tr>
</table>

<br />

## Under the Hood

No bundler, no React runtime, no UI kit bloat. The browser loads native modules directly and caches transit geometry through a versioned Service Worker.

| Layer | Choice | Reason |
| :--- | :--- | :--- |
| **Interface** | HTML5, CSS3, native ES modules | Instant cold loads on iOS Safari PWA without a build step |
| **Mapping** | Leaflet 1.9.4 + Canvas renderer | Crisp road polylines and smooth touch panning in dark and light mode |
| **Road Geometry** | Pre-baked `imperia-shapes.json` (`v2`) | Exact stop-to-stop road curves stored locally with zero routing API delay |
| **Geocoding** | Anchored hubs + fuzzy scorer + Photon/Nominatim | Free, no billing card, ranks local Imperia hubs ahead of distant stops |
| **Realtime** | Firebase Auth + Cloud Firestore | Live alert sync, peer confirmations, community board, and stop verification |
| **Hosting** | Vercel + build-time env injection | Public repository with zero committed keys |

---

## Run It Yourself

<details>
<summary><strong>Local development &amp; Vercel environment variables</strong></summary>
<br />

`js/firebase-config.js` is gitignored and generated at deploy time by `scripts/generate_config.js`.

```bash
git clone https://github.com/adityasrivastavame-dev/SusNpc.git susnpc
cd susnpc
cp js/firebase-config.example.js js/firebase-config.js
# Add your Firebase Web App credentials to js/firebase-config.js
python3 -m http.server 5500
```

To try the planner without an account, skip the config copy and start the HTTP server. The timetable uses Europe/Rome time. Run its regression tests with `node --test tests/*.mjs`.

Vercel preview branches can also run without Firebase. With incomplete preview settings, sign-in and live reports stay disabled. Production builds still require the Firebase settings below. Measurement ID is optional.

Configure Vercel under **Project Settings → Environment Variables**.
`FIREBASE_API_KEY`, `FIREBASE_AUTH_DOMAIN`, `FIREBASE_PROJECT_ID`, `FIREBASE_STORAGE_BUCKET`, `FIREBASE_MESSAGING_SENDER_ID`, `FIREBASE_APP_ID`, and `FIREBASE_MEASUREMENT_ID`.

</details>

<details>
<summary><strong>GTFS &amp; road-segment data pipeline</strong></summary>
<br />

1. Drop the latest Riviera Trasporti GTFS feed into `scripts/rt_gtfs.zip`.
2. Run `python3 scripts/parse_gtfs.py` to compile `data/imperia-buses.json` and `data/imperia-timings.json`.
3. Run `python3 scripts/build_exact_road_segments.py` to snap new stop pairs into `data/imperia-shapes.json`.
4. Bump the cache version (`susnpc-v*`) in `sw.js` so installed PWAs pick up the update.

</details>

<details>
<summary><strong>Project layout</strong></summary>
<br />

```text
susnpc/
├── index.html                   # App shell, HUD, modals, dock
├── manifest.json                # PWA metadata
├── sw.js                        # Offline cache
├── vercel.json                  # Build-time config generation
├── css/styles.css               # Adaptive theme & iOS layout
├── js/
│   ├── app.js                   # Routing, search, ride tracking, alerts
│   ├── map.js                   # Leaflet map controller
│   ├── firebase.js              # Auth, Firestore, Analytics
│   └── firebase-config.example.js
├── data/
│   ├── imperia-buses.json       # Routes & stops
│   ├── imperia-timings.json     # Weekday / Sat / Sun schedules
│   └── imperia-shapes.json      # Pre-baked OSRM road segments (v2)
└── scripts/
    ├── generate_config.js
    ├── parse_gtfs.py
    └── build_exact_road_segments.py
```

</details>

---

<div align="center">
  <br />
  <sub>Built in Imperia by <a href="https://x.com/AdityaSri_me">Aditya Srivastava</a>.</sub>
  <br />
</div>
