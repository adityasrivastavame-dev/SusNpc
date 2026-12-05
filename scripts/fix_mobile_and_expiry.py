import re
from pathlib import Path

# 1. Update index.html: viewport lock, iOS scroll wrapper, remove Account "Done", show 30m alert expiry
html_path = Path("index.html")
html = html_path.read_text(encoding="utf-8")

html = re.sub(
    r'<meta name="viewport" content="[^"]+" />',
    '<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, viewport-fit=cover" />',
    html,
    count=1,
)

if 'class="home-scroll-pane"' not in html:
    target_start = '<div class="map-edge-blend" aria-hidden="true"></div>\n\n        <div class="home-body">'
    replacement_start = '<div class="map-edge-blend" aria-hidden="true"></div>\n\n        <div id="home-scroll-pane" class="home-scroll-pane">\n        <div class="home-body">'
    assert target_start in html, "Could not locate home-body inside index.html"
    html = html.replace(target_start, replacement_start, 1)

    target_end = '            <div id="routes-list" class="routes-list"></div>\n          </div>\n        </div>\n      </div>\n    </section>'
    replacement_end = '            <div id="routes-list" class="routes-list"></div>\n          </div>\n        </div>\n        </div>\n      </div>\n    </section>'
    assert target_end in html, "Could not locate closing home-body inside index.html"
    html = html.replace(target_end, replacement_end, 1)

# Remove "Done" button in Account tab only
html = re.sub(r'\s*<button id="account-back-btn"[^>]*>Done</button>', '', html)

# Clarify 30-minute expiry on Found Him sheet
html = html.replace(
    "Anonymous bus alert · 15-min freeze",
    "Anonymous bus alert · expires in 30m · 15m freeze",
)

html_path.write_text(html, encoding="utf-8")

# 2. Update css/styles.css: iOS scroll fix, responsive multi-phone sizing, blurred larger logo, safe-area clearance
css_path = Path("css/styles.css")
css = css_path.read_text(encoding="utf-8")

marker = "/* ==================== MOBILE RESPONSIVE, IOS SCROLL & LOGO POLISH ===================="
if marker in css:
    css = css[: css.index(marker)].rstrip()

mobile_css = """

/* ==================== MOBILE RESPONSIVE, IOS SCROLL & LOGO POLISH ==================== */
:root {
  --safe-top: env(safe-area-inset-top, 0px);
  --safe-bottom: env(safe-area-inset-bottom, 0px);
  --topbar-offset: max(12px, var(--safe-top));
  --topbar-clearance: calc(var(--topbar-offset) + 64px);
  --home-map-h: clamp(210px, 36dvh, 330px);
  --dock-clearance: calc(96px + var(--safe-bottom));
}

html, body {
  width: 100%;
  height: 100%;
  height: 100dvh;
  overflow: hidden;
  overscroll-behavior: none;
}

/* Auto-fit any phone width cleanly; cap only on tablets/desktop */
.app-shell,
.shared-map-stage,
.layer-dimmer,
.view-home,
.view-maps-overlay,
.view-sheet {
  width: 100%;
  max-width: 100%;
}

@media (min-width: 600px) {
  .app-shell,
  .shared-map-stage,
  .layer-dimmer,
  .view-home,
  .view-maps-overlay,
  .view-sheet {
    max-width: 520px;
  }
}

.global-topbar {
  top: var(--topbar-offset);
  width: calc(100% - 24px);
  max-width: 496px;
}

/* Subtle borderless blur behind logo + slightly larger size */
.brand-logo-wrap {
  display: inline-flex;
  align-items: center;
  height: 48px;
  padding: 6px 13px;
  border-radius: 16px;
  background: rgba(245, 245, 247, 0.44);
  backdrop-filter: blur(12px) saturate(165%);
  -webkit-backdrop-filter: blur(12px) saturate(165%);
  border: none;
  box-shadow: none;
}

@media (prefers-color-scheme: dark) {
  .brand-logo-wrap {
    background: rgba(18, 18, 22, 0.46);
  }
}

.brand-logo {
  height: 35px;
  max-width: 185px;
  width: auto;
  display: block;
  object-fit: contain;
}

/* Fix iOS Safari/PWA touch scrolling on Home while keeping top map pannable */
.view-home {
  overflow: hidden;
  pointer-events: none;
}

.home-map-window {
  height: var(--home-map-h);
  min-height: 0;
  max-height: none;
  pointer-events: none;
}

.hero-expand-btn {
  bottom: 34px;
}

.home-sheet-wrap {
  position: absolute;
  left: 0;
  right: 0;
  top: calc(var(--home-map-h) - 22px);
  bottom: 0;
  margin-top: 0;
  overflow: visible;
  pointer-events: none;
}

.map-edge-blend {
  top: -58px;
  height: 98px;
  pointer-events: none;
  z-index: 1;
}

.home-scroll-pane {
  position: relative;
  z-index: 2;
  width: 100%;
  height: 100%;
  overflow-y: auto;
  overflow-x: hidden;
  -webkit-overflow-scrolling: touch;
  overscroll-behavior-y: contain;
  touch-action: pan-y;
  pointer-events: auto;
  background: linear-gradient(
    to bottom,
    rgba(var(--bg-rgb), 0) 0px,
    rgba(var(--bg-rgb), 0.9) 28px,
    rgb(var(--bg-rgb)) 52px,
    rgb(var(--bg-rgb)) 100%
  );
}

.app-shell[data-base-tab="maps"] .home-scroll-pane {
  pointer-events: none;
}

.home-body {
  min-height: auto;
  background: transparent;
  padding: 4px 14px calc(var(--dock-clearance) + 26px);
}

/* Prevent iOS auto-zoom when focusing inputs */
.input-wrap input,
.compact-input,
.email-form input,
.detail-field input,
.composer-textarea {
  font-size: 16px;
}

/* Safe-area clearance for Maps subbar, Toast, Account & Community (zero logo overlap) */
.map-subbar {
  top: var(--topbar-clearance);
}

.toast {
  top: var(--topbar-clearance);
}

.view-sheet {
  padding: 0 14px calc(var(--dock-clearance) + 20px);
  overscroll-behavior-y: contain;
  -webkit-overflow-scrolling: touch;
}

.sheet-top-spacer {
  position: sticky;
  top: 0;
  z-index: 15;
  flex-shrink: 0;
  height: var(--topbar-clearance);
  width: calc(100% + 28px);
  margin: 0 -14px;
  background: linear-gradient(
    to bottom,
    rgb(var(--bg-rgb)) 72%,
    rgba(var(--bg-rgb), 0) 100%
  );
  pointer-events: none;
}

.sheet-head {
  padding-top: 4px;
  margin-bottom: 2px;
}

.page-title {
  font-size: 20px;
  font-weight: 700;
  letter-spacing: -0.02em;
}

/* Fluid 5-slot bottom dock across narrow (320px) and large (430px+) phones */
.bottom-dock-wrap {
  bottom: max(12px, var(--safe-bottom));
  width: calc(100% - 20px);
  max-width: 496px;
}

.glass-dock {
  height: 62px;
  padding: 5px;
  gap: 2px;
}

.nav-item {
  font-size: clamp(9.5px, 2.7vw, 11px);
  gap: 2px;
}

.dock-found-btn {
  height: 44px;
  padding: 0 clamp(10px, 3vw, 16px);
  font-size: clamp(11.5px, 3.1vw, 13px);
  margin: 0 2px;
}
"""

