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
        return Promise.reject(Object.assign(new Error("method 必须是非空字符串"), { code: -32602 }));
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
    icon: "data:image/svg+xml;base64," + btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#2f5bd3"/><text x="16" y="21" font-family="sans-serif" font-size="13" font-weight="700" fill="#fff" text-anchor="middle">PQ</text></svg>'),
  });
  const detail = Object.freeze({ info, provider });
  const announce = () => window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail }));
  window.addEventListener("eip6963:requestProvider", announce);
  announce();
})();
