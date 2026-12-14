import { installDapp } from "./lib/dapp.js";
import { parseRpcUrl } from "./lib/rpcurl.js";
import { t, ready as i18nReady } from "./lib/i18n.js";
import { SEL, encodeBalanceOf, encodeTransfer, decodeUint, decodeString } from "./lib/erc20.js";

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
// Accounts of an offline QR signer, per chain: { [chainId]: [Account & {type: "qr"}] }
async function getQR(chainId) {
  const { qrAccounts } = await store.get("qrAccounts");
  return (qrAccounts ?? {})[chainId] ?? [];
}
async function allAccounts(network) {
  const hd = network.chainId ? await getHD(network.chainId) : [];
  const qr = network.chainId ? await getQR(network.chainId) : [];
  return [...hd, ...(await getImported()), ...qr];
}

// ----------------------------------------------------------- signing core --
//
// The signing Worker needs a long-lived DOM context ("signing host"):
//   Chrome:  an offscreen document (reason WORKERS) owns the Worker, because a
//            service worker is stopped when idle and cannot host it reliably.
//   Firefox: there is no offscreen API; the MV3 background is an event page
//            (a DOM document) and owns the Worker directly.

const HAS_OFFSCREEN = typeof chrome.offscreen?.createDocument === "function";

let creating = null;
let directWorker = null; // Firefox
let directPending = new Map();
let directNext = 1;
// Firefox suspends an idle event page after ~30 s, which would kill the Worker
// and lock the wallet. While the signing Worker exists, a cheap extension API
// call every 20 s resets the idle timer; the 15-minute auto-lock alarm still
// applies, and closeSigner() stops the keep-alive.
let keepAlive = null;

async function hasSigner() {
  if (!HAS_OFFSCREEN) return directWorker !== null;
  return (await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] })).length > 0;
}
async function ensureSigner() {
  if (!HAS_OFFSCREEN) {
    if (!directWorker) {
      directWorker = new Worker("worker.js");
      keepAlive = setInterval(() => chrome.runtime.getPlatformInfo().catch(() => {}), 20_000);
      directWorker.onmessage = (e) => {
        const p = directPending.get(e.data.id);
        if (p) { directPending.delete(e.data.id); p(e.data.result); }
      };
    }
    return;
  }
  if (await hasSigner()) return;
  creating ??= chrome.offscreen.createDocument({
    url: "offscreen.html",
    reasons: ["WORKERS"],
    justification: "Runs the SLH-DSA signing core in a dedicated Web Worker.",
  }).finally(() => { creating = null; });
  await creating;
}
async function closeSigner() {
  if (!HAS_OFFSCREEN) {
    directWorker?.terminate(); // drops the Worker and its memory
    directWorker = null;
    clearInterval(keepAlive);
    keepAlive = null;
    for (const p of directPending.values()) p({ error: "signer closed" });
    directPending = new Map();
    return;
  }
  if (await hasSigner()) await chrome.offscreen.closeDocument();
}

let lastCoreMs = 0;
// core(method, params) -> result; throws on {error}
async function core(method, params = {}) {
  await ensureSigner();
  let r;
  if (HAS_OFFSCREEN) {
    r = await chrome.runtime.sendMessage({ target: "offscreen", method, params });
  } else {
    const id = directNext++;
    r = await new Promise((resolve) => { directPending.set(id, resolve); directWorker.postMessage({ id, method, params }); });
  }
  if (!r) throw new Error("signer unavailable");
  if ("error" in r) throw new Error(r.error);
  lastCoreMs = r.ms;
  return r.ok;
}

async function isUnlocked() {
  if (!(await hasSigner())) return false; // no worker, no secrets
  return (await core("status")).unlocked;
}
async function requireUnlocked() {
  if (!(await isUnlocked())) throw new Error(t("钱包已锁定"));
}

function touch() { chrome.alarms.create("autolock", { delayInMinutes: AUTO_LOCK_MINUTES }); }

