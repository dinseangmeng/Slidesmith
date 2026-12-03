<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { unauthorizedListeners } from "@/api.ts";
import { api } from "@/api.ts";
import { clearSession, emailConfirmationRequired, logOut, sessionUser } from "@/auth.ts";
import Icon from "@/components/Icon.vue";

const route = useRoute();
const router = useRouter();
const bare = computed(() => Boolean(route.meta.bare));
const compact = computed(() => Boolean(route.meta.compact));
const menuOpen = ref(false);
const routerReady = ref(false);
router.isReady().then(() => (routerReady.value = true));

unauthorizedListeners.add(clearSession);

watch(sessionUser, (user) => {
  if (!user && !route.meta.public) router.push({ path: "/login", query: { next: route.fullPath } });
});

watch(
  () => route.fullPath,
  () => {
    menuOpen.value = false;
  },
);

const links = computed(() => [
  { to: "/decks", label: "Decks", icon: "decks" },
  { to: "/styles", label: "Styles", icon: "styles" },
  { to: "/jobs", label: "Jobs", icon: "jobs" },
  ...(sessionUser.value?.isAdmin ? [{ to: "/admin", label: "Admin", icon: "usage" }, { to: "/settings", label: "Settings", icon: "settings" }] : []),
]);

const initials = computed(() => {
  const name = sessionUser.value?.displayName || sessionUser.value?.email || "?";
  return name
    .split(/[\s@._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]!.toUpperCase())
    .join("");
});

const verifyNote = ref("");

async function resendVerification() {
  try {
    const result = await api.post<{ sent: boolean }>("/auth/resend-verification");
    verifyNote.value = result.sent ? "Link sent. Check your inbox." : "Email sending is not set up yet.";
  } catch (e) {
    verifyNote.value = (e as Error).message;
  }
}

async function signOut() {
  await logOut();
}
</script>

<template>
  <template v-if="!routerReady" />
  <RouterView v-else-if="bare" />
  <div v-else-if="sessionUser" class="shell" :class="{ compact }">
    <header class="mobilebar">
      <button class="ghost icon" aria-label="Open menu" @click="menuOpen = true"><Icon name="menu" :size="20" /></button>
      <RouterLink to="/decks" class="brand"><img class="brand-mark" src="/brand/icon.svg" alt="" /><span class="brand-name">Slidesmith</span></RouterLink>
    </header>
    <div v-if="menuOpen" class="scrim" @click="menuOpen = false" />
    <aside class="sidebar" :class="{ open: menuOpen }">
      <RouterLink to="/decks" class="brand" title="Slidesmith">
        <img class="brand-mark" src="/brand/icon.svg" alt="" />
        <span class="brand-name">Slidesmith</span>
      </RouterLink>
      <nav class="nav">
        <RouterLink v-for="link in links" :key="link.to" :to="link.to" class="nav-link" :title="link.label">
          <Icon :name="link.icon" :size="19" />
          <span class="nav-label">{{ link.label }}</span>
        </RouterLink>
      </nav>
      <div class="grow" />
      <div v-if="sessionUser" class="account">
        <RouterLink to="/account" class="account-link" title="Account settings">
        <span class="avatar" :title="sessionUser.email">{{ initials }}</span>
        <span class="account-text">
          <span class="account-name">{{ sessionUser.displayName || sessionUser.email }}</span>
          <span class="account-email">{{ sessionUser.email }}</span>
        </span>
        </RouterLink>
        <button class="ghost icon small signout" title="Sign out" aria-label="Sign out" @click="signOut"><Icon name="logout" :size="17" /></button>
      </div>
    </aside>
    <main class="main">
      <div v-if="sessionUser && emailConfirmationRequired && !sessionUser.emailVerified" class="verify-banner">
        Confirm your email address to keep creating decks. We sent a link to {{ sessionUser.email }}.
        <button class="small" @click="resendVerification">Send again</button>
        <span v-if="verifyNote">{{ verifyNote }}</span>
      </div>
      <RouterView />
    </main>
  </div>
