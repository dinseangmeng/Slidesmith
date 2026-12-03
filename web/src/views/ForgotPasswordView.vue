<script setup lang="ts">
import { ref } from "vue";
import { api } from "@/api.ts";
import AuthCard from "./AuthCard.vue";

const email = ref("");
const sent = ref(false);
const error = ref("");
const busy = ref(false);

async function submit() {
  error.value = "";
  busy.value = true;
  try {
    await api.post("/auth/forgot-password", { email: email.value });
    sent.value = true;
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <AuthCard title="Reset your password" subtitle="Enter your email and we will send you a link to choose a new password.">
    <p v-if="sent" class="notice info">If an account exists for {{ email }}, a reset link is on its way. It works for one hour.</p>
    <form v-else class="stack" @submit.prevent="submit">
      <label class="field"><span>Email</span><input v-model="email" type="email" autocomplete="email" required /></label>
      <p v-if="error" class="notice error">{{ error }}</p>
      <button class="primary" type="submit" :disabled="busy">Send reset link</button>
    </form>
    <p class="back"><RouterLink to="/login">Back to sign in</RouterLink></p>
  </AuthCard>
</template>

<style scoped>
.stack {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.back {
  margin: 16px 0 0;
  text-align: center;
  font-size: 13px;
}
</style>
