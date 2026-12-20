/**
 * Build-time environment validation for production Android builds.
 *
 * Fails the build if VITE_BACKEND_URL is missing, points to localhost /
 * 127.0.0.1, or uses cleartext HTTP. A real phone cannot reach the
 * development machine's loopback address, so shipping a localhost-configured
 * APK would produce blank or zero environmental values.
 *
 * Usage: node scripts/validate-env.mjs [production|development]
 */
import { readFileSync } from "fs";

const mode = process.argv[2] || "development";
const isProduction = mode === "production";

function readEnvFile(path) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

const envContent = [
  readEnvFile(".env"),
  readEnvFile(".env.production"),
  readEnvFile(".env.local"),
].join("\n");

const envVars = {};
for (const line of envContent.split("\n")) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith("#")) continue;
  const idx = trimmed.indexOf("=");
  if (idx > 0) {
    envVars[trimmed.slice(0, idx).trim()] = trimmed.slice(idx + 1).trim().replace(/^"|"$|^'|'$/g, "");
  }
}

const backendUrl = envVars["VITE_BACKEND_URL"];
const errors = [];

if (!backendUrl || backendUrl.trim().length === 0) {
  if (isProduction) {
    errors.push(
      "VITE_BACKEND_URL is not set. Configure a public HTTPS backend URL for production builds.",
    );
  } else {
    console.warn(
      "[validate-env] VITE_BACKEND_URL is not set; falling back to localhost for development only.",
    );
  }
} else {
  const trimmed = backendUrl.trim().replace(/\/+$/, "");
  const lower = trimmed.toLowerCase();
  if (lower.includes("localhost") || lower.includes("127.0.0.1")) {
    if (isProduction) {
      errors.push(
        `VITE_BACKEND_URL points to localhost/127.0.0.1 (${trimmed}). A real device cannot reach this address in production.`,
      );
    } else {
      console.warn(
        `[validate-env] VITE_BACKEND_URL points to localhost/127.0.0.1 (${trimmed}); development only.`,
      );
    }
  }
  if (!lower.startsWith("https://") && isProduction) {
    errors.push(
      `VITE_BACKEND_URL must use HTTPS in production (got: ${trimmed}).`,
    );
  }
}

const riskUrl = envVars["VITE_RISK_API_URL"];
if (!riskUrl || riskUrl.trim().length === 0) {
  if (isProduction) {
    errors.push(
      "VITE_RISK_API_URL is not set. Configure a public Risk Engine URL for production builds.",
    );
  } else {
    console.warn(
      "[validate-env] VITE_RISK_API_URL is not set; falling back to localhost for development only.",
    );
  }
} else {
  const trimmed = riskUrl.trim().replace(/\/+$/, "");
  const lower = trimmed.toLowerCase();
  if (lower.includes("localhost") || lower.includes("127.0.0.1")) {
    if (isProduction) {
      errors.push(
        `VITE_RISK_API_URL points to localhost/127.0.0.1 (${trimmed}). A real device cannot reach this address in production.`,
      );
    } else {
      console.warn(
        `[validate-env] VITE_RISK_API_URL points to localhost/127.0.0.1 (${trimmed}); development only.`,
      );
    }
  }
  if (!lower.startsWith("https://") && isProduction) {
    errors.push(
      `VITE_RISK_API_URL must use HTTPS in production (got: ${trimmed}).`,
    );
  }
}

if (errors.length > 0) {
  console.error("[validate-env] Build validation failed:");
  for (const err of errors) {
    console.error(`  - ${err}`);
  }
  process.exit(1);
}

console.log("[validate-env] Environment validation passed.");
