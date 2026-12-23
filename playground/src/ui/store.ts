// What the reader made, kept between visits in the browser's local storage,
// or for as long as the page is open if that is full or disabled.

const memory = new Map<string, string>();

export function load(key: string): string | null {
  const kept = memory.get(key);
  if (kept !== undefined) return kept;
  try {
    return window.localStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

export function store(key: string, value: string): void {
  memory.set(key, value);
  try {
    window.localStorage?.setItem(key, value);
  } catch {
    /* it stays in memory */
  }
}

export function forget(key: string): void {
  memory.delete(key);
  try {
    window.localStorage?.removeItem(key);
  } catch {
    /* it was only in memory */
  }
}
