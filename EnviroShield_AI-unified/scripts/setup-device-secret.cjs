// One-off setup: writes local env files with a fresh device-ingestion secret and
// prints only the SHA-256 hash that Supabase stores. The secret itself is never
// printed, logged, or committed (.env is gitignored).
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const secret = crypto.randomBytes(32).toString("hex");
const hash = crypto.createHash("sha256").update(secret, "utf8").digest("hex");

const supabaseUrl = "https://jbsshqcvyyzbiuzmxxzf.supabase.co";
const publishableKey = "sb_publishable_ja-JGQOyG2OK586-i8_dfA_kGEw5u-h";

const bridgeEnv = [
  "# Local-only secrets for the Renode serial bridge. Never commit this file.",
  `SUPABASE_URL=${supabaseUrl}`,
  `SUPABASE_PUBLISHABLE_KEY=${publishableKey}`,
  "DEVICE_ID=ENVIRO-001",
  "DEVICE_SIMULATION=true",
  `DEVICE_INGEST_SECRET=${secret}`,
  "RENODE_HOST=127.0.0.1",
  "RENODE_PORT=12345",
  "",
].join("\n");

const frontendEnv = [
  "# Public client configuration. Publishable keys are safe to ship; secrets are not.",
  `VITE_SUPABASE_URL=${supabaseUrl}`,
  `VITE_SUPABASE_PUBLISHABLE_KEY=${publishableKey}`,
  "",
].join("\n");

fs.writeFileSync(path.join(root, "renode", ".env"), bridgeEnv, { mode: 0o600 });
fs.writeFileSync(path.join(root, "frontend", ".env"), frontendEnv, { mode: 0o600 });
fs.writeFileSync(path.join(root, "renode", ".device-secret.sha256"), hash + "\n", { mode: 0o600 });

console.log("Wrote renode/.env and frontend/.env");
console.log("SHA256=" + hash);
