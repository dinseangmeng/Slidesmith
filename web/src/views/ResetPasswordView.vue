<script setup lang="ts">
import { ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { api } from "@/api.ts";
import AuthCard from "./AuthCard.vue";

const route = useRoute();
const router = useRouter();
const token = typeof route.query.token === "string" ? route.query.token : "";
const password = ref("");
const error = ref("");
const done = ref(false);
const busy = ref(false);

async function submit() {
  error.value = "";
  busy.value = true;
  try {
    await api.post("/auth/reset-password", { token, password: password.value });
    done.value = true;
    window.setTimeout(() => router.replace("/login"), 1800);
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <AuthCard title="Choose a new password">
    <p v-if="!token" class="notice error">This link is incomplete. Open the link from your email again, or <RouterLink to="/forgot-password">request a new one</RouterLink>.</p>
    <p v-else-if="done" class="notice info">Your password was changed. Taking you to sign in…</p>
    <form v-else class="stack" @submit.prevent="submit">
      <label class="field"><span>New password</span><input v-model="password" type="password" autocomplete="new-password" minlength="8" required /></label>
      <p v-if="error" class="notice error">{{ error }} <RouterLink to="/forgot-password">Request a new link</RouterLink></p>
      <button class="primary" type="submit" :disabled="busy">Change password</button>
    </form>
  </AuthCard>
</template>

<style scoped>
.stack {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
</style>
