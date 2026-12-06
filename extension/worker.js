// Signing worker: the only place the mnemonic, seed and private keys live.
// Calls are processed one at a time, in arrival order.
"use strict";

importScripts("wasm/wasm_exec.js");

const ready = (async () => {
  const go = new Go();
  const loaded = new Promise((resolve) => { self.__pqwalletReady = resolve; });
  const t0 = performance.now();
  const { instance } = await WebAssembly.instantiateStreaming(fetch("wasm/wallet.wasm"), go.importObject);
  go.run(instance);
  await loaded;
  return performance.now() - t0;
})();

let queue = Promise.resolve();

self.onmessage = (e) => {
  const { id, method, params } = e.data;
  queue = queue.then(async () => {
    let result;
    try {
      const loadMs = await ready;
      if (method === "ping") {
        result = { ok: { loadMs } };
      } else {
        const fn = self.pqwallet[method];
        if (typeof fn !== "function") throw new Error("unknown method " + method);
        const t0 = performance.now();
        result = JSON.parse(fn(JSON.stringify(params)));
        result.ms = Math.round(performance.now() - t0);
      }
    } catch (err) {
      result = { error: String(err && err.message || err) };
    }
    self.postMessage({ id, result });
  });
};
