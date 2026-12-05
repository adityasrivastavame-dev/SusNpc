import re
from pathlib import Path

css_path = Path("css/styles.css")
css = css_path.read_text(encoding="utf-8")

marker = "/* ==================== FEATHERED RADIAL LOGO BLUR ===================="
if marker in css:
    css = css[: css.index(marker)].rstrip()

feathered_css = """

/* ==================== FEATHERED RADIAL LOGO BLUR ==================== */
.brand-logo-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  height: 44px;
  padding: 0 4px;
  border-radius: 0;
  background: transparent !important;
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
  border: none !important;
  box-shadow: none !important;
  overflow: visible;
}

.brand-logo-wrap::before {
  content: "";
  position: absolute;
  inset: -14px -26px;
  z-index: 0;
  pointer-events: none;
  background: radial-gradient(
    ellipse at center,
    rgba(var(--bg-rgb), 0.44) 0%,
    rgba(var(--bg-rgb), 0.16) 44%,
    rgba(var(--bg-rgb), 0) 72%
  );
  backdrop-filter: blur(8px) saturate(140%);
  -webkit-backdrop-filter: blur(8px) saturate(140%);
  mask-image: radial-gradient(
    ellipse at center,
    rgba(0, 0, 0, 1) 18%,
    rgba(0, 0, 0, 0.45) 48%,
    rgba(0, 0, 0, 0) 72%
  );
  -webkit-mask-image: radial-gradient(
    ellipse at center,
    rgba(0, 0, 0, 1) 18%,
    rgba(0, 0, 0, 0.45) 48%,
    rgba(0, 0, 0, 0) 72%
  );
}

.brand-logo,
.brand-logo-wrap .logo-placeholder {
  position: relative;
  z-index: 1;
}

.brand-logo {
  height: 36px;
  max-width: 190px;
  width: auto;
  display: block;
  object-fit: contain;
  filter: drop-shadow(0 1px 6px rgba(var(--bg-rgb), 0.55));
}
"""

css_path.write_text(css + feathered_css, encoding="utf-8")

# Bump Service Worker cache so iPhone pulls the updated CSS immediately
sw_path = Path("sw.js")
if sw_path.exists():
    sw = sw_path.read_text(encoding="utf-8")
    sw = re.sub(
        r'susnpc-v(\d+)',
        lambda m: f"susnpc-v{int(m.group(1)) + 1}",
        sw,
        count=1,
    )
    sw_path.write_text(sw, encoding="utf-8")

print("OK: Feathered radial logo blur applied and sw.js cache bumped.")
