// Browser storage that never throws. When it is blocked or full, values last for this visit.

const memory = new Map();

function readText(key) {
  if (memory.has(key)) return memory.get(key);
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** The stored value, or `fallback` when there is none or it is damaged. */
export function read(key, fallback = null) {
  const text = readText(key);
  if (text === null) return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

/** Store a value. False when it will be gone after this visit. */
export function write(key, value) {
  const text = JSON.stringify(value);
  try {
    localStorage.setItem(key, text);
    memory.delete(key);
    return true;
  } catch {
    memory.set(key, text);
    return false;
  }
}