async function lock() {
  try { if (await hasSigner()) await core("lock"); } catch { /* worker gone is locked too */ }
  await closeSigner(); // drops the Worker and its memory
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
  if (chainId !== ethChainId) throw new Error(t("节点返回的 chainId 不一致"));
  if (!info.supportedAlgs?.includes("SLH-DSA-SHAKE-128s")) throw new Error(t("节点不接受 SLH-DSA-SHAKE-128s"));
  const genesis = await rpc("eth_getBlockByNumber", ["0x0", false], url);
  if (!genesis?.hash) throw new Error(t("无法读取创世区块"));
  return { chainId, genesisHash: genesis.hash, blockPeriod: info.blockPeriod, minGasPrice: info.minGasPrice };
}

// Re-check that the current network is still the chain we recorded.
async function verifyNetwork(network) {
  if (!network.chainId) throw new Error(t("请先连接网络"));
  const h = await handshake(network.rpcUrl);
  if (h.chainId !== network.chainId) throw new Error(t("节点 chainId 变为 {0}，与记录的 {1} 不符", h.chainId, network.chainId));
  if (network.genesisHash && h.genesisHash !== network.genesisHash) {
    throw new Error(t("节点的创世区块与记录不符：可能连到了另一条链，已拒绝"));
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
  if (acc.type === "qr" || acc.type === "native") throw new Error(t("该账户的私钥不在本钱包中"));
  return acc.type === "imported"
    ? { type: "imported", address: acc.address }
    : { type: "hd", alg: acc.alg, index: acc.index };
}

async function findAccount(network, address) {
  const all = await allAccounts(network);
  const { selected } = await store.get("selected");
  const want = (address ?? selected ?? "").toLowerCase();
  const acc = all.find((a) => a.address.toLowerCase() === want);
  if (!acc) throw new Error(t("未知账户"));
  return acc;
}

// ----------------------------------------------------- native helper (M6) --
//
// pqwallet-host keeps its own encrypted vault outside the browser and signs
// the same request payloads as the offline QR signer. Every request it signs
// was approved in the confirmation window first.

const NATIVE_HOST = "org.wanchain.pqwallet";
let nativePort = null;
const nativePending = new Map();
let nativeNext = 1;

function nativeCall(method, params = {}, timeoutMs = 30000) {
  if (!nativePort) {
    nativePort = chrome.runtime.connectNative(NATIVE_HOST);
    nativePort.onMessage.addListener((m) => {
      const p = nativePending.get(m.id);
      if (p) { nativePending.delete(m.id); p.resolve(m); }
    });
    nativePort.onDisconnect.addListener(() => {
      const why = chrome.runtime.lastError?.message ?? t("本机签名助手已断开");
      for (const p of nativePending.values()) p.reject(new Error(why));
      nativePending.clear();
      nativePort = null;
    });
  }
  const id = nativeNext++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { nativePending.delete(id); reject(new Error(t("本机签名助手无响应"))); }, timeoutMs);
    nativePending.set(id, {
      resolve: (m) => { clearTimeout(timer); m.error ? reject(new Error(t("本机签名助手：{0}", m.error))) : resolve(m.ok); },
      reject: (e) => { clearTimeout(timer); reject(e); },
    });
    try { nativePort.postMessage({ id, method, ...params }); } catch (e) { clearTimeout(timer); nativePending.delete(id); reject(e); }
  });
}

// ---------------------------------------------------------------- actions --

