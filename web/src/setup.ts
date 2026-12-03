import { ref } from "vue";
import type { ProviderInfo } from "@/api.ts";

export type SetupStatus = { needsSetup: boolean; tokenRequired: boolean; providers: ProviderInfo[] };

export const setupStatus = ref<SetupStatus | null>(null);

let pending: Promise<SetupStatus | null> | null = null;

export function loadSetupStatus(force = false): Promise<SetupStatus | null> {
  if (pending && !force) return pending;
  pending = fetch("/api/setup/status")
    .then((res) => (res.ok ? (res.json() as Promise<SetupStatus>) : null))
    .catch(() => null)
    .then((status) => (setupStatus.value = status));
  return pending;
}
