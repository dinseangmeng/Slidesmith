import { createRouter, createWebHistory } from "vue-router";
import { loadSetupStatus } from "./setup.ts";

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: "/", redirect: "/decks" },
    { path: "/setup", component: () => import("./views/SetupView.vue"), meta: { bare: true } },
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
  if (to.path.startsWith("/print/")) return true;
  const status = await loadSetupStatus();
  if (status?.needsSetup) return to.path === "/setup" ? true : "/setup";
  if (to.path === "/setup") return "/decks";
  return true;
});
