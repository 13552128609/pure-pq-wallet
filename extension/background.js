import { installDapp } from "./lib/dapp.js";

// PQ Wallet service worker: routes requests, talks to the RPC node and keeps
// non-secret state. Secrets never enter this context: signing happens in the
// Worker owned by the offscreen document (offscreen.js -> worker.js).

const AUTO_LOCK_MINUTES = 15;
const ALG_128S = 1;
const DISCOVERY_GAP = 5; // stop after this many consecutive unused accounts (docs/pqhd-v1.md §5)
const DEFAULT_NETWORKS = [
  { id: "local", name: "本地 devnet", rpcUrl: "http://127.0.0.1:8545" },
];

// ---------------------------------------------------------------- storage --
//
// chrome.storage.local:
//   vault        encrypted vault JSON (only the WASM core can open it)
//   restored     true if the wallet came from an existing mnemonic (enables discovery)
//   accounts     { [chainId]: [hd Account] }        public data only
//   imported     [imported Account]                 public data only
//   networks     [{id, name, rpcUrl, chainId?, genesisHash?, blockPeriod?}]
//   networkId    id of the current network
//   selected     address of the selected account

const store = {
  async get(...keys) { return chrome.storage.local.get(keys); },
  async set(obj) { return chrome.storage.local.set(obj); },
};

async function getNetworks() {
  const { networks } = await store.get("networks");
  return networks ?? DEFAULT_NETWORKS.map((n) => ({ ...n }));
}
async function getNetwork() {
  const [networks, { networkId }] = await Promise.all([getNetworks(), store.get("networkId")]);
  return networks.find((n) => n.id === (networkId ?? networks[0].id)) ?? networks[0];
}
async function getHD(chainId) {
  const { accounts } = await store.get("accounts");
  return (accounts ?? {})[chainId] ?? [];
}
async function setHD(chainId, list) {
  const { accounts } = await store.get("accounts");
  await store.set({ accounts: { ...(accounts ?? {}), [chainId]: list } });
}
async function getImported() {
  return (await store.get("imported")).imported ?? [];
}
async function allAccounts(network) {
  const hd = network.chainId ? await getHD(network.chainId) : [];
  return [...hd, ...(await getImported())];
}

// ----------------------------------------------------------- signing core --

let creating = null;
async function hasOffscreen() {
  return (await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] })).length > 0;
}
async function ensureOffscreen() {
  if (await hasOffscreen()) return;
  creating ??= chrome.offscreen.createDocument({
    url: "offscreen.html",
    reasons: ["WORKERS"],
    justification: "Runs the SLH-DSA signing core in a dedicated Web Worker.",
  }).finally(() => { creating = null; });
  await creating;
}
async function closeOffscreen() {
  if (await hasOffscreen()) await chrome.offscreen.closeDocument();
}

let lastCoreMs = 0;
// core(method, params) -> result; throws on {error}
async function core(method, params = {}) {
  await ensureOffscreen();
  const r = await chrome.runtime.sendMessage({ target: "offscreen", method, params });
  if (!r) throw new Error("signer unavailable");
  if ("error" in r) throw new Error(r.error);
  lastCoreMs = r.ms;
  return r.ok;
}

async function isUnlocked() {
  if (!(await hasOffscreen())) return false; // no worker, no secrets
  return (await core("status")).unlocked;
}
async function requireUnlocked() {
  if (!(await isUnlocked())) throw new Error("钱包已锁定");
}

function touch() { chrome.alarms.create("autolock", { delayInMinutes: AUTO_LOCK_MINUTES }); }

async function lock() {
  try { if (await hasOffscreen()) await core("lock"); } catch { /* worker gone is locked too */ }
  await closeOffscreen(); // drops the Worker and its memory
  await chrome.alarms.clear("autolock");
}
chrome.alarms.onAlarm.addListener((a) => { if (a.name === "autolock") lock().then(() => dapp.notifyAll()); });

// -------------------------------------------------------------------- RPC --

let rpcId = 1;
async function rpc(method, params = [], url) {
  url ??= (await getNetwork()).rpcUrl;
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: rpcId++, method, params }),
  });
  if (!res.ok) throw new Error(`${method}: HTTP ${res.status}`);
  const j = await res.json();
  if (j.error) {
    const e = new Error(`${method}: ${j.error.message ?? JSON.stringify(j.error)}`);
    e.rpcError = j.error;
    throw e;
  }
  return j.result;
}

