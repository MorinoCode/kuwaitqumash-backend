import "../src/config/env.js";
import {
  isValidEmail,
  normalizeEmail,
  sendEmail,
  verifyEmailTransport,
} from "../src/utils/email.service.js";

const run = async () => {
  const verification = await verifyEmailTransport();
  console.log("[email:verify] Status:", {
    ok: verification.ok,
    configured: verification.configured,
    provider: verification.provider,
    from_address: verification.from_address,
    issues: verification.issues,
  });

  if (!verification.configured) {
    console.error("[email:verify] Email is NOT fully configured.");
    process.exitCode = 1;
    return;
  }

  const targetArg = normalizeEmail(process.argv[2]);
  if (!targetArg) {
    console.log(
      "[email:verify] Pass a recipient email to send a live test message: npm run email:verify -- you@domain.com",
    );
    return;
  }

  if (!isValidEmail(targetArg)) {
    console.error(`[email:verify] Invalid recipient email: ${targetArg}`);
    process.exitCode = 1;
    return;
  }

  const result = await sendEmail({
    to: targetArg,
    subject: "[Qummash POS] Production Email Test",
    html: `<div style="font-family:sans-serif;padding:16px"><h2>Qummash POS Email Verified</h2><p>Provider: <strong>${verification.provider}</strong></p><p>From: <code>${verification.from_address}</code></p><p>Timestamp: ${new Date().toISOString()}</p></div>`,
    text: `Qummash POS Email Verified\nProvider: ${verification.provider}\nFrom: ${verification.from_address}\nTimestamp: ${new Date().toISOString()}`,
  });

  console.log("[email:verify] Test email sent:", result);
};

run().catch((err) => {
  console.error("[email:verify] Failed:", {
    message: err?.message,
    code: err?.code,
    provider: err?.provider,
    providerStatus: err?.providerStatus,
  });
  process.exitCode = 1;
});
