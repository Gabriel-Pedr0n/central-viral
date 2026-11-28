// Detecta o motor local (FastAPI em 127.0.0.1:8865) e mantém o selo atualizado.
import { CONFIG } from "../config.js";

let state = { online: false, info: null };
const listeners = new Set();

export const onEngineChange = (fn) => { listeners.add(fn); fn(state); };

async function check() {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 3000);
    const res = await fetch(`${CONFIG.engineUrl}/health`, {
      signal: ctrl.signal,
      cache: "no-store",
      targetAddressSpace: "loopback", // dica para o Local Network Access do Chrome
    });
    clearTimeout(t);
    const info = res.ok ? await res.json() : null;
    state = { online: !!info && info.status === "ok", info };
  } catch {
    state = { online: false, info: null };
  }
  listeners.forEach((fn) => fn(state));
}

export function startEngineWatch() {
  check();
  setInterval(check, CONFIG.enginePollMs);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") check();
  });
}

export const recheckEngine = check;
