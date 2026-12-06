// DApp requests (EIP-1193) arriving from content scripts over a runtime Port.
//
// Every request that signs or changes state opens the extension's own
// confirmation window (confirm.html); the page never sees keys. Transactions
// are pre-signed while the user reads the confirmation: signing starts as soon
// as the request is known and the wallet is unlocked, and the result is thrown
// away if the user rejects.

import { normalizeResult } from "./ethcompat.js";

export const ERR = {
  rejected: (m = "用户拒绝了请求") => ({ code: 4001, message: m }),
  unauthorized: (m = "该网站尚未连接钱包") => ({ code: 4100, message: m }),
  unsupported: (m) => ({ code: 4200, message: m }),
  disconnected: (m = "钱包未连接到网络") => ({ code: 4900, message: m }),
  unknownChain: (m) => ({ code: 4902, message: m }),
  invalid: (m) => ({ code: -32602, message: m }),
  internal: (m) => ({ code: -32603, message: m }),
};

class RpcError extends Error {
  constructor(e) { super(e.message); this.code = e.code; this.data = e.data; }
}
const fail = (e) => { throw new RpcError(e); };

// Read-only methods forwarded to the node (responses normalized for ethers).
const READ = new Set([
  "eth_sendRawTransaction", // already signed elsewhere (e.g. pq_signTransaction); carries no secret
  "eth_blockNumber", "eth_getBalance", "eth_getTransactionCount", "eth_getCode", "eth_getStorageAt",
  "eth_call", "eth_estimateGas", "eth_getLogs", "eth_getBlockByNumber", "eth_getBlockByHash",
  "eth_getTransactionByHash", "eth_getTransactionReceipt", "eth_gasPrice", "pq_chainInfo",
]);
// ECDSA-only methods: there is no secp256k1 key and no ecrecover on PQ-Chain.
const ECDSA = new Set([
  "eth_sign", "personal_sign", "eth_signTypedData", "eth_signTypedData_v1", "eth_signTypedData_v3",
  "eth_signTypedData_v4", "eth_signTransaction", "eth_decrypt", "eth_getEncryptionPublicKey",
]);

const SELECTORS = {
  "0xa9059cbb": { name: "transfer(address,uint256)", token: true },
  "0x095ea7b3": { name: "approve(address,uint256)", token: true, approve: true },
  "0x23b872dd": { name: "transferFrom(address,address,uint256)", token: true },
};

const hexQ = (n) => "0x" + BigInt(n).toString(16);
const isAddr = (a) => typeof a === "string" && /^0x[0-9a-fA-F]{40}$/.test(a);

