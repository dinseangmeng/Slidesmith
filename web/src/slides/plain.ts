import type { Directive } from "vue";

function write(el: HTMLElement, value: string) {
  if (document.activeElement === el) return;
  if (el.textContent !== value) el.textContent = value;
}

export const vPlain: Directive<HTMLElement, string> = {
  mounted(el, binding) {
    el.textContent = binding.value ?? "";
  },
  updated(el, binding) {
    write(el, binding.value ?? "");
  },
};

export function readPlain(el: HTMLElement): string {
  return (el.innerText ?? el.textContent ?? "").replace(/ /g, " ").replace(/\n{3,}/g, "\n\n").trim();
}
