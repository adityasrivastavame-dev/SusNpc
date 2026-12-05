import re
from pathlib import Path

# 1. Move firebaseConfig out of js/firebase.js into untracked js/firebase-config.js
fb_path = Path("js/firebase.js")
fb_src = fb_path.read_text(encoding="utf-8")

if './firebase-config.js' not in fb_src:
    m = re.search(
        r'(?://[^\n]*PASTE YOUR FIREBASE CONFIG[^\n]*\n)?const\s+firebaseConfig\s*=\s*(\{[\s\S]*?\})\s*;?(?:\n//\s*=+\s*\n)?',
        fb_src,
    )
    assert m, "Could not locate const firebaseConfig = { ... } in js/firebase.js"
    Path("js/firebase-config.js").write_text(
        f"export const firebaseConfig = {m.group(1)};\n", encoding="utf-8"
    )
    fb_src = (
        'import { firebaseConfig } from "./firebase-config.js";\n'
        + fb_src[: m.start()]
        + fb_src[m.end() :]
    )
    fb_path.write_text(fb_src, encoding="utf-8")

# 2. Create safe public template for anyone cloning the repo
Path("js/firebase-config.example.js").write_text("""export const firebaseConfig = {
  apiKey: "YOUR_FIREBASE_API_KEY",
  authDomain: "YOUR_PROJECT.firebaseapp.com",
  projectId: "YOUR_PROJECT_ID",
  storageBucket: "YOUR_PROJECT.firebasestorage.app",
  messagingSenderId: "YOUR_SENDER_ID",
  appId: "YOUR_APP_ID"
};
""", encoding="utf-8")

# 3. Create Vercel build-time generator (reads Vercel Environment Variables)
Path("scripts/generate_config.js").write_text("""const fs = require("fs");
const path = require("path");

const fields = [
  ["apiKey", "FIREBASE_API_KEY"],
  ["authDomain", "FIREBASE_AUTH_DOMAIN"],
  ["projectId", "FIREBASE_PROJECT_ID"],
  ["storageBucket", "FIREBASE_STORAGE_BUCKET"],
  ["messagingSenderId", "FIREBASE_MESSAGING_SENDER_ID"],
  ["appId", "FIREBASE_APP_ID"]
];

const missing = fields.filter(([, envKey]) => !process.env[envKey]);
if (missing.length > 0) {
  console.error(
    "Missing Vercel Environment Variables:",
    missing.map(([, envKey]) => envKey).join(", ")
  );
  process.exit(1);
}

const config = Object.fromEntries(
  fields.map(([prop, envKey]) => [prop, process.env[envKey]])
);
if (process.env.FIREBASE_MEASUREMENT_ID) {
  config.measurementId = process.env.FIREBASE_MEASUREMENT_ID;
}

const outPath = path.join(__dirname, "..", "js", "firebase-config.js");
fs.writeFileSync(
  outPath,
  `export const firebaseConfig = ${JSON.stringify(config, null, 2)};\\n`,
  "utf8"
);
console.log("Generated js/firebase-config.js from environment variables.");
""", encoding="utf-8")

# 4. Update vercel.json to run the generator and serve from project root
Path("vercel.json").write_text("""{
  "buildCommand": "node scripts/generate_config.js",
  "outputDirectory": ".",
  "headers": [
    {
      "source": "/sw.js",
      "headers": [
        { "key": "Cache-Control", "value": "no-cache, no-store, must-revalidate" }
      ]
    }
  ]
}
""", encoding="utf-8")

# 5. Add secret & local config files to .gitignore
gi_path = Path(".gitignore")
existing = gi_path.read_text(encoding="utf-8").splitlines() if gi_path.exists() else []
required_ignores = [
    ".DS_Store",
    "js/firebase-config.js",
    ".env",
    ".env.*",
    ".firebaserc",
    ".vercel",
    "scripts/rt_gtfs.zip",
    "scripts/linea12_winter.pdf",
    "node_modules/",
]
for line in required_ignores:
    if line not in existing:
        existing.append(line)
gi_path.write_text("\n".join(existing) + "\n", encoding="utf-8")

# 6. Bump sw.js cache version
sw_path = Path("sw.js")
if sw_path.exists():
    sw = sw_path.read_text(encoding="utf-8")
    sw = re.sub(r'susnpc-v(\d+)', lambda m: f"susnpc-v{int(m.group(1)) + 1}", sw, count=1)
    sw_path.write_text(sw, encoding="utf-8")

# 7. Quick secret scan across all tracked project files
leaks = []
for p in Path(".").rglob("*"):
    if not p.is_file() or any(part in {".git", "node_modules", "data"} for part in p.parts):
        continue
    if p.as_posix() in {"js/firebase-config.js", "scripts/hide_secrets.py"}:
        continue
    try:
        txt = p.read_text(encoding="utf-8")
        if "AIzaSy" in txt or ".firebasestorage.app" in txt:
            if p.as_posix() != "js/firebase-config.example.js":
                leaks.append(p.as_posix())
    except Exception:
        pass

print("OK: Secrets moved to untracked js/firebase-config.js.")
print("Remaining key matches in tracked files:", leaks if leaks else "None")
