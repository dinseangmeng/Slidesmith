<script setup lang="ts">
import { onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { logIn, signUp } from "@/auth.ts";

const route = useRoute();
const router = useRouter();

const mode = ref<"login" | "signup">("login");
const email = ref("");
const password = ref("");
const displayName = ref("");
const error = ref("");
const submitting = ref(false);

function safeNext(): string {
  const next = route.query.next;
  return typeof next === "string" && next.startsWith("/") && !next.startsWith("//") ? next : "/decks";
}

async function submit() {
  error.value = "";
  submitting.value = true;
  try {
    if (mode.value === "login") await logIn(email.value, password.value);
    else await signUp(email.value, password.value, displayName.value);
    await router.replace(safeNext());
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    submitting.value = false;
  }
}

onMounted(() => {
  if (route.query.mode === "signup") mode.value = "signup";
});
</script>

<template>
  <div class="auth-screen">
    <aside class="auth-brand">
      <div class="brand-row"><img class="brand-mark" src="/brand/icon.svg" alt="" /><span class="brand-text">Slidesmith</span></div>
      <h2 class="brand-headline">Slides in your brand, written for you.</h2>
      <ul class="brand-points">
        <li>Learn your style from any reference deck or PDF</li>
        <li>Write whole decks from your own documents</li>
        <li>Export editable PowerPoint and PDF</li>
      </ul>
    </aside>
    <main class="auth-side">
      <form class="auth-panel" @submit.prevent="submit">
        <h1 class="auth-title">{{ mode === "login" ? "Welcome back" : "Create your account" }}</h1>
        <p class="auth-sub">{{ mode === "login" ? "Sign in to your workspace." : "Create an account on this Slidesmith server." }}</p>
        <label v-if="mode === 'signup'" class="field">
          <span>Name</span>
          <input v-model="displayName" autocomplete="name" />
        </label>
        <label class="field">
          <span>Email</span>
          <input v-model="email" type="email" autocomplete="email" required />
        </label>
        <label class="field">
          <span>Password</span>
          <input v-model="password" type="password" :autocomplete="mode === 'login' ? 'current-password' : 'new-password'" minlength="8" required />
        </label>
        <p v-if="error" class="notice error">{{ error }}</p>
        <button class="primary wide" type="submit" :disabled="submitting">{{ mode === "login" ? "Sign in" : "Create account" }}</button>
        <p v-if="mode === 'login'" class="forgot"><RouterLink to="/forgot-password">Forgot your password?</RouterLink></p>
        <p class="switch">
          {{ mode === "login" ? "New here?" : "Already have an account?" }}
          <button type="button" class="link" @click="mode = mode === 'login' ? 'signup' : 'login'">{{ mode === "login" ? "Create an account" : "Sign in" }}</button>
        </p>
      </form>
    </main>
  </div>
</template>

<style scoped>
.auth-screen {
  min-height: 100%;
  display: grid;
  grid-template-columns: minmax(320px, 5fr) 6fr;
}
.auth-brand {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 24px;
  padding: 56px;
  color: #fff;
  background:
    radial-gradient(900px 500px at 0% 0%, rgba(255, 255, 255, 0.16), transparent 60%),
    linear-gradient(160deg, #4b66ea, #2b39b8);
}
.brand-row {
  display: flex;
  align-items: center;
  gap: 12px;
}
.brand-mark {
  width: 40px;
  height: 40px;
  display: grid;
  place-items: center;
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.2);
  font-weight: 800;
  font-size: 18px;
}
.brand-text {
  font-weight: 700;
  font-size: 18px;
}
.brand-headline {
  margin: 0;
  max-width: 420px;
  font-size: 36px;
  line-height: 1.15;
  letter-spacing: -0.02em;
}
.brand-points {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 12px;
  color: rgba(255, 255, 255, 0.9);
}
.brand-points li::before {
  content: "✓";
  margin-right: 10px;
  font-weight: 700;
}
.auth-side {
  display: grid;
  place-items: center;
  padding: 32px 24px;
}
.auth-panel {
  width: 100%;
  max-width: 380px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.auth-title {
  margin: 0;
  font-size: 26px;
  font-weight: 750;
  letter-spacing: -0.015em;
}
.auth-sub {
  margin: 0 0 20px;
  color: var(--muted);
}
.wide {
  height: 42px;
  width: 100%;
  margin-top: 4px;
}
.switch {
  margin: 18px 0 0;
  text-align: center;
  color: var(--muted);
}
.link {
  height: auto;
  padding: 0;
  border: none;
  background: none;
  box-shadow: none;
  color: var(--brand);
  font-weight: 600;
}
.link:hover:not(:disabled) {
  background: none;
  text-decoration: underline;
}
.notice {
  margin: 0 0 12px;
}
.consent {
  display: flex;
  gap: 10px;
  align-items: flex-start;
  margin: 4px 0 14px;
  font-size: 13px;
  color: var(--text-2);
}
.consent input {
  margin-top: 3px;
}
.forgot {
  margin: 12px 0 0;
  text-align: center;
  font-size: 13px;
}
@media (max-width: 860px) {
  .auth-screen {
    grid-template-columns: 1fr;
  }
  .auth-brand {
    padding: 28px 24px;
    gap: 14px;
  }
  .brand-headline {
    font-size: 24px;
  }
  .brand-points {
    display: none;
  }
}
img.brand-mark {
  background: none;
  border-radius: 9px;
  box-shadow: 0 0 0 2px rgba(255, 255, 255, 0.35);
  object-fit: contain;
}
</style>
