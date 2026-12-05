import re
from pathlib import Path

# 1. Update css/styles.css: borderless glass dock + locked iOS viewport height
css_path = Path("css/styles.css")
css = css_path.read_text(encoding="utf-8")

marker = "/* ==================== BORDERLESS DOCK & IOS VIEWPORT LOCK ===================="
if marker in css:
    css = css[: css.index(marker)].rstrip()

override_css = """

/* ==================== BORDERLESS DOCK & IOS VIEWPORT LOCK ==================== */
html, body {
  position: fixed;
  inset: 0;
  width: 100%;
  height: 100%;
  overflow: hidden;
  overscroll-behavior: none;
}

.app-shell,
.shared-map-stage,
.layer-dimmer,
.view-home,
.view-maps-overlay,
.view-sheet {
  height: 100%;
}

.bottom-dock-wrap {
  bottom: max(10px, calc(var(--safe-bottom) - 16px));
}

.glass-dock {
  border: none !important;
  background: rgba(255, 255, 255, 0.48);
  backdrop-filter: blur(28px) saturate(210%);
  -webkit-backdrop-filter: blur(28px) saturate(210%);
  box-shadow: 0 10px 30px rgba(0, 0, 0, 0.14);
}

@media (prefers-color-scheme: dark) {
  .glass-dock {
    border: none !important;
    background: rgba(34, 34, 38, 0.42);
    backdrop-filter: blur(28px) saturate(210%) brightness(1.06);
    -webkit-backdrop-filter: blur(28px) saturate(210%) brightness(1.06);
    box-shadow: 0 12px 34px rgba(0, 0, 0, 0.48);
  }
}

.nav-item.active {
  box-shadow: none;
  background: rgba(255, 255, 255, 0.36);
}

@media (prefers-color-scheme: dark) {
  .nav-item.active {
    box-shadow: none;
    background: rgba(255, 255, 255, 0.11);
  }
}

.dock-found-btn {
  border: none;
  box-shadow: 0 4px 14px rgba(198, 40, 40, 0.34);
}
"""

css_path.write_text(css + override_css, encoding="utf-8")

# 2. Update js/app.js: Buses Close -> Home redirect + iOS keyboard scroll reset
js_path = Path("js/app.js")
js = js_path.read_text(encoding="utf-8")

# Redirect to Home when clicking Close on All Buses modal
old_close_re = r'document\.getElementById\("close-all-buses-btn"\)\.addEventListener\("click",\s*\(\)\s*=>\s*\{\s*allBusesModal\.classList\.add\("hidden"\);\s*\}\);'
new_close = """document.getElementById("close-all-buses-btn").addEventListener("click", () => {
  allBusesModal.classList.add("hidden");
  switchTab("home");
});"""
js, close_hits = re.subn(old_close_re, new_close, js, count=1)
assert close_hits == 1 or 'switchTab("home");\n});' in js, "Could not patch close-all-buses-btn"

# Also switch to Home when selecting a bus from the All Buses sheet so its map preview is visible
old_pick = """      allBusesModal.classList.add("hidden");
      if (routeObj) inspectBusLineOnHome(routeObj);"""
new_pick = """      allBusesModal.classList.add("hidden");
      if (state.activeTab !== "home") switchTab("home");
      if (routeObj) inspectBusLineOnHome(routeObj);"""
if old_pick in js:
    js = js.replace(old_pick, new_pick, 1)

# Reset iOS Safari/PWA keyboard scroll shift automatically
if "resetIOSViewportShift" not in js:
    ios_guard = """
// ==================== IOS KEYBOARD VIEWPORT SHIFT GUARD ====================
function resetIOSViewportShift() {
  if (window.scrollY !== 0 || window.scrollX !== 0) {
    window.scrollTo(0, 0);
  }
  document.documentElement.scrollTop = 0;
  document.body.scrollTop = 0;
  mapCtrl.invalidateSize();
}

document.addEventListener("focusout", () => {
  setTimeout(resetIOSViewportShift, 60);
  setTimeout(resetIOSViewportShift, 260);
});

if (window.visualViewport) {
  window.visualViewport.addEventListener("resize", () => {
    if (window.visualViewport.height >= window.innerHeight - 40) {
      resetIOSViewportShift();
    }
  });
}
"""
    js = js + ios_guard

js_path.write_text(js, encoding="utf-8")

# 3. Bump Service Worker cache so iPhone pulls the new CSS/JS immediately
sw_path = Path("sw.js")
if sw_path.exists():
    sw = sw_path.read_text(encoding="utf-8")
    sw = re.sub(r'susnpc-v(\d+)', lambda m: f"susnpc-v{int(m.group(1)) + 1}", sw, count=1)
    sw_path.write_text(sw, encoding="utf-8")

print("OK: Borderless glass dock, iOS viewport lock, and Buses -> Home redirect applied.")
