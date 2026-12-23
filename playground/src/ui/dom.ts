// Small DOM helpers. User-supplied strings only ever go into textContent or
// attribute values, never into innerHTML.

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {},
  ...children: (Node | string | null | undefined | false)[]
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") e.className = v;
    else e.setAttribute(k, v);
  }
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    e.append(typeof c === "string" ? document.createTextNode(c) : c);
  }
  return e;
}

export function button(label: string, title: string, onClick: () => void, cls = ""): HTMLButtonElement {
  const b = h("button", { type: "button", class: `pg-btn ${cls}`.trim(), title });
  b.textContent = label;
  b.addEventListener("click", (ev) => {
    ev.preventDefault();
    onClick();
  });
  return b;
}

/** A small form floating over a window, for typing a value or a name. */
export function popover(
  host: HTMLElement,
  at: { x: number; y: number },
  fields: { label: string; value: string; placeholder?: string; options?: readonly string[] }[],
  submit: (values: string[]) => string | null,
): void {
  host.querySelector(".pg-popover")?.remove();
  const form = h("form", { class: "pg-popover" });
  const inputs: (HTMLInputElement | HTMLSelectElement)[] = [];
  for (const f of fields) {
    let input: HTMLInputElement | HTMLSelectElement;
    if (f.options) {
      const s = h("select", {});
      for (const o of f.options) {
        const opt = h("option", { value: o });
        opt.textContent = o;
        if (o === f.value) opt.selected = true;
        s.append(opt);
      }
      input = s;
    } else {
      input = h("input", { type: "text", spellcheck: "false", autocomplete: "off", placeholder: f.placeholder ?? "" });
      input.value = f.value;
    }
    inputs.push(input);
    form.append(h("label", {}, h("span", {}, f.label), input));
  }
  const error = h("div", { class: "pg-popover-error", role: "alert" });
  const ok = h("button", { type: "submit", class: "pg-btn" }, "OK");
  const cancel = h("button", { type: "button", class: "pg-btn" }, "Cancel");
  form.append(error, h("div", { class: "pg-popover-buttons" }, ok, cancel));
  const close = () => form.remove();
  cancel.addEventListener("click", close);
  form.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") {
      ev.preventDefault();
      close();
    }
    ev.stopPropagation();
  });
  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const msg = submit(inputs.map((i) => i.value));
    if (msg === null) close();
    else error.textContent = msg;
  });
  const box = host.getBoundingClientRect();
  form.style.left = `${Math.max(4, Math.min(at.x - box.left, box.width - 260))}px`;
  form.style.top = `${Math.max(4, at.y - box.top + 8)}px`;
  host.append(form);
  inputs[0]?.focus();
  if (inputs[0] instanceof HTMLInputElement) inputs[0].select();
}

export const reducedMotion = (): boolean => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

/** Whether the screen is as narrow as a phone's. */
export const narrow = (): boolean => window.matchMedia("(max-width: 700px)").matches;
