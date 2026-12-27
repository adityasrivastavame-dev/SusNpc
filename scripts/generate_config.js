const fs = require("fs");
const path = require("path");

const fields = [
  ["apiKey", "FIREBASE_API_KEY"],
  ["authDomain", "FIREBASE_AUTH_DOMAIN"],
  ["projectId", "FIREBASE_PROJECT_ID"],
  ["storageBucket", "FIREBASE_STORAGE_BUCKET"],
  ["messagingSenderId", "FIREBASE_MESSAGING_SENDER_ID"],
  ["appId", "FIREBASE_APP_ID"]
];

const outPath = path.join(__dirname, "..", "js", "firebase-config.js");
const missing = fields.filter(([, envKey]) => !process.env[envKey]);
if (missing.length > 0) {
  if (process.env.VERCEL_ENV === "preview") {
    console.warn("Preview has no complete Firebase configuration. Live services disabled.");
    fs.writeFileSync(outPath, "export const firebaseConfig = {};\n", "utf8");
    process.exit(0);
  }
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

fs.writeFileSync(
  outPath,
  `export const firebaseConfig = ${JSON.stringify(config, null, 2)};\n`,
  "utf8"
);
console.log("Generated js/firebase-config.js from environment variables.");
