import { nextTick, onMounted, ref, watch, type Ref, type WatchSource } from "vue";
import { minimumFontPt } from "@shared/geometry.ts";
import { useRender } from "./context.ts";

export function useFit(key: () => string, basePt: () => number, outer: Ref<HTMLElement | null>, inner: Ref<HTMLElement | null>, deps: WatchSource[]) {
  const ctx = useRender();
  const size = ref(ctx.storedFit(key()) ?? basePt());
  const overflow = ref(false);
  let running = 0;

  const overflows = () => {
    const o = outer.value;
    const i = inner.value;
    if (!o || !i) return false;
    return i.scrollHeight > o.clientHeight + 1 || i.scrollWidth > o.clientWidth + 2;
  };

  async function fit() {
    const token = ++running;
    const base = basePt();
    if (!ctx.measure.value) {
      size.value = Math.min(base, ctx.storedFit(key()) ?? base);
      return;
    }
    size.value = base;
    await nextTick();
    const floor = minimumFontPt(base);
    while (token === running && overflows() && size.value - 2 >= floor) {
      size.value -= 2;
      await nextTick();
    }
    if (token !== running) return;
    overflow.value = overflows();
    ctx.reportFit(key(), size.value, overflow.value);
  }

  watch([...deps, basePt, () => ctx.measure.value, () => ctx.profile.value.fonts], () => fit(), { deep: true });
  onMounted(() => {
    fit();
    if (typeof document !== "undefined" && document.fonts) document.fonts.ready.then(() => fit());
  });

  return { size, overflow, fit };
}
