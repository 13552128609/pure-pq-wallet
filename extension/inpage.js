// Injected into web pages (content script, world MAIN, document_start).
// Exposes the PQ Wallet EIP-1193 provider as window.pqchain and announces it
// via EIP-6963. It holds no secrets and talks only to content.js.
(() => {
  if (window.pqchain) return;
  const TO_CONTENT = "pqwallet-content";
  const FROM_CONTENT = "pqwallet-inpage";
  const pending = new Map();
  const listeners = new Map();
  let nextId = 1;
  let chainId = null;
  let accounts = [];

  function emit(event, data) {
    for (const fn of [...(listeners.get(event) ?? [])]) {
      try { fn(data); } catch (e) { setTimeout(() => { throw e; }); }
    }
  }

  window.addEventListener("message", (e) => {
    if (e.source !== window || !e.data || e.data.target !== FROM_CONTENT) return;
    const m = e.data;
    if (m.event) {
      if (m.event === "chainChanged") chainId = m.data;
      if (m.event === "accountsChanged") accounts = m.data;
      emit(m.event, m.data);
      return;
    }
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    if (m.error) {
      const err = new Error(m.error.message);
      err.code = m.error.code;
      if (m.error.data !== undefined) err.data = m.error.data;
      p.reject(err);
    } else {
      p.resolve(m.result);
    }
  });

  const provider = {
    isPQWallet: true,
    isMetaMask: false,
    request({ method, params } = {}) {
      if (typeof method !== "string" || !method) {
        return Promise.reject(Object.assign(new Error("method must be a non-empty string"), { code: -32602 }));
      }
      const id = nextId++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        window.postMessage({ target: TO_CONTENT, id, method, params: params ?? [] }, window.location.origin);
      }).then((r) => {
        if (method === "eth_chainId") chainId = r;
        if (method === "eth_accounts" || method === "eth_requestAccounts") accounts = r;
        return r;
      });
    },
    on(event, fn) { if (!listeners.has(event)) listeners.set(event, new Set()); listeners.get(event).add(fn); return provider; },
    removeListener(event, fn) { listeners.get(event)?.delete(fn); return provider; },
    get chainId() { return chainId; },
    get selectedAddress() { return accounts[0] ?? null; },
    isConnected() { return true; },
  };
  Object.freeze(provider);
  Object.defineProperty(window, "pqchain", { value: provider, writable: false, configurable: false });

  // EIP-6963 discovery. The rdns is provisional (see docs/design.md, open questions).
  const info = Object.freeze({
    uuid: crypto.randomUUID(),
    name: "PQ Wallet",
    rdns: "org.wanchain.pqwallet",
    icon: "data:image/svg+xml;base64," + btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1e2a78"/><stop offset="1" stop-color="#4a1d8f"/></linearGradient></defs><rect x="0" y="0" width="32" height="32" rx="7" fill="url(#bg)"/><path d="M16 3 L27 7 V16 C27 22.5 22.5 27 16 29.5 C9.5 27 5 22.5 5 16 V7 Z" fill="#3fdcd0"/><g stroke="#13245e" stroke-width="2.2" stroke-linecap="round"><line x1="16" y1="11" x2="11" y2="20"/><line x1="16" y1="11" x2="21" y2="20"/></g><g fill="#13245e"><circle cx="16" cy="11" r="3"/><circle cx="11" cy="20" r="2.7"/><circle cx="21" cy="20" r="2.7"/></g></svg>'),
  });
  const detail = Object.freeze({ info, provider });
  const announce = () => window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail }));
  window.addEventListener("eip6963:requestProvider", announce);
  announce();
})();
