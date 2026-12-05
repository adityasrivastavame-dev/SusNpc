import re
from pathlib import Path

# 1. Update css/styles.css: dead-center 5-slot symmetry, lower position, deeper liquid glass
css_path = Path("css/styles.css")
css = css_path.read_text(encoding="utf-8")

marker = "/* ==================== SYMMETRIC LIQUID GLASS DOCK ===================="
if marker in css:
    css = css[: css.index(marker)].rstrip()

dock_css = """

/* ==================== SYMMETRIC LIQUID GLASS DOCK ==================== */
.bottom-dock-wrap {
  bottom: max(10px, calc(var(--safe-bottom) - 18px));
  width: calc(100% - 20px);
  max-width: 496px;
}

.glass-dock {
  height: 62px;
  padding: 5px 6px;
  border-radius: 30px;
  /* Strict equal-width outer columns so "Found him" stays dead-center */
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) auto minmax(0, 1fr) minmax(0, 1fr);
  gap: 2px;

  /* True liquid glass (Light Mode) */
  background: linear-gradient(
    180deg,
    rgba(255, 255, 255, 0.56) 0%,
    rgba(255, 255, 255, 0.34) 100%
  );
  backdrop-filter: blur(28px) saturate(210%);
  -webkit-backdrop-filter: blur(28px) saturate(210%);
  border: 1px solid rgba(255, 255, 255, 0.52);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.7),
    inset 0 -1px 0 rgba(29, 29, 31, 0.06),
    0 10px 30px rgba(0, 0, 0, 0.14);
}

@media (prefers-color-scheme: dark) {
  .glass-dock {
    /* True liquid glass (Dark Mode) */
    background: linear-gradient(
      180deg,
      rgba(48, 48, 54, 0.42) 0%,
      rgba(22, 22, 26, 0.32) 100%
    );
    backdrop-filter: blur(28px) saturate(210%) brightness(1.06);
    -webkit-backdrop-filter: blur(28px) saturate(210%) brightness(1.06);
    border: 1px solid rgba(255, 255, 255, 0.18);
    box-shadow:
      inset 0 1px 0 rgba(255, 255, 255, 0.24),
      inset 0 -1px 0 rgba(255, 255, 255, 0.05),
      0 12px 34px rgba(0, 0, 0, 0.46);
  }
}

.nav-item {
  width: 100%;
  min-width: 0;
  padding: 0 2px;
  border-radius: 22px;
  font-size: clamp(9.5px, 2.55vw, 10.5px);
  letter-spacing: -0.01em;
  white-space: nowrap;
}

.nav-item.active {
  background: rgba(255, 255, 255, 0.46);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.65);
}

@media (prefers-color-scheme: dark) {
  .nav-item.active {
    background: rgba(255, 255, 255, 0.13);
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.18);
  }
}

.dock-found-btn {
  height: 46px;
  padding: 0 14px;
  margin: 0 4px;
  border-radius: 999px;
  font-size: 12.5px;
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.28),
    0 4px 14px rgba(198, 40, 40, 0.34);
}
"""

css_path.write_text(css + dock_css, encoding="utf-8")

# 2. Cache-bust favicon.png in index.html & manifest.json so tabs update immediately
for fname in ("index.html", "manifest.json"):
    fp = Path(fname)
    if fp.exists():
        txt = fp.read_text(encoding="utf-8")
        txt = re.sub(r'assets/icons/favicon\.png(\?v=\d+)?', 'assets/icons/favicon.png?v=2', txt)
        fp.write_text(txt, encoding="utf-8")

# 3. Bump Service Worker cache version
sw_path = Path("sw.js")
if sw_path.exists():
    sw = sw_path.read_text(encoding="utf-8")
    sw = re.sub(r'susnpc-v(\d+)', lambda m: f"susnpc-v{int(m.group(1)) + 1}", sw, count=1)
    sw_path.write_text(sw, encoding="utf-8")

print("OK: Symmetric liquid glass dock applied and favicon cache-busted.")
