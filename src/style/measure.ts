import type { DesignMetrics, IngestedFile } from "../types.ts";
import { describeMetrics, mergeMetrics, measureDesignMetrics } from "../ingest/layoutfacts.ts";

export function measuredMetrics(files: IngestedFile[]): { metrics: DesignMetrics | null; notes: string[] } {
  const perFile = files
    .map((f) => (f.facts?.pageLayouts?.length ? measureDesignMetrics(f.facts.pageLayouts) : null))
    .filter((m): m is DesignMetrics => m !== null);
  const metrics = mergeMetrics(perFile);
  return { metrics, notes: metrics ? describeMetrics(metrics) : [] };
}