// Handshake: the endpoint must be a PQ-Chain node; returns chainId and genesis hash.
async function handshake(url) {
  const info = await rpc("pq_chainInfo", [], url);
  const chainId = Number(BigInt(info.chainId));
  const ethChainId = Number(BigInt(await rpc("eth_chainId", [], url)));
  if (chainId !== ethChainId) throw new Error("节点返回的 chainId 不一致");
  if (!info.supportedAlgs?.includes("SLH-DSA-SHAKE-128s")) throw new Error("节点不接受 SLH-DSA-SHAKE-128s");
  const genesis = await rpc("eth_getBlockByNumber", ["0x0", false], url);
  if (!genesis?.hash) throw new Error("无法读取创世区块");
  return { chainId, genesisHash: genesis.hash, blockPeriod: info.blockPeriod, minGasPrice: info.minGasPrice };
}

// Re-check that the current network is still the chain we recorded.
async function verifyNetwork(network) {
  if (!network.chainId) throw new Error("请先连接网络");
  const h = await handshake(network.rpcUrl);
  if (h.chainId !== network.chainId) throw new Error(`节点 chainId 变为 ${h.chainId}，与记录的 ${network.chainId} 不符`);
  if (network.genesisHash && h.genesisHash !== network.genesisHash) {
    throw new Error("节点的创世区块与记录不符：可能连到了另一条链，已拒绝");
  }
  return h;
}

// ---------------------------------------------------------- HD accounts --

async function derive(chainId, from, count) {
  return core("deriveAccounts", { chainId, alg: ALG_128S, from, count });
}

async function isUsed(address, url) {
  const [nonce, bal] = await Promise.all([
    rpc("eth_getTransactionCount", [address, "latest"], url),
    rpc("eth_getBalance", [address, "latest"], url),
  ]);
  return BigInt(nonce) > 0n || BigInt(bal) > 0n;
}

// Account discovery for a restored wallet (gap limit DISCOVERY_GAP).
async function discover(network) {
  const found = [];
  let gap = 0;
  let next = 0;
  let lastUsed = -1;
  while (gap < DISCOVERY_GAP) {
    const batch = await derive(network.chainId, next, DISCOVERY_GAP - gap);
    for (const acc of batch) {
      found.push(acc);
      if (await isUsed(acc.address, network.rpcUrl)) { lastUsed = acc.index; gap = 0; } else { gap++; }
    }
    next += batch.length;
  }
  return found.slice(0, Math.max(lastUsed, 0) + 1);
}

async function ensureHD(network) {
  let list = await getHD(network.chainId);
  if (list.length === 0) {
    const { restored } = await store.get("restored");
    list = restored ? await discover(network) : await derive(network.chainId, 0, 1);
    await setHD(network.chainId, list);
  }
  const { selected } = await store.get("selected");
  const all = await allAccounts(network);
  if (!all.some((a) => a.address === selected)) await store.set({ selected: all[0]?.address });
  return list;
}

function refOf(acc) {
  return acc.type === "imported"
    ? { type: "imported", address: acc.address }
    : { type: "hd", alg: acc.alg, index: acc.index };
}

async function findAccount(network, address) {
  const all = await allAccounts(network);
  const { selected } = await store.get("selected");
  const want = (address ?? selected ?? "").toLowerCase();
  const acc = all.find((a) => a.address.toLowerCase() === want);
  if (!acc) throw new Error("未知账户");
  return acc;
}

// ---------------------------------------------------------------- actions --

async function vaultOrThrow() {
  const { vault } = await store.get("vault");
  if (!vault) throw new Error("尚未创建钱包");
  return vault;
}

