import { api } from "@/api.ts";

export type JobStatus = "queued" | "running" | "succeeded" | "failed";

export type JobInfo = {
  id: string;
  deckId: string | null;
  type: string;
  status: JobStatus;
  progress: { stage: string; done: number; total: number } | null;
  result: Record<string, unknown> | null;
  error: string | null;
  aiCost: number;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
};

export async function waitForJob(jobId: string, timeoutMs = 10 * 60_000): Promise<JobInfo> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const job = await api.get<JobInfo>(`/jobs/${encodeURIComponent(jobId)}`);
    if (job.status === "succeeded" || job.status === "failed") return job;
    if (Date.now() > deadline) throw new Error("Timed out waiting for the job");
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}
