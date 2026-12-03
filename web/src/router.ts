import { createRouter, createWebHistory } from "vue-router";
import { ensureSession, sessionUser } from "./auth.ts";
import { loadSetupStatus } from "./setup.ts";

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: "/", redirect: "/decks" },
    { path: "/setup", component: () => import("./views/SetupView.vue"), meta: { bare: true, public: true } },
    { path: "/login", component: () => import("./views/LoginView.vue"), meta: { bare: true, public: true } },
    { path: "/forgot-password", component: () => import("./views/ForgotPasswordView.vue"), meta: { bare: true, public: true } },
    { path: "/reset-password", component: () => import("./views/ResetPasswordView.vue"), meta: { bare: true, public: true } },
    { path: "/verify-email", component: () => import("./views/VerifyEmailView.vue"), meta: { bare: true, public: true } },
    { path: "/account", component: () => import("./views/AccountView.vue") },
    { path: "/admin", component: () => import("./views/AdminView.vue") },
    { path: "/jobs", component: () => import("./views/JobsView.vue") },
    { path: "/styles", component: () => import("./views/StylesList.vue") },
    { path: "/styles/:id", component: () => import("./views/StyleEditor.vue"), props: true, meta: { compact: true } },
    { path: "/decks", component: () => import("./views/DecksList.vue") },
    { path: "/decks/:id/outline", component: () => import("./views/OutlineEditor.vue"), props: true, meta: { compact: true } },
    { path: "/decks/:id", component: () => import("./views/DeckEditor.vue"), props: true, meta: { compact: true } },
    { path: "/print/:id", component: () => import("./views/PrintView.vue"), props: true, meta: { bare: true } },
    { path: "/settings", component: () => import("./views/SettingsView.vue") },
    { path: "/:pathMatch(.*)*", redirect: "/decks" },
  ],
});

router.beforeEach(async (to) => {
  const status = await loadSetupStatus();
  if (status?.needsSetup) return to.path === "/setup" ? true : "/setup";
  if (to.path === "/setup") return "/decks";
  await ensureSession();
  if (!sessionUser.value && !to.meta.public) return { path: "/login", query: { next: to.fullPath } };
  if (sessionUser.value && to.path === "/login") return "/decks";
  if (to.path === "/admin" && !sessionUser.value?.isAdmin) return "/decks";
  return true;
});
