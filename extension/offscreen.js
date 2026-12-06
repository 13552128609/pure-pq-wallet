// Offscreen document (reason WORKERS): owns the signing Worker and relays
// requests from the service worker. It holds no secrets itself.
"use strict";

const worker = new Worker("worker.js");
const pending = new Map();
let nextId = 1;

worker.onmessage = (e) => {
  const { id, result } = e.data;
  const p = pending.get(id);
  if (p) { pending.delete(id); p(result); }
};

// Only the extension's own service worker may use the signing Worker. Content
// scripts can also reach extension pages with runtime.sendMessage, so check the
// sender: same extension, not from a tab, and sent by background.js.
const BACKGROUND_URL = chrome.runtime.getURL("background.js");

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target !== "offscreen") return false;
  if (sender.id !== chrome.runtime.id || sender.tab || sender.url !== BACKGROUND_URL) return false;
  const id = nextId++;
  pending.set(id, sendResponse);
  worker.postMessage({ id, method: msg.method, params: msg.params ?? {} });
  return true; // respond asynchronously
});
