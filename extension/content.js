// Content script (isolated world): relays between inpage.js (window
// messages) and the service worker (a runtime Port). The service worker
// identifies the site from the Port's sender.origin, not from page data.
"use strict";
(() => {
  const TO_CONTENT = "pqwallet-content";
  const FROM_CONTENT = "pqwallet-inpage";
  let port = null;

  function connect() {
    port = chrome.runtime.connect({ name: "pqwallet-dapp" });
    port.onMessage.addListener((m) => window.postMessage({ target: FROM_CONTENT, ...m }, window.location.origin));
    // The service worker may be stopped when idle; reconnect on the next request.
    port.onDisconnect.addListener(() => { port = null; });
  }

  window.addEventListener("message", (e) => {
    if (e.source !== window || !e.data || e.data.target !== TO_CONTENT) return;
    const { id, method, params } = e.data;
    if (typeof id !== "number" || typeof method !== "string") return;
    try {
      if (!port) connect();
      port.postMessage({ id, method, params });
    } catch (err) {
      window.postMessage({ target: FROM_CONTENT, id, error: { code: 4900, message: "PQ Wallet extension unavailable: " + err.message } },
        window.location.origin);
    }
  });
})();
