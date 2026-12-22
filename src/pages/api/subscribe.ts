import type { APIRoute } from "astro";
import { addSubscriber } from "@/lib/subscribe";
import { verifyTurnstile } from "@/lib/turnstile";

export const prerender = false;

// Same limits as the contact form.
const MAX_SHORT_FIELD = 200;
const MAX_EMAIL = 254;
const EMAIL_PATTERN = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;

export const POST: APIRoute = async ({ request }) => {
  let body: Record<string, unknown> | null;
  try {
    body = await request.json();
  } catch {
    body = null;
  }
  if (!body || typeof body !== "object") {
    return json({ message: "Invalid request body." }, 400);
  }

  const email = text(body.email);
  const name = text(body.name);
  const company = text(body.company);

  if (!email || !name) {
    return json({ message: "Email and name are required." }, 400);
  }
  if (email.length > MAX_EMAIL || name.length > MAX_SHORT_FIELD || company.length > MAX_SHORT_FIELD) {
    return json({ message: "One of the fields is too long. Please shorten it and try again." }, 400);
  }
  if (!EMAIL_PATTERN.test(email)) {
    return json({ message: "That email address doesn't look right. Please check it and try again." }, 400);
  }

  if (!(await verifyTurnstile(text(body.turnstileToken), "subscribe"))) {
    return json({ error: "captcha_failed", message: "Security check failed. Please try again." }, 403);
  }

  const result = await addSubscriber({ email, name, company: company || undefined });

  if (result.status === "skipped") {
    return json({ message: "Subscribe is not configured." }, 503);
  }
  if (result.status === "error") {
    return json({ message: result.message }, 502);
  }
  if (result.status === "already_subscribed") {
    return json({ message: "This email is already subscribed." }, 409);
  }

  return json({ ok: true }, 200);
};

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}