async function vaultOrThrow() {
  const { vault } = await store.get("vault");
  if (!vault) throw new Error(t("尚未创建钱包"));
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
    if (existing) throw new Error(t("已存在钱包，请先删除"));
    const check = await core("validateMnemonic", { mnemonic });
    if (!check.valid) throw new Error(t("助记词无效：{0}", check.reason));
    if (!password || password.length < 8) throw new Error(t("密码至少 8 个字符"));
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
    await chrome.storage.local.remove(["vault", "restored", "accounts", "imported", "selected", "permissions", "qrAccounts"]);
    return true;
  },

  async revealMnemonic({ password }) {
    touch();
    return core("revealMnemonic", { vault: await vaultOrThrow(), password });
  },

  // ---- networks ----

  // addNetwork({name, rpcUrl, expectChainId?, fromSite?}). From a site
  // (wallet_addEthereumChain) the node must report expectChainId, a chainId the
  // wallet already has is refused (a site must not add a second RPC for the
  // user's chain), and the current network is not switched.
  async addNetwork({ name, rpcUrl, expectChainId = null, fromSite = false }) {
    const url = parseRpcUrl(rpcUrl);
    const h = await handshake(url.href);
    if (expectChainId != null && h.chainId !== expectChainId) {
      throw new Error(t("节点实际 chainId 为 {0}，与请求的 {1} 不符，未添加", h.chainId, expectChainId));
    }
    const networks = await getNetworks();
    if (fromSite && networks.some((n) => n.chainId === h.chainId)) {
      throw new Error(t("钱包中已有 chainId {0} 的网络，网站不能再添加一个", h.chainId));
    }
    const existing = networks.find((n) => n.chainId === h.chainId && n.genesisHash === h.genesisHash && n.rpcUrl === url.href);
    if (existing) return actions.switchNetwork({ id: existing.id });
    // Re-use an entry that was never connected (e.g. the default) with the same URL.
    let net = networks.find((n) => n.rpcUrl === url.href && !n.chainId);
    if (!net) { net = { id: crypto.randomUUID() }; networks.push(net); }
    Object.assign(net, { name: name || `Chain ${h.chainId}`, rpcUrl: url.href, ...h });
    if (fromSite) { await store.set({ networks }); return net; }
    await store.set({ networks, networkId: net.id });
    if (await isUnlocked()) await ensureHD(net);
    return net;
  },

  // connectNetwork({id}): first contact with a network that has no chainId
  // yet (the built-in local devnet): handshake and record chainId + genesis.
  async connectNetwork({ id }) {
    const networks = await getNetworks();
    const net = networks.find((n) => n.id === id);
    if (!net) throw new Error(t("未知网络"));
    if (net.chainId) return net;
    let h;
    try { h = await handshake(net.rpcUrl); }
    catch (e) { throw new Error(t("无法连接 {0}：{1}", net.rpcUrl, e.message)); }
    Object.assign(net, h);
    await store.set({ networks });
    const { networkId } = await store.get("networkId");
    if ((networkId ?? networks[0].id) === net.id && await isUnlocked()) await ensureHD(net);
    return net;
  },

  async switchNetwork({ id }) {
    const networks = await getNetworks();
    const net = networks.find((n) => n.id === id);
    if (!net) throw new Error(t("未知网络"));
    if (net.chainId) await verifyNetwork(net);
    await store.set({ networkId: id });
    if (!net.chainId) { try { return await actions.connectNetwork({ id }); } catch { /* shown as not connected, with a retry button */ } }
    if (net.chainId && await isUnlocked()) await ensureHD(net);
    return net;
  },

  async removeNetwork({ id }) {
    let networks = await getNetworks();
    if (networks.length <= 1) throw new Error(t("至少保留一个网络"));
    networks = networks.filter((n) => n.id !== id);
    const { networkId } = await store.get("networkId");
    await store.set({ networks, networkId: networkId === id ? networks[0].id : networkId });
    return true;
  },

  // ---- accounts ----

  async addAccount() {
    await requireUnlocked();
    const network = await getNetwork();
    if (!network.chainId) throw new Error(t("请先连接网络"));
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
    if (!network.chainId) throw new Error(t("请先连接网络"));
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
  // Opens the confirmation window (fee, nonce; pre-signed) like a DApp request.
  async sendTransaction({ to, value = "0", data = "0x", from }) {
    await requireUnlocked();
    const network = await getNetwork();
    await verifyNetwork(network);
    if (!/^0x[0-9a-fA-F]{40}$/.test(to ?? "")) throw new Error(t("收款地址格式不正确"));
    const acc = await findAccount(network, from);
    touch();
    return dapp.internalSend({ account: acc, to, value: "0x" + BigInt(value).toString(16), data });
  },

  // ---- ERC-20 tokens (per network; stored as tokens[chainId] = [{address, symbol, name, decimals}])

  // tokenInfo({address}): read name / symbol / decimals from the contract.
  async tokenInfo({ address }) {
    if (!/^0x[0-9a-fA-F]{40}$/.test(address ?? "")) throw new Error(t("代币合约地址格式不正确"));
    const network = await getNetwork();
    if (!network.chainId) throw new Error(t("请先连接网络"));
    const code = await rpc("eth_getCode", [address, "latest"]);
    if (!code || code === "0x") throw new Error(t("该地址上没有合约"));
    const call = (data) => rpc("eth_call", [{ to: address, data }, "latest"]);
    let symbol, decimals, name = "";
    try {
      symbol = decodeString(await call(SEL.symbol));
      decimals = Number(decodeUint(await call(SEL.decimals)));
      await call(encodeBalanceOf(address)); // must answer balanceOf
    } catch {
      throw new Error(t("该合约不是 ERC-20 代币（无法读取 symbol / decimals / balanceOf）"));
    }
    try { name = decodeString(await call(SEL.name)); } catch { /* name is optional */ }
    if (!symbol || symbol.length > 32 || !(decimals >= 0 && decimals <= 36)) throw new Error(t("代币的 symbol 或 decimals 不合理"));
    return { address: address.toLowerCase(), symbol, name, decimals, chainId: network.chainId };
  },

  async listTokens() {
    const network = await getNetwork();
    const { tokens } = await store.get("tokens");
    return (tokens ?? {})[network.chainId] ?? [];
  },

  async addToken({ address }) {
    const info = await actions.tokenInfo({ address });
    const { tokens } = await store.get("tokens");
    const all = tokens ?? {};
    const list = all[info.chainId] ?? [];
    if (list.some((x) => x.address === info.address)) throw new Error(t("该代币已在列表中"));
    list.push({ address: info.address, symbol: info.symbol, name: info.name, decimals: info.decimals });
    all[info.chainId] = list;
    await store.set({ tokens: all });
    return info;
  },

  async removeToken({ address }) {
    const network = await getNetwork();
    const { tokens } = await store.get("tokens");
    const all = tokens ?? {};
    all[network.chainId] = (all[network.chainId] ?? []).filter((x) => x.address !== String(address).toLowerCase());
    await store.set({ tokens: all });
    return true;
  },

  // tokenBalances({owner}) -> [{address, symbol, name, decimals, balance}] (balance null if unreadable)
  async tokenBalances({ owner }) {
    const list = await actions.listTokens();
    return Promise.all(list.map(async (tk) => {
      try { return { ...tk, balance: decodeUint(await rpc("eth_call", [{ to: tk.address, data: encodeBalanceOf(owner) }, "latest"])).toString() }; }
      catch { return { ...tk, balance: null }; }
    }));
  },

  // sendToken({token, to, amount, from}): amount in base units; opens the
  // confirmation window like sendTransaction.
  async sendToken({ token, to, amount, from }) {
    await requireUnlocked();
    const network = await getNetwork();
    await verifyNetwork(network);
    if (!/^0x[0-9a-fA-F]{40}$/.test(to ?? "")) throw new Error(t("收款地址格式不正确"));
    const tk = (await actions.listTokens()).find((x) => x.address === String(token).toLowerCase());
    if (!tk) throw new Error(t("未知代币"));
    if (!(BigInt(amount) > 0n)) throw new Error(t("金额必须大于 0"));
    const acc = await findAccount(network, from);
    touch();
    return dapp.internalSend({ account: acc, to: tk.address, value: "0x0", data: encodeTransfer(to, amount) });
  },

  async getReceipt({ hash }) { return rpc("eth_getTransactionReceipt", [hash]); },

  // ---- offline QR signer (M5) ----

  // Incremental UR decoding for scanned / pasted frames: urStart -> urPart...
  async urStart({ type }) { return core("urDecoderNew", { type }); },
  async urPart({ id, part }) { return core("urReceive", { id, part }); },

  // pairAirgap({payload}): accounts exported by the signer (ur:pq-accounts).
  async pairAirgap({ payload }) {
    await requireUnlocked();
    const r = await core("airgapParseAccounts", { payload });
    const { qrAccounts } = await store.get("qrAccounts");
    const all = qrAccounts ?? {};
    let added = 0;
    for (const a of r.accounts) {
      const list = all[a.chainId] ?? [];
      if (!list.some((b) => b.address === a.address)) {
        list.push({ ...a, type: "qr", fingerprint: r.fingerprint, device: r.device });
        added++;
      }
      list.sort((x, y) => x.index - y.index);
      all[a.chainId] = list;
    }
    await store.set({ qrAccounts: all });
    return { added, device: r.device, fingerprint: r.fingerprint, chains: [...new Set(r.accounts.map((a) => a.chainId))] };
  },

  // ---- native signing helper (M6) ----

  async nativeStatus() {
    try { return { available: true, ...(await nativeCall("hello", {}, 5000)) }; }
    catch (e) { return { available: false, error: e.message }; }
  },
  async nativeUnlock({ password }) { return nativeCall("unlock", { password }, 60000); },
  async nativeLock() { return nativeCall("lock"); },

  // pairNative({count}): accounts of the helper on the current network.
  async pairNative({ count = 3 }) {
    await requireUnlocked();
    const network = await getNetwork();
    if (!network.chainId) throw new Error(t("请先连接网络"));
    const r = await nativeCall("accounts", { chainId: network.chainId, from: 0, count }, 60000);
    const parsed = await core("airgapParseAccounts", { payload: r.payload });
    const { qrAccounts } = await store.get("qrAccounts");
    const all = qrAccounts ?? {};
    const list = all[network.chainId] ?? [];
    let added = 0;
    for (const a of parsed.accounts) {
      if (!list.some((b) => b.address === a.address)) {
        list.push({ ...a, type: "native", fingerprint: parsed.fingerprint, device: parsed.device });
        added++;
      }
    }
    all[network.chainId] = list;
    await store.set({ qrAccounts: all });
    return { added, fingerprint: parsed.fingerprint };
  },

  async removeQRAccount({ address }) {
    const { qrAccounts } = await store.get("qrAccounts");
    const all = qrAccounts ?? {};
    for (const k of Object.keys(all)) all[k] = all[k].filter((a) => a.address.toLowerCase() !== address.toLowerCase());
    await store.set({ qrAccounts: all });
    return true;
  },

  async coreInfo() { return core("ping"); },
};

