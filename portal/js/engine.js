// Detecta o motor local (FastAPI em 127.0.0.1:8865) e mantém o selo atualizado.
import { CONFIG } from "../config.js";

let state = { online: false, info: null };
const listeners = new Set();

/** Assina mudanças do motor; devolve a função para cancelar a assinatura. */
export const onEngineChange = (fn) => { listeners.add(fn); fn(state); return () => listeners.delete(fn); };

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
export const engineOnline = () => state.online;

/** Chama o motor local com o JWT do usuário (o motor age no Supabase como você, com RLS). */
export async function engineRequest(path, { method = "GET", body, raw, token } = {}) {
  let res;
  try {
    res = await fetch(`${CONFIG.engineUrl}${path}`, {
      method,
      headers: { "Content-Type": raw ? "application/octet-stream" : "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: raw || (body ? JSON.stringify(body) : undefined),
      targetAddressSpace: "loopback",
    });
  } catch {
    throw new Error("motor desconectado: rode engine\\run.ps1 no seu PC");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(typeof data.detail === "string" ? data.detail : `motor respondeu ${res.status}`);
  return data;
}

/** Baixa um arquivo gerado pelo motor (ex.: o .zip do pacote) e oferece para salvar. */
export async function engineDownload(path, filename, { method = "GET", body, token } = {}) {
  let res;
  try {
    res = await fetch(`${CONFIG.engineUrl}${path}`, {
      method,
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      targetAddressSpace: "loopback",
    });
  } catch {
    throw new Error("motor desconectado: rode engine\\run.ps1 no seu PC");
  }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(typeof data.detail === "string" ? data.detail : `motor respondeu ${res.status}`);
  }
  const url = URL.createObjectURL(await res.blob());
  const a = Object.assign(document.createElement("a"), { href: url, download: filename });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