</template>

<style scoped>
.verify-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  padding: 10px 24px;
  background: var(--warn-soft);
  color: var(--warn);
  border-bottom: 1px solid #f1dcaa;
  font-size: 13px;
}
.account-link {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  flex: 1;
  color: inherit;
}
.sidebar {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 18px 14px 14px;
  background: var(--surface);
  border-right: 1px solid var(--border);
  min-height: 0;
  overflow: hidden;
}
.brand {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 4px 8px 14px;
  color: var(--text);
  font-weight: 700;
  font-size: 15px;
  letter-spacing: -0.01em;
}
.brand:hover {
  color: var(--text);
}
.brand-mark {
  width: 32px;
  height: 32px;
  flex: none;
  display: grid;
  place-items: center;
  border-radius: 4px;
  background: linear-gradient(140deg, #5a74f2, #3040c9);
  color: #fff;
  font-weight: 800;
  box-shadow: 0 2px 6px rgba(63, 90, 224, 0.4);
}
.nav {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.nav-link {
  display: flex;
  align-items: center;
  gap: 12px;
  height: 40px;
  padding: 0 12px;
  border-radius: 4px;
  color: var(--text-2);
  font-weight: 550;
}
.nav-link:hover {
  background: #f1f3f8;
  color: var(--text);
}
.nav-link.router-link-active {
  background: var(--brand-soft);
  color: var(--brand-ink);
}
.grow {
  flex: 1;
}
.account {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 6px 0;
  border-top: 1px solid var(--border);
}
.avatar {
  width: 34px;
  height: 34px;
  flex: none;
  display: grid;
  place-items: center;
  border-radius: 50%;
  background: #e3e8fb;
  color: var(--brand-ink);
  font-size: 12px;
  font-weight: 700;
}
.account-text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  line-height: 1.3;
}
.account-name,
.account-email {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.account-name {
  font-weight: 600;
  font-size: 13px;
}
.account-email {
  font-size: 11.5px;
  color: var(--muted);
}
.mobilebar {
  display: none;
}
.scrim {
  display: none;
}

.compact .sidebar {
  padding: 18px 10px 14px;
  align-items: center;
}
.compact .brand {
  padding: 4px 0 14px;
}
.compact .brand-name,
.compact .nav-label,
.compact .account-text,
.compact .signout {
  display: none;
}
.compact .nav {
  width: 100%;
}
.compact .nav-link {
  justify-content: center;
  padding: 0;
}
.compact .account {
  border-top: none;
  padding: 0;
}

@media (max-width: 760px) {
  .mobilebar {
    display: flex;
    align-items: center;
    gap: 8px;
    height: var(--topbar-h);
    padding: 0 12px;
    background: var(--surface);
    border-bottom: 1px solid var(--border);
  }
  .mobilebar .brand {
    padding: 0;
  }
  .sidebar,
  .compact .sidebar {
    position: fixed;
    inset: 0 auto 0 0;
    width: 272px;
    max-width: 85vw;
    z-index: 90;
    transform: translateX(-100%);
    transition: transform 0.18s ease;
    box-shadow: var(--shadow-lg);
    align-items: stretch;
    padding: 18px 14px 14px;
  }
  .sidebar.open {
    transform: none;
  }
  .compact .brand-name,
  .compact .nav-label,
  .compact .account-text,
  .compact .signout {
    display: revert;
  }
  .compact .nav-link {
    justify-content: flex-start;
    padding: 0 12px;
  }
  .scrim {
    display: block;
    position: fixed;
    inset: 0;
    z-index: 80;
    background: rgba(21, 26, 40, 0.42);
  }
}
img.brand-mark {
  background: none;
  border-radius: 0;
  box-shadow: none;
  object-fit: contain;
  padding: 0;
}
</style>