export function installDapp(w) {
  // w: helpers from background.js (store, core, rpc, getNetwork, ...)
  const ports = new Set();
  const pending = new Map(); // id -> request record
  let queue = Promise.resolve(); // one confirmation at a time (avoids nonce races)
  let nextId = 1;

  // ---------------------------------------------------------- permissions --

  async function getPerms() { return (await w.store.get("permissions")).permissions ?? {}; }
  async function setPerms(p) { await w.store.set({ permissions: p }); }

  // Accounts the origin may see: connected accounts that still exist, selected first.
  async function accountsFor(origin) {
    if (!(await w.isUnlocked())) return [];
    const perm = (await getPerms())[origin];
    if (!perm) return [];
    const network = await w.getNetwork();
    const all = (await w.allAccounts(network)).map((a) => a.address);
    const allowed = perm.accounts.filter((a) => all.some((b) => b.toLowerCase() === a.toLowerCase()));
    const { selected } = await w.store.get("selected");
    const i = allowed.findIndex((a) => a.toLowerCase() === (selected ?? "").toLowerCase());
    if (i > 0) allowed.unshift(...allowed.splice(i, 1));
    return allowed;
  }

  async function requireAccount(origin, from) {
    const accts = await accountsFor(origin);
    if (!accts.length) fail(ERR.unauthorized());
    const want = (from ?? accts[0]).toLowerCase();
    if (!accts.some((a) => a.toLowerCase() === want)) fail(ERR.unauthorized("该账户未授权给此网站"));
    return w.findAccount(await w.getNetwork(), want);
  }

  async function chainIdHex() {
    const n = await w.getNetwork();
    return n.chainId ? hexQ(n.chainId) : null;
  }

  // ---------------------------------------------------------------- events --

  const lastSent = new Map(); // port -> {accounts, chainId}
  async function notify(port) {
    const origin = port.sender.origin;
    const state = { accounts: await accountsFor(origin), chainId: await chainIdHex() };
    const prev = lastSent.get(port);
    lastSent.set(port, state);
    if (!prev) return;
    if (prev.chainId !== state.chainId) port.postMessage({ event: "chainChanged", data: state.chainId });
    if (JSON.stringify(prev.accounts) !== JSON.stringify(state.accounts)) {
      port.postMessage({ event: "accountsChanged", data: state.accounts });
    }
  }
  async function notifyAll() { for (const p of ports) notify(p).catch(() => {}); }

  // ------------------------------------------------------ confirmation flow --

  function openConfirm(rec) {
    return new Promise((resolve, reject) => {
      rec.resolve = resolve;
      rec.reject = reject;
      pending.set(rec.id, rec);
      chrome.windows.create({ url: `confirm.html?id=${rec.id}`, type: "popup", width: 420, height: 680, focused: true })
        .then((win) => { rec.windowId = win.id; }, (e) => { pending.delete(rec.id); reject(new RpcError(ERR.internal(e.message))); });
    });
  }

  // Serialize confirmations; each request waits for the previous one.
  function confirm(rec) {
    const run = queue.then(() => openConfirm(rec));
    queue = run.catch(() => {});
    return run;
  }

  function settle(rec, ok, value) {
    if (!pending.has(rec.id)) return;
    pending.delete(rec.id);
    if (rec.windowId != null) chrome.windows.remove(rec.windowId).catch(() => {});
    ok ? rec.resolve(value) : rec.reject(value instanceof RpcError ? value : new RpcError(value));
  }

  chrome.windows.onRemoved.addListener((windowId) => {
    for (const rec of pending.values()) {
      if (rec.windowId === windowId) { rec.windowId = null; settle(rec, false, ERR.rejected()); }
    }
  });

  // Build the transaction and, if unlocked, start signing immediately (pre-sign).
  async function prepareTx(rec) {
    const network = await w.getNetwork();
    const t = rec.txIn;
    const value = hexQ(t.value ?? 0);
    const data = t.data ?? t.input ?? "0x";
    const to = t.to || null;
    const [nonce, nodeGasPrice] = await Promise.all([
      w.rpc("eth_getTransactionCount", [rec.account.address, "pending"]),
      w.rpc("eth_gasPrice"),
    ]);
    let gas = t.gas ?? t.gasLimit;
    if (gas == null) {
      const est = BigInt(await w.rpc("eth_estimateGas", [{ from: rec.account.address, to: to ?? undefined, value, data }]));
      gas = est + est / 5n;
    }
    const gasPrice = t.gasPrice != null && BigInt(t.gasPrice) > BigInt(nodeGasPrice) ? BigInt(t.gasPrice) : BigInt(nodeGasPrice);
    rec.tx = {
      chainId: String(network.chainId), nonce, gasPrice: hexQ(gasPrice), gas: hexQ(gas),
      to: to ?? "", value, data,
    };
    rec.view.tx = describeTx(rec.tx, rec.account.address);
    startPresign(rec);
  }

  function startPresign(rec) {
    if (rec.presign || !rec.tx) return;
    rec.signState = "signing";
    rec.signStart = Date.now();
    rec.presign = w.isUnlocked().then((u) => {
      if (!u) { rec.presign = null; rec.signState = "locked"; return null; }
      return w.core("signTransaction", { account: w.refOf(rec.account), from: rec.account.address, tx: rec.tx });
    }).then((signed) => {
      if (signed) { rec.signState = "done"; rec.signMs = Date.now() - rec.signStart; }
      return signed;
    }, (e) => { rec.signState = "error"; rec.signError = e.message; throw e; });
    rec.presign.catch(() => {});
  }

  function describeTx(tx, from) {
    const fee = BigInt(tx.gas) * BigInt(tx.gasPrice);
    const v = { from, to: tx.to || null, value: BigInt(tx.value).toString(), gas: BigInt(tx.gas).toString(),
      gasPrice: BigInt(tx.gasPrice).toString(), maxFee: fee.toString(), nonce: Number(BigInt(tx.nonce)),
      dataBytes: (tx.data.length - 2) / 2, create: !tx.to };
    if (tx.data && tx.data.length >= 10) {
      const sel = tx.data.slice(0, 10).toLowerCase();
      const known = SELECTORS[sel];
      v.selector = sel;
      if (known) {
        v.call = known.name;
        if (known.token && tx.data.length >= 10 + 128) {
          const arg1 = "0x" + tx.data.slice(10 + 24, 10 + 64);
          const amount = BigInt("0x" + tx.data.slice(10 + 64, 10 + 128));
          v.tokenArgs = { address: arg1, amount: amount.toString() };
          if (known.approve && amount >= (1n << 255n)) v.warning = "无限额度授权：该合约可以转走你在此代币上的全部余额";
        }
      } else {
        v.warning = "调用未知合约方法，钱包无法解析其含义";
      }
    }
    return v;
  }

  // Actions the confirmation page calls (through background's action table).
  const confirmActions = {
    async getPending({ id }) {
      const rec = pending.get(Number(id));
      if (!rec) throw new Error("请求已结束");
      const unlocked = await w.isUnlocked();
      if (unlocked && rec.kind === "connect") {
        rec.view.accounts = await w.allAccounts(await w.getNetwork());
        rec.view.selected = (await w.store.get("selected")).selected;
      }
      return { id: rec.id, kind: rec.kind, origin: rec.origin, unlocked, view: rec.view,
        sign: { state: rec.signState ?? null, ms: rec.signMs ?? null, error: rec.signError ?? null } };
    },

    async unlockPending({ id, password }) {
      const rec = pending.get(Number(id));
      if (!rec) throw new Error("请求已结束");
      await w.unlock(password);
      if (rec.kind === "tx" || rec.kind === "signTx") {
        rec.account = await requireAccount(rec.origin, rec.from);
        if (!rec.tx) await prepareTx(rec); else { rec.presign = null; startPresign(rec); }
      }
      notifyAll();
      return true;
    },

    async resolvePending({ id, approve, account }) {
      const rec = pending.get(Number(id));
      if (!rec) throw new Error("请求已结束");
      if (!approve) { settle(rec, false, ERR.rejected()); return true; }
      rec.approvedAt = Date.now();
      try {
        const value = await rec.onApprove({ account });
        settle(rec, true, value);
      } catch (e) {
        settle(rec, false, e instanceof RpcError ? e : ERR.internal(e.message));
      }
      return true;
    },

    async lastPresign() { return lastPresign; },

    async connectedSites() {
      const perms = await getPerms();
      return Object.entries(perms).map(([origin, p]) => ({ origin, accounts: p.accounts }));
    },

    async disconnectSite({ origin }) {
      const perms = await getPerms();
      delete perms[origin];
      await setPerms(perms);
      notifyAll();
      return true;
    },
  };

  let lastPresign = null;

  // --------------------------------------------------------------- methods --

  async function handle(origin, method, params = []) {
    if (!Array.isArray(params)) params = [params];
    if (ECDSA.has(method)) fail(ERR.unsupported(`${method} 需要 ECDSA，PQ-Chain 没有 ECDSA 账户；请改用 pq_signMessage`));

    switch (method) {
      case "eth_chainId": {
        const c = await chainIdHex();
        if (!c) fail(ERR.disconnected());
        return c;
      }
      case "net_version": {
        const n = await w.getNetwork();
        if (!n.chainId) fail(ERR.disconnected());
        return String(n.chainId);
      }
      case "eth_accounts":
        return accountsFor(origin);

      case "eth_requestAccounts": {
        const have = await accountsFor(origin);
        if (have.length) return have;
        if (!(await w.store.get("vault")).vault) fail(ERR.unauthorized("尚未创建钱包"));
        return confirm({
          id: nextId++, kind: "connect", origin, view: {},
          onApprove: async ({ account }) => {
            const network = await w.getNetwork();
            const acc = await w.findAccount(network, account);
            const perms = await getPerms();
            perms[origin] = { accounts: [acc.address], since: Date.now() };
            await setPerms(perms);
            await w.store.set({ selected: acc.address });
            notifyAll();
            return accountsFor(origin);
          },
        });
      }

      case "wallet_requestPermissions":
        await handle(origin, "eth_requestAccounts");
        return [{ parentCapability: "eth_accounts" }];
      case "wallet_getPermissions":
        return (await accountsFor(origin)).length ? [{ parentCapability: "eth_accounts" }] : [];
      case "wallet_revokePermissions":
        await confirmActions.disconnectSite({ origin });
        return null;

      case "eth_sendTransaction":
      case "pq_signTransaction": {
        const t = params[0];
        if (!t || typeof t !== "object") fail(ERR.invalid("缺少交易参数"));
        if (t.to != null && t.to !== "" && !isAddr(t.to)) fail(ERR.invalid("to 地址格式不正确"));
        const network = await w.getNetwork();
        if (!network.chainId) fail(ERR.disconnected());
        if (t.chainId != null && Number(BigInt(t.chainId)) !== network.chainId) {
          fail(ERR.invalid(`交易的 chainId ${Number(BigInt(t.chainId))} 与钱包当前网络 ${network.chainId} 不符`));
        }
        const unlocked = await w.isUnlocked();
        let account = null;
        if (unlocked) account = await requireAccount(origin, t.from);
        else if (!(await getPerms())[origin]) fail(ERR.unauthorized());
        const broadcast = method === "eth_sendTransaction";
        const rec = { id: nextId++, kind: broadcast ? "tx" : "signTx", origin, txIn: t, from: t.from, account,
          view: { network: { name: network.name, chainId: network.chainId } } };
        if (unlocked) await prepareTx(rec);
        rec.onApprove = async () => {
          if (!rec.tx || !rec.presign) fail(ERR.internal("钱包仍处于锁定状态"));
          await w.verifyNetwork(await w.getNetwork());
          const signed = await rec.presign;
          lastPresign = { signMs: rec.signMs, waitedAfterApproveMs: Math.max(0, rec.signStart + rec.signMs - rec.approvedAt),
            approveToSignedMs: Date.now() - rec.approvedAt };
          if (!broadcast) return { raw: signed.raw, hash: signed.hash, size: signed.size };
          const hash = await w.rpc("eth_sendRawTransaction", [signed.raw]);
          if (hash.toLowerCase() !== signed.hash.toLowerCase()) fail(ERR.internal("节点返回的交易哈希与本地不一致"));
          return hash;
        };
        return confirm(rec);
      }

      case "pq_signMessage": {
        // pq_signMessage(message: string, address?) signs UTF-8 text.
        // pq_signMessage({message, kind: "text"|"hash", address?}) — kind "hash" signs 32 raw bytes.
        let message, kind = "text", from;
        if (typeof params[0] === "string") { message = params[0]; from = params[1]; }
        else if (params[0] && typeof params[0] === "object") { ({ message, kind = "text", address: from } = params[0]); }
        if (typeof message !== "string") fail(ERR.invalid("message 必须是字符串"));
        if (kind === "hash" && !/^0x[0-9a-fA-F]{64}$/.test(message)) fail(ERR.invalid("hash 必须是 32 字节十六进制"));
        if (kind !== "text" && kind !== "hash") fail(ERR.invalid("kind 只能是 text 或 hash"));
        if (message.length > 64 * 1024) fail(ERR.invalid("消息过长"));
        if (!(await w.isUnlocked())) { if (!(await getPerms())[origin]) fail(ERR.unauthorized()); }
        else await requireAccount(origin, from);
        const network = await w.getNetwork();
        return confirm({
          id: nextId++, kind: "message", origin, view: { message, msgKind: kind, from: from ?? null },
          onApprove: async () => {
            const acc = await requireAccount(origin, from);
            return w.core("signMessage", { chainId: network.chainId ?? 0, account: w.refOf(acc), kind, message });
          },
        });
      }

      case "pq_getPublicKey": {
        const acc = await requireAccount(origin, params[0]);
        return { address: acc.address, alg: acc.alg, algName: acc.algName, publicKey: acc.publicKey };
      }

      case "pq_getCapabilities":
        return {
          wallet: "PQ Wallet", version: chrome.runtime.getManifest().version,
          algorithms: ["SLH-DSA-SHAKE-128s"], defaultAlgorithm: "SLH-DSA-SHAKE-128s",
          accountTypes: ["hd", "imported"], messageContext: "PQCHAIN/EVM/v1",
          messagePrefix: "\u0019PQ-Chain Signed Message:\n",
          lastSignMs: lastPresign?.signMs ?? null,
          methods: ["eth_requestAccounts", "eth_accounts", "eth_chainId", "eth_sendTransaction", "pq_signTransaction",
            "pq_signMessage", "pq_getPublicKey", "pq_getCapabilities", "wallet_switchEthereumChain", "wallet_addEthereumChain"],
        };

      case "wallet_switchEthereumChain": {
        const want = Number(BigInt(params[0]?.chainId ?? NaN));
        const cur = await w.getNetwork();
        if (cur.chainId === want) return null;
        const target = (await w.getNetworks()).find((n) => n.chainId === want);
        if (!target) fail(ERR.unknownChain(`钱包中没有 chainId ${want} 的网络`));
        return confirm({
          id: nextId++, kind: "switch", origin, view: { from: cur.name, to: target.name, chainId: want },
          onApprove: async () => { await w.switchNetwork(target.id); notifyAll(); return null; },
        });
      }

      case "wallet_addEthereumChain": {
        const p = params[0] ?? {};
        const want = Number(BigInt(p.chainId ?? NaN));
        const rpcUrl = p.rpcUrls?.[0];
        if (!Number.isSafeInteger(want) || !rpcUrl) fail(ERR.invalid("需要 chainId 和 rpcUrls"));
        const existing = (await w.getNetworks()).find((n) => n.chainId === want);
        if (existing) return handle(origin, "wallet_switchEthereumChain", [{ chainId: hexQ(want) }]);
        return confirm({
          id: nextId++, kind: "addChain", origin, view: { name: p.chainName ?? `Chain ${want}`, chainId: want, rpcUrl },
          onApprove: async () => {
            const net = await w.addNetwork(p.chainName, rpcUrl);
            if (net.chainId !== want) fail(ERR.invalid(`节点实际 chainId 为 ${net.chainId}，与请求的 ${want} 不符`));
            notifyAll();
            return null;
          },
        });
      }

      default:
        if (READ.has(method)) {
          const n = await w.getNetwork();
          if (!n.chainId) fail(ERR.disconnected());
          return normalizeResult(method, await w.rpc(method, params));
        }
        fail(ERR.unsupported(`不支持的方法 ${method}`));
    }
  }

  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== "pqwallet-dapp") return;
    // Only top-level http(s) pages of other origins; never our own pages.
    const origin = port.sender?.origin;
    if (!origin || !/^https?:\/\//.test(origin) || port.sender.id !== chrome.runtime.id) { port.disconnect(); return; }
    ports.add(port);
    notify(port).catch(() => {});
    port.onDisconnect.addListener(() => { ports.delete(port); lastSent.delete(port); });
    port.onMessage.addListener(async (msg) => {
      if (!msg || typeof msg.id !== "number" || typeof msg.method !== "string") return;
      try {
        const result = await handle(origin, msg.method, msg.params);
        port.postMessage({ id: msg.id, result: result === undefined ? null : result });
      } catch (e) {
        const err = e instanceof RpcError ? { code: e.code, message: e.message, data: e.data }
          : { code: -32603, message: String(e?.message ?? e) };
        try { port.postMessage({ id: msg.id, error: err }); } catch { /* page went away */ }
      }
    });
  });

  return { confirmActions, notifyAll };
}