// ------------------------------------------------------------ DApp bridge --

const dapp = installDapp({
  store, core, rpc, getNetwork, getNetworks, allAccounts, findAccount, refOf, isUnlocked, verifyNetwork,
  unlock: (password) => actions.unlock({ password }),
  nativeCall,
  switchNetwork: (id) => actions.switchNetwork({ id }),
  addNetwork: (name, rpcUrl, opts = {}) => actions.addNetwork({ name, rpcUrl, ...opts }),
});
Object.assign(actions, dapp.confirmActions);

// Actions after which connected sites may see different accounts or chain.
const STATE_CHANGING = new Set(["unlock", "connectNetwork", "lock", "createVault", "resetWallet", "selectAccount", "addAccount",
  "switchNetwork", "addNetwork", "removeNetwork", "importKeystore", "removeImported", "pairAirgap", "removeQRAccount", "pairNative"]);

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target !== "background") return false;
  // Only our own extension pages may call these actions.
  if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL(""))) {
    sendResponse({ error: "forbidden" });
    return false;
  }
  const fn = actions[msg.type];
  if (!fn) { sendResponse({ error: "unknown action " + msg.type }); return false; }
  i18nReady.then(() => fn(msg.params ?? {})).then(
    (ok) => { sendResponse({ ok }); if (STATE_CHANGING.has(msg.type)) dapp.notifyAll(); },
    (err) => sendResponse({ error: String(err?.message ?? err) }),
  );
  return true;
});
