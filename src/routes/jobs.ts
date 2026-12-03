import { fail, json, type AuthedContext } from "../http.ts";
import { getJob, listJobs } from "../jobs/queue.ts";

export async function jobsRoute({ parts, method: m, url, identity }: AuthedContext): Promise<Response | null> {
  if (parts[1] !== "jobs") return null;
  if (m !== "GET") return fail("Method not allowed", 405);
  if (parts.length === 2) return json(await listJobs(identity.workspace.id, Number(url.searchParams.get("limit") ?? 50)));
  if (parts.length === 3) {
    const job = await getJob(identity.workspace.id, parts[2]!);
    return job ? json(job) : fail("Job not found", 404);
  }
  return fail("Not found", 404);
}
