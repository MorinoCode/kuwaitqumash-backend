import dotenv from "dotenv";

dotenv.config();

const REQUIRED = [
  "JWT_SECRET",
  "DB_NAME",
  "DB_USER",
  "DB_PASS",
];

const OPTIONAL_WITH_DEFAULTS = {
  DB_HOST: "localhost",
  DB_PORT: "5432",
  PORT: "5000",
  NODE_ENV: "development",
  MAX_PAGINATION_LIMIT: "200",
  CORS_ORIGINS: "http://localhost:5173,http://localhost:3000",
  REDIS_URL: "redis://localhost:6379",
};

const skipValidation =
  process.env.SKIP_ENV_VALIDATION === "true" ||
  process.env.SKIP_ENV_VALIDATION === "1";

if (!skipValidation) {
  const missing = REQUIRED.filter((k) => !process.env[k]?.trim());

  if (missing.length > 0) {

    console.error("[env] Missing required env vars:", missing.join(", "));

    console.error("[env] Add them to .env and restart.");
    process.exit(1);
  }
}

for (const [key, defaultValue] of Object.entries(OPTIONAL_WITH_DEFAULTS)) {
  if (!process.env[key]) {
    process.env[key] = defaultValue;
  }
}

const r2Endpoint = process.env.R2_ENDPOINT || process.env.R2_ACCOUNT_ID;
const r2Values = [
  r2Endpoint,
  process.env.R2_ACCESS_KEY_ID,
  process.env.R2_SECRET_ACCESS_KEY,
  process.env.R2_BUCKET_NAME,
  process.env.R2_PUBLIC_URL,
];
const hasAnyR2 = r2Values.some(Boolean);
const hasAllR2 = r2Values.every(Boolean);

if (hasAnyR2 && !hasAllR2) {
  console.warn(
    "[env] Warning: Cloudflare R2 storage partially configured (missing endpoint/account, key, bucket, or public URL)."
  );
}

if (!hasAnyR2) {
  console.warn("[env] Cloudflare R2 is not configured: image uploads are disabled.");
}

const explicitEmailProvider = String(process.env.EMAIL_PROVIDER || "").trim().toLowerCase();
const validEmailProviders =
  process.env.NODE_ENV === "production"
    ? ["brevo", "resend", "smtp"]
    : ["brevo", "resend", "smtp", "mock"];
const hasAnyEmailEnv = Boolean(
  explicitEmailProvider ||
    process.env.BREVO_API_KEY?.trim() ||
    process.env.RESEND_API_KEY?.trim() ||
    process.env.SMTP_HOST?.trim() ||
    process.env.EMAIL_FROM_ADDRESS?.trim()
);

if (explicitEmailProvider && !validEmailProviders.includes(explicitEmailProvider)) {
  console.warn(
    `[env] Warning: Unsupported EMAIL_PROVIDER="${explicitEmailProvider}" for NODE_ENV=${process.env.NODE_ENV}.`
  );
} else if (hasAnyEmailEnv) {
  const provider =
    explicitEmailProvider ||
    (process.env.BREVO_API_KEY?.trim()
      ? "brevo"
      : process.env.RESEND_API_KEY?.trim()
        ? "resend"
        : process.env.SMTP_HOST?.trim()
          ? "smtp"
          : "");
  const missingEmail = [];
  if (!provider) missingEmail.push("BREVO_API_KEY / RESEND_API_KEY / SMTP_HOST");
  if (provider === "brevo" && !process.env.BREVO_API_KEY?.trim()) missingEmail.push("BREVO_API_KEY");
  if (provider === "resend" && !process.env.RESEND_API_KEY?.trim()) missingEmail.push("RESEND_API_KEY");
  if (provider === "smtp") {
    if (!process.env.SMTP_HOST?.trim()) missingEmail.push("SMTP_HOST");
    if (!process.env.SMTP_USER?.trim()) missingEmail.push("SMTP_USER");
    if (!process.env.SMTP_PASS?.trim()) missingEmail.push("SMTP_PASS");
  }
  if (provider !== "mock" && provider !== "smtp" && !process.env.EMAIL_FROM_ADDRESS?.trim()) {
    missingEmail.push("EMAIL_FROM_ADDRESS");
  }
  if (provider === "smtp" && !process.env.EMAIL_FROM_ADDRESS?.trim() && !process.env.SMTP_USER?.trim()) {
    missingEmail.push("EMAIL_FROM_ADDRESS");
  }
  if (missingEmail.length > 0) {
    console.warn(
      `[env] Warning: Transactional email partially configured (missing: ${missingEmail.join(", ")}).`
    );
  }
} else {
  console.warn("[env] Transactional email is not configured: invoice & shift emails are disabled.");
}
