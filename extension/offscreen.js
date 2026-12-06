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

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.target !== "offscreen") return false;
  const id = nextId++;
  pending.set(id, sendResponse);
  worker.postMessage({ id, method: msg.method, params: msg.params ?? {} });
  return true; // respond asynchronously
});
