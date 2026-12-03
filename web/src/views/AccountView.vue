<script setup lang="ts">
import { computed, ref } from "vue";
import { useRouter } from "vue-router";
import { api } from "@/api.ts";
import { clearSession, emailConfirmationRequired, refreshSession, sessionUser, sessionWorkspace } from "@/auth.ts";

const router = useRouter();
const user = computed(() => sessionUser.value!);

const displayName = ref(sessionUser.value?.displayName ?? "");
const profileMessage = ref("");
const profileError = ref("");

const currentPassword = ref("");
const newPassword = ref("");
const passwordMessage = ref("");
const passwordError = ref("");

const confirmEmail = ref("");
const deletePassword = ref("");
const deleteError = ref("");
const deleting = ref(false);

const verifyMessage = ref("");

async function saveProfile() {
  profileError.value = "";
  profileMessage.value = "";
  try {
    await api.put("/auth/profile", { displayName: displayName.value });
    await refreshSession();
    profileMessage.value = "Saved.";
  } catch (e) {
    profileError.value = (e as Error).message;
  }
}

async function savePassword() {
  passwordError.value = "";
  passwordMessage.value = "";
  try {
    await api.post("/auth/change-password", { currentPassword: currentPassword.value, newPassword: newPassword.value });
    currentPassword.value = "";
    newPassword.value = "";
    passwordMessage.value = "Password changed. Your other devices were signed out.";
    await refreshSession();
  } catch (e) {
    passwordError.value = (e as Error).message;
  }
}

async function resendVerification() {
  verifyMessage.value = "";
  try {
    const result = await api.post<{ sent: boolean }>("/auth/resend-verification");
    verifyMessage.value = result.sent ? "We sent a new confirmation link." : "Email sending is not set up on this server yet.";
  } catch (e) {
    verifyMessage.value = (e as Error).message;
  }
}

async function removeAccount() {
  deleteError.value = "";
  if (!window.confirm("This permanently deletes your account, decks and styles. It cannot be undone. Continue?")) return;
  deleting.value = true;
  try {
    await api.del("/auth/account", { confirmEmail: confirmEmail.value, password: deletePassword.value });
    clearSession();
    await router.replace("/login");
  } catch (e) {
    deleteError.value = (e as Error).message;
  } finally {
    deleting.value = false;
  }
}
</script>

<template>
  <div class="page narrow">
    <div class="page-head">
      <div>
        <h1>Account</h1>
        <p class="page-sub">Your profile, sign-in details and data.</p>
      </div>
    </div>

    <section class="panel stack">
      <h2>Profile</h2>
      <label class="field"><span>Name</span><input v-model="displayName" maxlength="80" /></label>
      <label class="field"><span>Email</span><input :value="user.email" disabled /></label>
      <p v-if="emailConfirmationRequired && !user.emailVerified" class="notice error">
        Your email address is not confirmed yet. Confirm it to keep creating and editing decks.
        <button class="small" type="button" @click="resendVerification">Send a new link</button>
        <span v-if="verifyMessage"> {{ verifyMessage }}</span>
      </p>
      <p v-else-if="user.emailVerified" class="muted">Email confirmed.</p>
      <p class="muted">Workspace: {{ sessionWorkspace?.name }}</p>
      <p v-if="profileError" class="notice error">{{ profileError }}</p>
      <p v-if="profileMessage" class="notice info">{{ profileMessage }}</p>
      <div><button class="primary" @click="saveProfile">Save</button></div>
    </section>

    <section class="panel stack">
      <h2>Change password</h2>
      <label class="field"><span>Current password</span><input v-model="currentPassword" type="password" autocomplete="current-password" /></label>
      <label class="field"><span>New password</span><input v-model="newPassword" type="password" autocomplete="new-password" minlength="8" /></label>
      <p v-if="passwordError" class="notice error">{{ passwordError }}</p>
      <p v-if="passwordMessage" class="notice info">{{ passwordMessage }}</p>
      <div><button class="primary" :disabled="newPassword.length < 8" @click="savePassword">Update password</button></div>
    </section>

    <section class="panel stack danger-zone">
      <h2>Delete account</h2>
      <p class="muted">This removes your profile, decks, styles and uploads for good. This cannot be undone.</p>
      <label class="field"><span>Type your email to confirm</span><input v-model="confirmEmail" :placeholder="user.email" autocomplete="off" /></label>
      <label class="field"><span>Password</span><input v-model="deletePassword" type="password" autocomplete="current-password" /></label>
      <p v-if="deleteError" class="notice error">{{ deleteError }}</p>
      <div><button class="danger" :disabled="deleting || confirmEmail.trim().toLowerCase() !== user.email.toLowerCase()" @click="removeAccount">Delete my account</button></div>
    </section>
  </div>
</template>

<style scoped>
.stack {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin-bottom: 20px;
}
.stack h2 {
  margin: 0;
  font-size: 17px;
}
.muted {
  margin: 0;
  color: var(--muted);
}
.danger-zone {
  border-color: #f0c9c7;
}
</style>
