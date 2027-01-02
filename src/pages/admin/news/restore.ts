import type { APIRoute } from "astro";

import { verifyAccess } from "@/lib/access";
import { isCrossSite, readId, redirectOrJson } from "@/lib/news-admin-http";
import { getCandidate, restoreCandidate } from "@/lib/news-candidates";

export const prerender = false;

// Undo a Delete: put a `rejected` candidate back in the queue as `pending`.
// Lives under /admin/ for the same reason as save.ts: the Cloudflare Access edge
// policy already covers /admin/*.
export const POST: APIRoute = async ({ request }) => {
  if (isCrossSite(request)) {
    return redirectOrJson(request, "/admin/news/?error=cross_site", 403, "cross_site");
  }

  const access = await verifyAccess(request);
  if (!access.ok) {
    return redirectOrJson(request, `/admin/news/?error=${access.reason}`, access.status, access.reason);
  }

  const id = await readId(request);
  if (id == null) return redirectOrJson(request, "/admin/news/?error=bad_id", 400, "bad_id");

  const candidate = await getCandidate(id);
  if (!candidate) return redirectOrJson(request, "/admin/news/?error=not_found", 404, "not_found");
  if (!(await restoreCandidate(id))) {
    return redirectOrJson(request, "/admin/news/?error=not_deleted", 409, "not_deleted");
  }

  const location = `/admin/news/?restored=${encodeURIComponent(candidate.slug)}#candidate-${id}`;
  return redirectOrJson(request, location, 200, "restored");
};
