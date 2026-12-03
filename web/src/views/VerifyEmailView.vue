<script setup lang="ts">
import { onMounted, ref } from "vue";
import { useRoute } from "vue-router";
import { api } from "@/api.ts";
import { refreshSession, sessionUser } from "@/auth.ts";
import AuthCard from "./AuthCard.vue";

const route = useRoute();
const state = ref<"working" | "ok" | "failed">("working");
const message = ref("");

onMounted(async () => {
  const token = typeof route.query.token === "string" ? route.query.token : "";
  try {
    await api.post("/auth/verify-email", { token });
    state.value = "ok";
    if (sessionUser.value) await refreshSession();
  } catch (e) {
    state.value = "failed";
    message.value = (e as Error).message;
  }
});
</script>

<template>
  <AuthCard title="Confirm your email">
    <p v-if="state === 'working'">Confirming…</p>
    <template v-else-if="state === 'ok'">
      <p class="notice info">Your email address is confirmed.</p>
      <p><RouterLink to="/decks">Continue to Slidesmith</RouterLink></p>
    </template>
    <template v-else>
      <p class="notice error">{{ message }}</p>
      <p><RouterLink to="/account">Go to your account</RouterLink> to request a new link.</p>
    </template>
  </AuthCard>
</template>