css_path.write_text(css + mobile_css, encoding="utf-8")

# 3. Update js/firebase.js: store 30-min expiresAt timestamp & filter active alerts accurately
fb_path = Path("js/firebase.js")
fb = fb_path.read_text(encoding="utf-8")

old_watch_filter = ".filter((p) => now - p.createdAt < ttlMs);"
new_watch_filter = ".filter((p) => (p.expiresAt || (p.createdAt + ttlMs)) > now);"
if old_watch_filter in fb:
    fb = fb.replace(old_watch_filter, new_watch_filter, 1)

old_create_sig = "export async function createLivePing({ uid, busLine, busLabel, stopName, lat, lng, historyEntry }) {"
new_create_sig = "export async function createLivePing({ uid, busLine, busLabel, stopName, lat, lng, historyEntry, ttlMs = 30 * 60 * 1000 }) {"
if old_create_sig in fb:
    fb = fb.replace(old_create_sig, new_create_sig, 1)

old_create_ts = "    confirmedCount: 1,\n    createdAt: now\n  });"
new_create_ts = "    confirmedCount: 1,\n    createdAt: now,\n    expiresAt: now + ttlMs\n  });"
if old_create_ts in fb:
    fb = fb.replace(old_create_ts, new_create_ts, 1)

fb_path.write_text(fb, encoding="utf-8")

# 4. Update js/map.js: show alert expiry countdown in popup + add invalidateSize()
map_path = Path("js/map.js")
mp = map_path.read_text(encoding="utf-8")

if "invalidateSize()" not in mp:
    mp = mp.replace(
        "  setMode(newMode) {",
        "  invalidateSize() {\n    if (this.map) this.map.invalidateSize({ animate: false });\n  }\n\n  setMode(newMode) {",
        1,
    )

old_popup = """      const minsAgo = Math.max(1, Math.round((Date.now() - ping.createdAt) / 60000));
      const label = ping.confirmedCount > 1
        ? `Confirmed (${ping.confirmedCount} riders)`
        : "1 report";"""

new_popup = """      const minsAgo = Math.max(1, Math.round((Date.now() - ping.createdAt) / 60000));
      const expiresAt = ping.expiresAt || (ping.createdAt + 30 * 60 * 1000);
      const minsLeft = Math.max(1, Math.ceil((expiresAt - Date.now()) / 60000));
      const label = ping.confirmedCount > 1
        ? `Confirmed (${ping.confirmedCount} riders)`
        : "1 report";"""

