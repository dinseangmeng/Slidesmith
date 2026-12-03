import { ref } from "vue";
import { api } from "@/api.ts";

export type SessionUser = { id: string; email: string; displayName: string; isAdmin: boolean; emailVerified: boolean };
export type SessionInfo = { user: SessionUser; workspace: { id: string; name: string }; emailRequired: boolean };

export const sessionUser = ref<SessionUser | null>(null);
export const sessionWorkspace = ref<{ id: string; name: string } | null>(null);
export const emailConfirmationRequired = ref(false);

let loaded: Promise<void> | null = null;

function apply(info: SessionInfo | null) {
  sessionUser.value = info?.user ?? null;
  sessionWorkspace.value = info?.workspace ?? null;
  emailConfirmationRequired.value = Boolean(info?.emailRequired);
}

export async function refreshSession() {
  try {
    apply(await api.get<SessionInfo>("/auth/me"));
  } catch {
    apply(null);
  }
}

export function ensureSession(): Promise<void> {
  if (!loaded) {
    loaded = api
      .get<SessionInfo>("/auth/me")
      .then(apply)
      .catch(() => apply(null));
  }
  return loaded;
}

export async function logIn(email: string, password: string) {
  apply(await api.post<SessionInfo>("/auth/login", { email, password }));
  loaded = Promise.resolve();
}

export async function signUp(email: string, password: string, displayName: string) {
  apply(await api.post<SessionInfo>("/auth/signup", { email, password, displayName }));
  loaded = Promise.resolve();
}

export async function logOut() {
  await api.post("/auth/logout").catch(() => {});
  apply(null);
}

export function clearSession() {
  apply(null);
}

export async function finishSetup(body: Record<string, unknown>): Promise<void> {
  apply(await api.post<SessionInfo>("/setup", body));
  loaded = Promise.resolve();
}
