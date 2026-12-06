// PQ Wallet service worker: routes requests, talks to the RPC node and keeps
// non-secret state. Secrets never enter this context: signing happens in the
// Worker owned by the offscreen document (offscreen.js -> worker.js).

const AUTO_LOCK_MINUTES = 15;
const DEFAULT_NETWORK = { name: "Local devnet", rpcUrl: "http://127.0.0.1:8545" };
const ALG_128S = 1;

// ---------------------------------------------------------------- storage --

const store = {
  async get(...keys) { return chrome.storage.local.get(keys); },
  async set(obj) { return chrome.storage.local.set(obj); },
};

async function getNetwork() {
  const { network } = await store.get("network");
  return network ?? { ...DEFAULT_NETWORK };
}

// accounts are stored per chainId: { [chainId]: [Account] }
async function getAccounts(chainId) {
  const { accounts } = await store.get("accounts");
  return (accounts ?? {})[chainId] ?? [];
}
async function setAccounts(chainId, list) {
  const { accounts } = await store.get("accounts");
  await store.set({ accounts: { ...(accounts ?? {}), [chainId]: list } });
}

// ----------------------------------------------------------- signing core --

let creating = null;
async function ensureOffscreen() {
  const ctx = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] });
  if (ctx.length) return;
  creating ??= chrome.offscreen.createDocument({
    url: "offscreen.html",
    reasons: ["WORKERS"],
    justification: "Runs the SLH-DSA signing core in a dedicated Web Worker.",
  }).finally(() => { creating = null; });
  await creating;
}

async function closeOffscreen() {
  const ctx = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] });
  if (ctx.length) await chrome.offscreen.closeDocument();
}

// core(method, params) -> result; throws on {error}
async function core(method, params = {}) {
  await ensureOffscreen();
  const r = await chrome.runtime.sendMessage({ target: "offscreen", method, params });
  if (!r) throw new Error("signer unavailable");
  if ("error" in r) throw new Error(r.error);
  lastCoreMs = r.ms;
  return r.ok;
}
let lastCoreMs = 0;

async function isUnlocked() {
  const ctx = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] });
  if (!ctx.length) return false; // no worker, no secrets
  return (await core("status")).unlocked;
}

function touch() {
  chrome.alarms.create("autolock", { delayInMinutes: AUTO_LOCK_MINUTES });
}

async function lock() {
  try { await core("lock"); } catch { /* worker gone is locked too */ }
  await closeOffscreen(); // drops the Worker and its memory
  await chrome.alarms.clear("autolock");
}

chrome.alarms.onAlarm.addListener((a) => { if (a.name === "autolock") lock(); });

// -------------------------------------------------------------------- RPC --

let rpcId = 1;
async function rpc(method, params = [], url) {
  url ??= (await getNetwork()).rpcUrl;
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: rpcId++, method, params }),
  });
  const j = await res.json();
  if (j.error) throw new Error(`${method}: ${j.error.message ?? JSON.stringify(j.error)}`);
  return j.result;
}

// pq_chainInfo handshake: proves the endpoint is a PQ-Chain node and gives the chainId.
async function chainInfo(url) {
  const info = await rpc("pq_chainInfo", [], url);
  const chainId = Number(BigInt(info.chainId));
  const ethChainId = Number(BigInt(await rpc("eth_chainId", [], url)));
  if (chainId !== ethChainId) throw new Error("node reports inconsistent chainId");
  if (!info.supportedAlgs?.includes("SLH-DSA-SHAKE-128s")) throw new Error("node does not accept SLH-DSA-SHAKE-128s");
  return { ...info, chainId };
}

// ---------------------------------------------------------------- actions --

async function ensureAccounts(chainId, alg = ALG_128S) {
  let list = await getAccounts(chainId);
  if (list.length === 0) {
    list = await core("deriveAccounts", { chainId, alg, from: 0, count: 1 });
    await setAccounts(chainId, list);
  }
  return list;
}