const actions = {
  async getState() {
    const { vault, selected } = await store.get("vault", "selected");
    const network = await getNetwork();
    return {
      hasVault: !!vault,
      unlocked: vault ? await isUnlocked() : false,
      network,
      networks: await getNetworks(),
      accounts: await allAccounts(network),
      selected: selected ?? null,
    };
  },

  async generateMnemonic({ words = 24 }) { return core("generateMnemonic", { words }); },

  // createVault({mnemonic, passphrase, password, restore}) — restore=true runs account discovery.
  async createVault({ mnemonic, passphrase = "", password, kdf, restore = false }) {
    const { vault: existing } = await store.get("vault");
    if (existing) throw new Error("已存在钱包，请先删除");
    const check = await core("validateMnemonic", { mnemonic });
    if (!check.valid) throw new Error("助记词无效：" + check.reason);
    if (!password || password.length < 8) throw new Error("密码至少 8 个字符");
    const vault = await core("createVault", { mnemonic, passphrase, password, kdf });
    await store.set({ vault, restored: !!restore, accounts: {}, imported: [], selected: null });
    return actions.unlock({ password });
  },

  async unlock({ password }) {
    const vault = await vaultOrThrow();
    await core("unlock", { vault, password });
    const unlockMs = lastCoreMs;
    touch();
    const network = await getNetwork();
    let discovered = null;
    if (network.chainId) {
      const before = (await getHD(network.chainId)).length;
      const list = await ensureHD(network);
      if (before === 0) discovered = list.length;
    }
    return { unlockMs, discovered };
  },

  async lock() { await lock(); return true; },

  // Remove the wallet from this browser (the user must have a backup).
  async resetWallet({ password }) {
    const vault = await vaultOrThrow();
    await core("revealMnemonic", { vault, password }); // proves the password
    await lock();
    await chrome.storage.local.remove(["vault", "restored", "accounts", "imported", "selected", "permissions"]);
    return true;
  },

  async revealMnemonic({ password }) {
    touch();
    return core("revealMnemonic", { vault: await vaultOrThrow(), password });
  },

  // ---- networks ----

  async addNetwork({ name, rpcUrl }) {
    const url = new URL(rpcUrl);
    const local = url.hostname === "127.0.0.1" || url.hostname === "localhost";
    if (url.protocol !== "https:" && !local) throw new Error("非本机节点必须使用 HTTPS");
    const h = await handshake(url.href);
    const networks = await getNetworks();
    const existing = networks.find((n) => n.chainId === h.chainId && n.genesisHash === h.genesisHash && n.rpcUrl === url.href);
    if (existing) return actions.switchNetwork({ id: existing.id });
    // Re-use an entry that was never connected (e.g. the default) with the same URL.
    let net = networks.find((n) => n.rpcUrl === url.href && !n.chainId);
    if (!net) { net = { id: crypto.randomUUID() }; networks.push(net); }
    Object.assign(net, { name: name || `Chain ${h.chainId}`, rpcUrl: url.href, ...h });
    await store.set({ networks, networkId: net.id });
    if (await isUnlocked()) await ensureHD(net);
    return net;
  },

  async switchNetwork({ id }) {
    const networks = await getNetworks();
    const net = networks.find((n) => n.id === id);
    if (!net) throw new Error("未知网络");
    if (net.chainId) await verifyNetwork(net);
    await store.set({ networkId: id });
    if (net.chainId && await isUnlocked()) await ensureHD(net);
    return net;
  },

  async removeNetwork({ id }) {
    let networks = await getNetworks();
    if (networks.length <= 1) throw new Error("至少保留一个网络");
    networks = networks.filter((n) => n.id !== id);
    const { networkId } = await store.get("networkId");
    await store.set({ networks, networkId: networkId === id ? networks[0].id : networkId });
    return true;
  },

  // ---- accounts ----

  async addAccount() {
    await requireUnlocked();
    const network = await getNetwork();
    if (!network.chainId) throw new Error("请先连接网络");
    const list = await getHD(network.chainId);
    const next = list.length ? Math.max(...list.map((a) => a.index)) + 1 : 0;
    const [acc] = await derive(network.chainId, next, 1);
    list.push(acc);
    await setHD(network.chainId, list);
    await store.set({ selected: acc.address });
    touch();
    return acc;
  },

  async rediscover() {
    await requireUnlocked();
    const network = await getNetwork();
    if (!network.chainId) throw new Error("请先连接网络");
    const found = await discover(network);
    const list = await getHD(network.chainId);
    for (const a of found) if (!list.some((b) => b.index === a.index)) list.push(a);
    list.sort((a, b) => a.index - b.index);
    await setHD(network.chainId, list);
    touch();
    return list;
  },

  async selectAccount({ address }) {
    const network = await getNetwork();
    const acc = await findAccount(network, address);
    await store.set({ selected: acc.address });
    return acc;
  },

  async importKeystore({ keystore, keystorePassword, password }) {
    await requireUnlocked();
    const r = await core("importKeystore", { vault: await vaultOrThrow(), password, keystore, keystorePassword });
    const imported = await getImported();
    imported.push(r.account);
    await store.set({ vault: r.vault, imported, selected: r.account.address });
    touch();
    return r.account;
  },

  async removeImported({ address, password }) {
    await requireUnlocked();
    const r = await core("removeImported", { vault: await vaultOrThrow(), password, address });
    const imported = (await getImported()).filter((a) => a.address.toLowerCase() !== address.toLowerCase());
    await store.set({ vault: r.vault, imported });
    return true;
  },

  async exportKeystore({ address, password, exportPassword }) {
    await requireUnlocked();
    const network = await getNetwork();
    const acc = await findAccount(network, address);
    touch();
    return core("exportKeystore", {
      vault: await vaultOrThrow(), password, chainId: network.chainId ?? 0, account: refOf(acc), exportPassword,
    });
  },

  // ---- chain ----

  async getBalance({ address }) {
    return BigInt(await rpc("eth_getBalance", [address, "latest"])).toString();
  },

  // sendTransaction({to, value, data?, from?}) -> {hash, signMs, size, from}
  async sendTransaction({ to, value = "0", data = "0x", from }) {
    await requireUnlocked();
    const network = await getNetwork();
    await verifyNetwork(network);
    const acc = await findAccount(network, from);
    const valueHex = "0x" + BigInt(value).toString(16);
    const [nonce, gasPrice, est] = await Promise.all([
      rpc("eth_getTransactionCount", [acc.address, "pending"]),
      rpc("eth_gasPrice"),
      rpc("eth_estimateGas", [{ from: acc.address, to, value: valueHex, data }]),
    ]);
    const gas = BigInt(est) + BigInt(est) / 5n; // 20% headroom, same as sdk/js PQWallet
    const tx = { chainId: String(network.chainId), nonce, gasPrice, gas: "0x" + gas.toString(16), to, value: valueHex, data };
    const signed = await core("signTransaction", { account: refOf(acc), from: acc.address, tx });
    const signMs = lastCoreMs;
    touch();
    const hash = await rpc("eth_sendRawTransaction", [signed.raw]);
    if (hash.toLowerCase() !== signed.hash.toLowerCase()) throw new Error("节点返回的交易哈希与本地不一致");
    return { hash, signMs, size: signed.size, from: acc.address };
  },

  async getReceipt({ hash }) { return rpc("eth_getTransactionReceipt", [hash]); },

  async coreInfo() { return core("ping"); },
};

