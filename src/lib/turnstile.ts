import { env } from "cloudflare:workers";

/**
 * Check a Cloudflare Turnstile token with siteverify. Returns true when the
 * visitor passed. Skipped (true, with a warning) when the secret isn't set, so
 * forms still work in local dev, the same as contact.ts and feedback.ts.
 *
 * `form` only labels the log lines.
 */
export async function verifyTurnstile(token: string, form: string): Promise<boolean> {
  const secret = env.CF_TURNSTILE_SECRET_KEY?.trim();
  if (!secret) {
    console.warn(`[${form}] CF_TURNSTILE_SECRET_KEY not configured — skipping Turnstile verification`);
    return true;
  }
  if (!token) return false;

  try {
    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ secret, response: token }),
    });
    const data = (await res.json()) as { success: boolean; "error-codes"?: string[] };
    if (!data.success) {
      // "invalid-input-secret" means the secret doesn't match the site key;
      // "timeout-or-duplicate" means the token expired or was already used.
      console.error(`[${form}] Turnstile siteverify failed`, data["error-codes"] ?? []);
    }
    return data.success === true;
  } catch (error) {
    console.error(`[${form}] Turnstile siteverify unreachable`, error);
    return false;
  }
}