const actions = {
  async getState() {
    const { vault, selected } = await store.get("vault", "selected");
    const network = await getNetwork();
    return {
      hasVault: !!vault,
      unlocked: vault ? await isUnlocked() : false,
      network,
      accounts: network.chainId ? await getAccounts(network.chainId) : [],
      selected: selected ?? 0,
    };
  },

  async generateMnemonic({ words = 24 }) {
    return core("generateMnemonic", { words });
  },

  async createVault({ mnemonic, passphrase = "", password, kdf }) {
    const { vault: existing } = await store.get("vault");
    if (existing) throw new Error("a wallet already exists; remove it first");
    const check = await core("validateMnemonic", { mnemonic });
    if (!check.valid) throw new Error("invalid mnemonic: " + check.reason);
    const vault = await core("createVault", { mnemonic, passphrase, password, kdf });
    await store.set({ vault, accounts: {}, selected: 0 });
    return actions.unlock({ password });
  },

  async unlock({ password }) {
    const { vault } = await store.get("vault");
    if (!vault) throw new Error("no wallet");
    await core("unlock", { vault, password });
    const unlockMs = lastCoreMs;
    touch();
    const network = await getNetwork();
    if (network.chainId) await ensureAccounts(network.chainId);
    return { unlockMs };
  },

  async lock() { await lock(); return true; },

  async setNetwork({ rpcUrl, name }) {
    const info = await chainInfo(rpcUrl);
    const network = { name: name || `Chain ${info.chainId}`, rpcUrl, chainId: info.chainId, blockPeriod: info.blockPeriod };
    await store.set({ network, selected: 0 });
    if (await isUnlocked()) await ensureAccounts(info.chainId);
    return network;
  },

  async addAccount() {
    const network = await getNetwork();
    if (!network.chainId) throw new Error("set a network first");
    const list = await getAccounts(network.chainId);
    const next = list.length ? Math.max(...list.map((a) => a.index)) + 1 : 0;
    const [acc] = await core("deriveAccounts", { chainId: network.chainId, alg: ALG_128S, from: next, count: 1 });
    list.push(acc);
    await setAccounts(network.chainId, list);
    touch();
    return acc;
  },

  async selectAccount({ index }) { await store.set({ selected: index }); return true; },

  async getBalance({ address }) {
    return BigInt(await rpc("eth_getBalance", [address, "latest"])).toString();
  },

  // sendTransaction({to, value, data?, from?}) -> {hash, signMs, size}
  async sendTransaction({ to, value = "0", data = "0x", from }) {
    const network = await getNetwork();
    if (!network.chainId) throw new Error("set a network first");
    const accounts = await getAccounts(network.chainId);
    const { selected } = await store.get("selected");
    const acc = from
      ? accounts.find((a) => a.address.toLowerCase() === from.toLowerCase())
      : accounts[selected ?? 0];
    if (!acc) throw new Error("unknown account");
    const valueHex = "0x" + BigInt(value).toString(16);
    const [nonce, gasPrice, est] = await Promise.all([
      rpc("eth_getTransactionCount", [acc.address, "pending"]),
      rpc("eth_gasPrice"),
      rpc("eth_estimateGas", [{ from: acc.address, to, value: valueHex, data }]),
    ]);
    const gas = BigInt(est) + BigInt(est) / 5n; // 20% headroom, same as sdk/js PQWallet
    const tx = { chainId: String(network.chainId), nonce, gasPrice, gas: "0x" + gas.toString(16), to, value: valueHex, data };
    const signed = await core("signTransaction", { alg: acc.alg, index: acc.index, from: acc.address, tx });
    const signMs = lastCoreMs;
    touch();
    const hash = await rpc("eth_sendRawTransaction", [signed.raw]);
    if (hash.toLowerCase() !== signed.hash.toLowerCase()) throw new Error("node returned a different tx hash");
    return { hash, signMs, size: signed.size, from: acc.address };
  },

  async getReceipt({ hash }) { return rpc("eth_getTransactionReceipt", [hash]); },

  async coreInfo() { return core("ping"); },
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target !== "background") return false;
  // Only our own extension pages may call the wallet; content scripts come in M3.
  if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL(""))) {
    sendResponse({ error: "forbidden" });
    return false;
  }
  const fn = actions[msg.type];
  if (!fn) { sendResponse({ error: "unknown action " + msg.type }); return false; }
  fn(msg.params ?? {}).then(
    (ok) => sendResponse({ ok }),
    (err) => sendResponse({ error: String(err?.message ?? err) }),
  );
  return true;
});