// ------------------------------------------------------------ DApp bridge --

const dapp = installDapp({
  store, core, rpc, getNetwork, getNetworks, allAccounts, findAccount, refOf, isUnlocked, verifyNetwork,
  unlock: (password) => actions.unlock({ password }),
  switchNetwork: (id) => actions.switchNetwork({ id }),
  addNetwork: (name, rpcUrl) => actions.addNetwork({ name, rpcUrl }),
});
Object.assign(actions, dapp.confirmActions);

// Actions after which connected sites may see different accounts or chain.
const STATE_CHANGING = new Set(["unlock", "lock", "createVault", "resetWallet", "selectAccount", "addAccount",
  "switchNetwork", "addNetwork", "removeNetwork", "importKeystore", "removeImported"]);

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target !== "background") return false;
  // Only our own extension pages may call these actions.
  if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL(""))) {
    sendResponse({ error: "forbidden" });
    return false;
  }
  const fn = actions[msg.type];
  if (!fn) { sendResponse({ error: "unknown action " + msg.type }); return false; }
  fn(msg.params ?? {}).then(
    (ok) => { sendResponse({ ok }); if (STATE_CHANGING.has(msg.type)) dapp.notifyAll(); },
    (err) => sendResponse({ error: String(err?.message ?? err) }),
  );
  return true;
});
