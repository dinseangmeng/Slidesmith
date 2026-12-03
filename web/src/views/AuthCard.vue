<script setup lang="ts">
defineProps<{ title: string; subtitle?: string }>();
</script>

<template>
  <div class="card-screen">
    <div class="card-box">
      <RouterLink to="/login" class="card-brand"><img class="card-mark" src="/brand/icon.svg" alt="" /><span>Slidesmith</span></RouterLink>
      <h1 class="card-title">{{ title }}</h1>
      <p v-if="subtitle" class="card-sub">{{ subtitle }}</p>
      <slot />
    </div>
  </div>
</template>

<style scoped>
.card-screen {
  min-height: 100%;
  display: grid;
  place-items: center;
  padding: 32px 20px;
  background: radial-gradient(900px 500px at 50% -10%, rgba(75, 102, 234, 0.12), transparent 60%), var(--bg);
}
.card-box {
  width: 100%;
  max-width: 420px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 32px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-md);
}
.card-brand {
  display: flex;
  align-items: center;
  gap: 10px;
  font-weight: 700;
  margin-bottom: 14px;
  color: var(--text);
}
.card-mark {
  width: 32px;
  height: 32px;
  display: grid;
  place-items: center;
  border-radius: 4px;
  background: var(--brand);
  color: #fff;
}
.card-title {
  margin: 0;
  font-size: 22px;
  letter-spacing: -0.015em;
}
.card-sub {
  margin: 0 0 14px;
  color: var(--muted);
}
img.card-mark {
  background: none;
  border-radius: 0;
  box-shadow: none;
  object-fit: contain;
  padding: 0;
}
</style>
