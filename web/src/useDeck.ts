import { onBeforeUnmount, ref, shallowRef } from "vue";
import type { Deck } from "@server/deck/types.ts";
import { api, type StyleRecord } from "@/api.ts";

export type DeckWithJob = Deck & { running: string | null; workerAlive?: boolean };

export type Progress = { stage: string; done: number; total: number } | null;

export type ServerEvent = { type: string; [k: string]: unknown };

export type AgentEntry = { role: "user" | "assistant" | "step" | "error"; text: string; at: string; tool?: string; attachments?: string[] };

export function useDeckSource(id: () => string, onServerDeck: (deck: DeckWithJob, event: ServerEvent | null) => void, onAgent?: (entry: AgentEntry) => void) {
  const style = shallowRef<StyleRecord | null>(null);
  const progress = ref<Progress>(null);
  const workerAlive = ref(true);
  const error = ref("");
  const connected = ref(false);
  let source: EventSource | null = null;
  let pollTimer: number | undefined;
  let reloadTimer: number | undefined;
  let lastEvent: ServerEvent | null = null;
  let running = false;

  async function fetchDeck(): Promise<DeckWithJob | null> {
    try {
      const deck = await api.get<DeckWithJob>(`/decks/${id()}`);
      error.value = "";
      running = Boolean(deck.running);
      if (typeof deck.workerAlive === "boolean") workerAlive.value = deck.workerAlive;
      if (!running) progress.value = null;
      if (!style.value || style.value.meta.id !== deck.styleId) style.value = await api.get<StyleRecord>(`/styles/${deck.styleId}`);
      onServerDeck(deck, lastEvent);
      lastEvent = null;
      return deck;
    } catch (e) {
      error.value = (e as Error).message;
      return null;
    }
  }

  function scheduleReload(event: ServerEvent | null, delay = 250) {
    if (event) lastEvent = event;
    window.clearTimeout(reloadTimer);
    reloadTimer = window.setTimeout(fetchDeck, delay);
  }

  function poll() {
    window.clearTimeout(pollTimer);
    if (connected.value) return;
    pollTimer = window.setTimeout(async () => {
      await fetchDeck();
      if (running) poll();
    }, 2000);
  }

  function connect() {
    source?.close();
    source = new EventSource(`/api/decks/${encodeURIComponent(id())}/events`);
    source.addEventListener("hello", () => (connected.value = true));
    for (const type of ["deck", "status", "slide", "image"]) {
      source.addEventListener(type, (e) => scheduleReload(JSON.parse((e as MessageEvent).data) as ServerEvent));
    }
    source.addEventListener("agent", (e) => {
      const data = JSON.parse((e as MessageEvent).data) as { entry: AgentEntry };
      onAgent?.(data.entry);
    });
    source.addEventListener("worker", (e) => {
      const data = JSON.parse((e as MessageEvent).data) as { alive: boolean };
      workerAlive.value = data.alive;
    });
    source.addEventListener("progress", (e) => {
      const data = JSON.parse((e as MessageEvent).data) as { stage: string; done: number; total: number };
      progress.value = data.done >= data.total && data.stage !== "images" ? null : data;
    });
    source.onerror = () => {
      connected.value = false;
      poll();
    };
  }

  async function start() {
    await fetchDeck();
    connect();
    if (running && !connected.value) poll();
  }

  function markRunning() {
    running = true;
    if (!connected.value) poll();
  }

  onBeforeUnmount(() => {
    source?.close();
    window.clearTimeout(pollTimer);
    window.clearTimeout(reloadTimer);
  });

  return { style, progress, workerAlive, error, connected, start, reload: fetchDeck, markRunning };
}

export function describeProgress(p: Progress, running: string | null): string {
  if (p) {
    const label = { outline: "Planning the outline", write: "Writing slides", images: "Generating images", summarize: "Summarizing sources", comments: "Applying comments", deck: "Applying deck comment" }[p.stage] ?? p.stage;
    return p.total > 1 ? `${label} ${p.done}/${p.total}` : `${label}…`;
  }
  if (running) return { outline: "Planning the outline…", write: "Writing slides…", images: "Generating images…", regenerate: "Rewriting slide…", layout: "Changing layout…", comments: "Applying comments…", "deck-comments": "Applying deck comment…", agent: "Assistant is working…" }[running] ?? `${running}…`;
  return "";
}