if old_popup in mp:
    mp = mp.replace(old_popup, new_popup, 1)

old_bind = "`<strong>${ping.busLabel || ping.busLine}</strong><br>${ping.stopName}<br>${label} · ${minsAgo}m ago`"
new_bind = "`<strong>${ping.busLabel || ping.busLine}</strong><br>${ping.stopName}<br>${label} · ${minsAgo}m ago · expires in ${minsLeft}m`"
if old_bind in mp:
    mp = mp.replace(old_bind, new_bind, 1)

map_path.write_text(mp, encoding="utf-8")

# 5. Update js/app.js: live 15s alert expiry sweep, expiresAt check, resize handler, guard removed Done button
app_path = Path("js/app.js")
app_js = app_path.read_text(encoding="utf-8")

old_get_pings = """function getActivePings() {
  const now = Date.now();
  return state.pings.filter((p) => now - p.createdAt < PING_TTL_MS);
}"""

new_get_pings = """function getActivePings() {
  const now = Date.now();
  return state.pings.filter((p) => {
    const expiresAt = p.expiresAt || (p.createdAt + PING_TTL_MS);
    return now < expiresAt;
  });
}

function getPingMinsLeft(ping) {
  const expiresAt = ping.expiresAt || (ping.createdAt + PING_TTL_MS);
  return Math.max(1, Math.ceil((expiresAt - Date.now()) / 60000));
}"""

if old_get_pings in app_js:
    app_js = app_js.replace(old_get_pings, new_get_pings, 1)

# Guard removed account-back-btn
app_js = app_js.replace(
    'document.getElementById("account-back-btn").addEventListener("click", () => {',
    'document.getElementById("account-back-btn")?.addEventListener("click", () => {',
)

# Pass ttlMs when creating ping
old_ping_call = """        lat: state.foundStop.lat,
        lng: state.foundStop.lng,
        historyEntry: {"""
new_ping_call = """        lat: state.foundStop.lat,
        lng: state.foundStop.lng,
        ttlMs: PING_TTL_MS,
        historyEntry: {"""
if old_ping_call in app_js:
    app_js = app_js.replace(old_ping_call, new_ping_call, 1)

# Show expiry time inside danger banner on full map HUD
old_banner = """    dangerBanner.textContent = earlierStop
      ? `Alert reported near ${flaggedStop.name}. Stay alert or step off 1 stop earlier at ${earlierStop.name}.`
      : `Alert reported right at ${flaggedStop.name}. Stay alert on bus ${route.shortName}.`;"""
new_banner = """    const matchingPing = getActivePings().find(
      (p) => getDistanceMeters(p.lat, p.lng, flaggedStop.lat, flaggedStop.lng) <= 220
    );
    const expNote = matchingPing ? ` (expires in ${getPingMinsLeft(matchingPing)}m)` : "";
    dangerBanner.textContent = earlierStop
      ? `Alert near ${flaggedStop.name}${expNote}. Stay alert or step off 1 stop earlier at ${earlierStop.name}.`
      : `Alert right at ${flaggedStop.name}${expNote}. Stay alert on bus ${route.shortName}.`;"""
if old_banner in app_js:
    app_js = app_js.replace(old_banner, new_banner, 1)

# Refresh map pings + HUD every 15s so expired alerts disappear automatically + handle device resize
old_interval = """  setInterval(() => {
    updateLiveStatusPill();
    renderHomeRoutesOrDepartures();
  }, 60000);"""

new_interval = """  let lastActivePingKey = "";
  setInterval(() => {
    const active = getActivePings();
    const key = active.map((p) => p.id).join(",");
    updateLiveStatusPill();
    if (key !== lastActivePingKey) {
      lastActivePingKey = key;
      mapCtrl.renderPings(active);
      renderHomeRoutesOrDepartures();
      if (state.activeTab === "maps" && state.activeRoute) {
        renderRouteOnFullMap(state.activeRoute, false);
      }
    }
  }, 15000);

  setInterval(() => {
    renderHomeRoutesOrDepartures();
  }, 60000);

  const onViewportResize = () => mapCtrl.invalidateSize();
  window.addEventListener("resize", onViewportResize);
  window.addEventListener("orientationchange", () => setTimeout(onViewportResize, 200));"""

if old_interval in app_js:
    app_js = app_js.replace(old_interval, new_interval, 1)

app_path.write_text(app_js, encoding="utf-8")

# 6. Bump sw.js cache version so iPhones immediately load the new build
sw_path = Path("sw.js")
if sw_path.exists():
    sw = sw_path.read_text(encoding="utf-8")
    sw = re.sub(r'const CACHE_NAME = "susnpc-v\d+";', 'const CACHE_NAME = "susnpc-v2";', sw)
    sw_path.write_text(sw, encoding="utf-8")

print("OK: Mobile scroll, responsive sizing, 30-min alert expiry, logo blur, and Account/Community spacing updated.")
