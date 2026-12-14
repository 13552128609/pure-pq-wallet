// DApp requests (EIP-1193) arriving from content scripts over a runtime Port.
//
// Every request that signs or changes state opens the extension's own
// confirmation window (confirm.html); the page never sees keys. Transactions
// are pre-signed while the user reads the confirmation: signing starts as soon
// as the request is known and the wallet is unlocked, and the result is thrown
// away if the user rejects.

import { normalizeResult } from "./ethcompat.js";
import { t as tr, ready as i18nReady } from "./i18n.js";
import { formatUnits } from "./erc20.js";
import { decodeCall, formatValue } from "./abi.js";
import { BUILTIN_ABI } from "./abi_builtin.js";

export const ERR = {
  rejected: (m = tr("用户拒绝了请求")) => ({ code: 4001, message: m }),
  unauthorized: (m = tr("该网站尚未连接钱包")) => ({ code: 4100, message: m }),
  unsupported: (m) => ({ code: 4200, message: m }),
  disconnected: (m = tr("钱包未连接到网络")) => ({ code: 4900, message: m }),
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

// Known ERC-20 calls, decoded argument by argument for the confirmation window.
const SELECTORS = {
  "0xa9059cbb": { name: "transfer(address,uint256)", args: [["接收方", "address"], ["数量", "uint"]] },
  "0x095ea7b3": { name: "approve(address,uint256)", args: [["被授权方", "address"], ["额度", "uint"]], approve: true },
  "0x23b872dd": { name: "transferFrom(address,address,uint256)", args: [["转出方", "address"], ["接收方", "address"], ["数量", "uint"]] },
};
const HEX_DATA = /^0x([0-9a-fA-F]{2})*$/;
const MAX_GAS = 30_000_000n;          // block gas limit of PQ-Chain devnets
const MAX_PRICE_MULTIPLE = 100n;      // refuse gas prices above 100 × the chain's minimum
export const INTERNAL_ORIGIN = "PQ Wallet（本扩展）";

const hexQ = (n) => "0x" + BigInt(n).toString(16);
const isAddr = (a) => typeof a === "string" && /^0x[0-9a-fA-F]{40}$/.test(a);

export function installDapp(w) {
  // w: helpers from background.js (store, core, rpc, getNetwork, ...)
  const ports = new Set();
  const pending = new Map(); // id -> request record with an open window
  const busyOrigins = new Set(); // origins with a queued or open request
  const queuedByPort = new Map(); // port -> records not yet settled (for cancellation)
  // One confirmation at a time. Transactions are prepared (nonce, gas) inside the
  // queue, after the previous one was broadcast, so they never share a nonce.
  let queue = Promise.resolve();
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
    if (!accts.some((a) => a.toLowerCase() === want)) fail(ERR.unauthorized(tr("该账户未授权给此网站")));
    return w.findAccount(await w.getNetwork(), want);
  }

  async function chainIdHex() {
    const n = await w.getNetwork();
    return n.chainId ? hexQ(n.chainId) : null;
  }

  // ---------------------------------------------------------------- events --

  const lastSent = new Map(); // port -> {accounts, chainId}
  async function notify(port) {
    const origin = port.pqOrigin;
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

  // Serialize confirmations. A site may have only one request waiting; it is
  // dropped if the page goes away before its window opens.
  function confirm(rec) {
    if (rec.origin !== INTERNAL_ORIGIN && busyOrigins.has(rec.origin)) {
      fail({ code: -32002, message: tr("该网站已有一个等待确认的请求") });
    }
    busyOrigins.add(rec.origin);
    if (rec.port) { if (!queuedByPort.has(rec.port)) queuedByPort.set(rec.port, new Set()); queuedByPort.get(rec.port).add(rec); }
    const run = queue.then(async () => {
      if (rec.cancelled) fail(ERR.rejected(tr("网页已关闭，请求已取消")));
      if (rec.prepare) await rec.prepare();
      return openConfirm(rec);
    });
    queue = run.catch(() => {});
    return run.finally(() => { busyOrigins.delete(rec.origin); queuedByPort.get(rec.port)?.delete(rec); });
  }

  // keepWindow: the window shows the outcome itself (sent / failed) and the
  // user closes it.
  function settle(rec, ok, value, { keepWindow = false } = {}) {
    if (!pending.has(rec.id)) return;
    pending.delete(rec.id);
    if (rec.windowId != null && !keepWindow) chrome.windows.remove(rec.windowId).catch(() => {});
    ok ? rec.resolve(value) : rec.reject(value instanceof RpcError ? value : new RpcError(value));
  }

  // Closing the window rejects, unless the user already approved (the approved
  // action then completes and its real result is returned).
  chrome.windows.onRemoved.addListener((windowId) => {
    for (const rec of pending.values()) {
      if (rec.windowId === windowId) { rec.windowId = null; if (!rec.approving) settle(rec, false, ERR.rejected()); }
    }
  });

  // Build the transaction and, if unlocked, start signing immediately (pre-sign).
  async function prepareTx(rec) {
    const network = await w.getNetwork();
    const t = rec.txIn;
    const value = hexQ(t.value ?? 0);
    const data = (t.data ?? t.input ?? "0x").toLowerCase();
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
    // A malicious node could quote a price that turns the whole balance into fees.
    const minPrice = BigInt(network.minGasPrice ?? 0) || 10n ** 9n;
    if (gasPrice > minPrice * MAX_PRICE_MULTIPLE) {
      fail(ERR.invalid(tr("gas 价格 {0} wei 超过链最低价的 {1} 倍，已拒绝（节点可能异常）", gasPrice, MAX_PRICE_MULTIPLE)));
    }
    if (BigInt(gas) > MAX_GAS || BigInt(gas) < 21000n) fail(ERR.invalid(tr("gas 上限 {0} 不合理，已拒绝", BigInt(gas))));
    rec.tx = {
      chainId: String(network.chainId), nonce, gasPrice: hexQ(gasPrice), gas: hexQ(gas),
      to: to ?? "", value, data,
    };
    rec.view.tx = describeTx(rec.tx, rec.account.address);
    describeAbi(rec.view.tx, rec.tx);
    await describeToken(rec.view.tx, network.chainId);
    if (rec.account.type === "native") {
      // Native helper: the same request payload, signed by pqwallet-host; still pre-signed.
      const q = await w.core("airgapTxRequest", { account: rec.account, origin: rec.origin, tx: rec.tx });
      rec.signState = "signing";
      rec.signStart = Date.now();
      rec.presign = w.nativeCall("sign", { payload: q.payload }, 120000)
        .then((r) => w.core("airgapAssembleTx", { account: rec.account, tx: rec.tx, id: q.id, payload: r.payload }))
        .then((signed) => { rec.signState = "done"; rec.signMs = Date.now() - rec.signStart; return signed; },
          (e) => { rec.signState = "error"; rec.signError = e.message; throw e; });
      rec.presign.catch(() => {});
      return;
    }
    if (rec.account.type === "qr") {
      // Offline signer: show the request as an animated QR instead of signing here.
      const q = await w.core("airgapTxRequest", { account: rec.account, origin: rec.origin, tx: rec.tx });
      setQR(rec, q);
      return;
    }
    startPresign(rec);
  }

  function setQR(rec, q) {
    rec.qr = { id: q.id, parts: q.parts, decoder: null };
    rec.view.qrParts = q.parts;
    rec.view.qrDevice = rec.account?.device ?? null;
    rec.signState = "qr";
    rec.signStart = Date.now();
  }

  async function buildMsgQR(rec, acc) {
    if (acc.type !== "qr" || rec.qr) return;
    setQR(rec, await w.core("airgapMsgRequest", { account: acc, origin: rec.origin, msgKind: rec.view.msgKind, message: rec.view.message }));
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

  // Calls to the built-in contract methods (lib/abi_builtin.js: PQ-Chain's
  // contracts and common standards), matched by selector on any address:
  // method name, argument names and decoded values. transfer / approve /
  // transferFrom keep the SELECTORS reading above (token units, approve warning).
  function describeAbi(v, tx) {
    if (!v.to || !tx.data || tx.data.length < 10 || SELECTORS[v.selector]) return;
    const fn = BUILTIN_ABI[v.selector];
    if (!fn) return;
    v.call = fn.signature;
    let decoded;
    try { decoded = decodeCall(fn, tx.data); }
    catch (e) { v.warning = tr("调用数据与方法 {0} 不符，钱包无法解析：{1}", fn.signature, e.message); return; }
    v.args = decoded.map((a, i) => [tr("{0}（{1}）", a.name || "#" + i, a.type), formatValue(a.value)]);
    v.rawArgs = decoded.map((a) => ({ type: /^uint\d*$/.test(a.type) ? "uint" : a.type, value: typeof a.value === "bigint" ? a.value.toString() : a.value }));
    v.warning = null;
    if (fn.name === "setApprovalForAll" && decoded[1]?.value === true) v.warning = tr("全部授权：对方可以转走你在该合约上的全部 NFT");
    if (fn.name === "transferOwnership" || fn.name === "renounceOwnership") v.warning = tr("该调用会转移或放弃合约的管理权");
    if (fn.name === "multicall") v.warning = tr("批量调用：钱包无法逐个显示其中包含的操作");
  }

  // A call to a token the user added (Tokens list): name the token and show
  // amounts in its units instead of base units.
  async function describeToken(v, chainId) {
    if (!v.to || !v.args) return;
    const { tokens } = await w.store.get("tokens");
    const tk = ((tokens ?? {})[chainId] ?? []).find((x) => x.address === v.to.toLowerCase());
    if (!tk) return;
    v.token = { symbol: tk.symbol, address: tk.address };
    v.args = v.args.map(([label, val], i) => (v.rawArgs[i].type === "uint"
      ? [label, `${formatUnits(v.rawArgs[i].value, tk.decimals, tk.decimals)} ${tk.symbol}`] : [label, val]));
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
        const words = known.args.length;
        if (tx.data.length === 10 + 64 * words) {
          v.rawArgs = known.args.map(([, type], i) => {
            const word = tx.data.slice(10 + 64 * i, 10 + 64 * (i + 1));
            return { type, value: type === "address" ? "0x" + word.slice(24) : BigInt("0x" + word).toString() };
          });
          v.args = known.args.map(([label], i) => [label, v.rawArgs[i].type === "address" ? v.rawArgs[i].value : v.rawArgs[i].value + tr("（最小单位）")]);
          const last = BigInt("0x" + tx.data.slice(10 + 64 * (words - 1)));
          if (known.approve && last >= (1n << 255n)) v.warning = tr("无限额度授权：该合约可以转走你在此代币上的全部余额");
        } else {
          v.warning = tr("调用数据长度与该方法不符，钱包无法解析");
        }
      } else {
        v.warning = tr("调用未知合约方法，钱包无法解析其含义");
      }
    }
    return v;
  }

  // Actions the confirmation page calls (through background's action table).
  const confirmActions = {
    async getPending({ id }) {
      const rec = pending.get(Number(id));
      if (!rec) throw new Error(tr("请求已结束"));
      const unlocked = await w.isUnlocked();
      if (unlocked && rec.kind === "connect") {
        rec.view.accounts = await w.allAccounts(await w.getNetwork());
        rec.view.selected = (await w.store.get("selected")).selected;
      }
      return { id: rec.id, kind: rec.kind, origin: rec.origin, unlocked, view: rec.view,
        sign: { state: rec.signState ?? null, ms: rec.signMs ?? null, error: rec.signError ?? null, progress: rec.qr?.progress ?? null } };
    },

    async unlockPending({ id, password }) {
      const rec = pending.get(Number(id));
      if (!rec) throw new Error(tr("请求已结束"));
      await w.unlock(password);
      if (rec.kind === "tx" || rec.kind === "signTx") {
        rec.account = rec.origin === INTERNAL_ORIGIN ? rec.account : await requireAccount(rec.origin, rec.from);
        if (!rec.tx) await prepareTx(rec); else { rec.presign = null; startPresign(rec); }
      }
      if (rec.kind === "message") {
        const acc = await requireAccount(rec.origin, rec.view.from ?? undefined);
        rec.view.from = acc.address;
        rec.qrAccount = acc;
        await buildMsgQR(rec, acc);
      }
      notifyAll();
      return true;
    },

    async resolvePending({ id, approve, account }) {
      const rec = pending.get(Number(id));
      if (!rec) throw new Error(tr("请求已结束"));
      if (rec.approving) return true; // a second click while the first approval runs
      if (!approve) { settle(rec, false, ERR.rejected()); return true; }
      rec.approving = true;
      rec.approvedAt = Date.now();
      try {
        const value = await rec.onApprove({ account });
        settle(rec, true, value, { keepWindow: rec.kind === "tx" });
        // A broadcast transaction: tell the window, which then shows it as sent.
        if (rec.kind === "tx") {
          const hash = typeof value === "string" ? value : value?.hash;
          return { sent: true, hash, chainId: Number(rec.tx?.chainId), network: rec.view.network?.name };
        }
      } catch (e) {
        settle(rec, false, e instanceof RpcError ? e : ERR.internal(e.message), { keepWindow: true });
        throw e instanceof RpcError ? new Error(e.message) : e;
      }
      return true;
    },

    async lastPresign() { return lastPresign; },

    // qrSubmit({id, part}): one scanned or pasted frame of the signer's answer.
    async qrSubmit({ id, part }) {
      const rec = pending.get(Number(id));
      if (!rec || !rec.qr) throw new Error(tr("该请求不需要二维码签名"));
      if (rec.signState === "done") return { done: true };
      rec.qr.decoder ??= await w.core("urDecoderNew", { type: "pq-signature" });
      const r = await w.core("urReceive", { id: rec.qr.decoder, part });
      rec.qr.progress = [r.solved, r.total];
      if (!r.done) return { done: false, solved: r.solved, total: r.total };
      rec.qr.decoder = null;
      try {
        if (rec.kind === "message") {
          rec.qrResult = await w.core("airgapAssembleMsg", { account: rec.qrAccount, msgKind: rec.view.msgKind,
            message: rec.view.message, id: rec.qr.id, payload: r.payload });
        } else {
          // Verifies the signature against the transaction shown in the window.
          const signed = await w.core("airgapAssembleTx", { account: rec.account, tx: rec.tx, id: rec.qr.id, payload: r.payload });
          rec.presign = Promise.resolve(signed);
        }
      } catch (e) {
        rec.signState = "error";
        rec.signError = e.message;
        throw e;
      }
      rec.signState = "done";
      rec.signMs = Date.now() - rec.signStart;
      return { done: true };
    },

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

  // A transaction request from a site or from the popup (INTERNAL_ORIGIN).
  function txRequest({ origin, port = null, txIn, account, broadcast = true, network }) {
    const rec = { id: nextId++, kind: broadcast ? "tx" : "signTx", origin, port, txIn, from: txIn.from, account,
      view: { network: { name: network.name, chainId: network.chainId } } };
    if (account) rec.prepare = () => prepareTx(rec);
    rec.onApprove = async () => {
      if (!rec.tx) fail(ERR.internal(tr("钱包仍处于锁定状态")));
      if (!rec.presign) fail(ERR.internal(rec.qr ? tr("尚未收到二维码签名器的签名") : tr("钱包仍处于锁定状态")));
      // The transaction was signed for rec.tx.chainId: only broadcast to that chain.
      const cur = await w.getNetwork();
      if (cur.chainId !== Number(rec.tx.chainId)) fail(ERR.invalid(tr("确认期间网络已切换，交易未发送")));
      await w.verifyNetwork(cur);
      const signed = await rec.presign;
      lastPresign = { signMs: rec.signMs, waitedAfterApproveMs: Math.max(0, rec.signStart + rec.signMs - rec.approvedAt),
        approveToSignedMs: Date.now() - rec.approvedAt };
      if (!broadcast) return { raw: signed.raw, hash: signed.hash, size: signed.size };
      const hash = await w.rpc("eth_sendRawTransaction", [signed.raw]);
      if (hash.toLowerCase() !== signed.hash.toLowerCase()) fail(ERR.internal(tr("节点返回的交易哈希与本地不一致")));
      return broadcast && origin === INTERNAL_ORIGIN ? { hash, signMs: rec.signMs, size: signed.size, from: rec.account.address } : hash;
    };
    return confirm(rec);
  }

  // --------------------------------------------------------------- methods --

  async function handle(origin, method, params = [], port = null) {
    await i18nReady;
    if (!Array.isArray(params)) params = [params];
    if (ECDSA.has(method)) fail(ERR.unsupported(tr("{0} 需要 ECDSA，PQ-Chain 没有 ECDSA 账户；请改用 pq_signMessage", method)));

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
        if (!(await w.store.get("vault")).vault) fail(ERR.unauthorized(tr("尚未创建钱包")));
        return confirm({
          id: nextId++, kind: "connect", origin, port, view: {},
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
        if (!t || typeof t !== "object") fail(ERR.invalid(tr("缺少交易参数")));
        if (t.to != null && t.to !== "" && !isAddr(t.to)) fail(ERR.invalid(tr("to 地址格式不正确")));
        if (!HEX_DATA.test(t.data ?? t.input ?? "0x")) fail(ERR.invalid(tr("data 必须是以 0x 开头的十六进制字节串")));
        const network = await w.getNetwork();
        if (!network.chainId) fail(ERR.disconnected());
        if (t.chainId != null && Number(BigInt(t.chainId)) !== network.chainId) {
          fail(ERR.invalid(tr("交易的 chainId {0} 与钱包当前网络 {1} 不符", Number(BigInt(t.chainId)), network.chainId)));
        }
        const unlocked = await w.isUnlocked();
        let account = null;
        if (unlocked) account = await requireAccount(origin, t.from);
        else if (!(await getPerms())[origin]) fail(ERR.unauthorized());
        return txRequest({ origin, port, txIn: t, account, broadcast: method === "eth_sendTransaction", network });
      }


      case "pq_signMessage": {
        // pq_signMessage(message: string, address?) signs UTF-8 text.
        // pq_signMessage({message, kind: "text"|"hash", address?}) — kind "hash" signs 32 raw bytes.
        let message, kind = "text", from;
        if (typeof params[0] === "string") { message = params[0]; from = params[1]; }
        else if (params[0] && typeof params[0] === "object") { ({ message, kind = "text", address: from } = params[0]); }
        if (typeof message !== "string") fail(ERR.invalid(tr("message 必须是字符串")));
        if (kind === "hash" && !/^0x[0-9a-fA-F]{64}$/.test(message)) fail(ERR.invalid(tr("hash 必须是 32 字节十六进制")));
        if (kind !== "text" && kind !== "hash") fail(ERR.invalid(tr("kind 只能是 text 或 hash")));
        if (message.length > 64 * 1024) fail(ERR.invalid(tr("消息过长")));
        let signerAcc = null;
        if (!(await w.isUnlocked())) { if (!(await getPerms())[origin]) fail(ERR.unauthorized()); }
        else signerAcc = await requireAccount(origin, from);
        const signer = signerAcc?.address ?? null;
        const network = await w.getNetwork();
        const rec = {
          id: nextId++, kind: "message", origin, port,
          view: { message, msgKind: kind, from: signer ?? from ?? null, network: { name: network.name, chainId: network.chainId } },
          onApprove: async () => {
            const acc = await requireAccount(origin, rec.view.from ?? from);
            if (acc.type === "qr") {
              if (!rec.qrResult) fail(ERR.internal(tr("尚未收到二维码签名器的签名")));
              return rec.qrResult;
            }
            if (acc.type === "native") {
              const q = await w.core("airgapMsgRequest", { account: acc, origin, msgKind: kind, message });
              const r = await w.nativeCall("sign", { payload: q.payload }, 120000);
              return w.core("airgapAssembleMsg", { account: acc, msgKind: kind, message, id: q.id, payload: r.payload });
            }
            return w.core("signMessage", { chainId: network.chainId ?? 0, account: w.refOf(acc), kind, message });
          },
        };
        if (signerAcc?.type === "qr") { rec.qrAccount = signerAcc; rec.prepare = () => buildMsgQR(rec, signerAcc); }
        return confirm(rec);
      }

      case "pq_getPublicKey": {
        const acc = await requireAccount(origin, params[0]);
        return { address: acc.address, alg: acc.alg, algName: acc.algName, publicKey: acc.publicKey };
      }

      case "pq_getCapabilities":
        return {
          wallet: "PQ Wallet", version: chrome.runtime.getManifest().version,
          algorithms: ["SLH-DSA-SHAKE-128s"], defaultAlgorithm: "SLH-DSA-SHAKE-128s",
          accountTypes: ["hd", "imported"], messageContext: `PQCHAIN/EVM/v1/${(await w.getNetwork()).chainId ?? ""}`,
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
        if (!target) fail(ERR.unknownChain(tr("钱包中没有 chainId {0} 的网络", want)));
        return confirm({
          id: nextId++, kind: "switch", origin, port, view: { from: cur.name, to: target.name, chainId: want },
          onApprove: async () => { await w.switchNetwork(target.id); notifyAll(); return null; },
        });
      }

      case "wallet_addEthereumChain": {
        const p = params[0] ?? {};
        const want = Number(BigInt(p.chainId ?? NaN));
        const rpcUrl = p.rpcUrls?.[0];
        if (!Number.isSafeInteger(want) || !rpcUrl) fail(ERR.invalid(tr("需要 chainId 和 rpcUrls")));
        const existing = (await w.getNetworks()).find((n) => n.chainId === want);
        if (existing) return handle(origin, "wallet_switchEthereumChain", [{ chainId: hexQ(want) }]);
        return confirm({
          id: nextId++, kind: "addChain", origin, port, view: { name: p.chainName ?? `Chain ${want}`, chainId: want, rpcUrl },
          onApprove: async () => {
            // addNetwork checks the node's chainId against `want` before saving,
            // refuses a chainId the wallet already has, and does not switch.
            await w.addNetwork(p.chainName, rpcUrl, { expectChainId: want, fromSite: true });
            return null;
          },
        });
      }

      default:
        if (READ.has(method)) {
          // Only connected sites may use the wallet's node: otherwise any page
          // could reach a local node through the extension's host permission.
          if (!(await getPerms())[origin]) fail(ERR.unauthorized(tr("请先连接钱包")));
          const n = await w.getNetwork();
          if (!n.chainId) fail(ERR.disconnected());
          return normalizeResult(method, await w.rpc(method, params));
        }
        fail(ERR.unsupported(tr("不支持的方法 {0}", method)));
    }
  }

  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== "pqwallet-dapp") return;
    // Only top-level http(s) pages of other origins; never our own pages.
    // Firefox may omit sender.origin; the tab URL then gives the origin.
    let origin = port.sender?.origin;
    if (!origin && port.sender?.url) { try { origin = new URL(port.sender.url).origin; } catch { origin = null; } }
    if (!origin || !/^https?:\/\//.test(origin) || port.sender.id !== chrome.runtime.id) { port.disconnect(); return; }
    port.pqOrigin = origin;
    ports.add(port);
    notify(port).catch(() => {});
    port.onDisconnect.addListener(() => {
      ports.delete(port);
      lastSent.delete(port);
      // The page went away: drop its requests that the user has not approved.
      for (const rec of [...pending.values()]) if (rec.port === port && !rec.approving) settle(rec, false, ERR.rejected(tr("网页已关闭")));
      for (const rec of queuedByPort.get(port) ?? []) rec.cancelled = true;
      queuedByPort.delete(port);
    });
    port.onMessage.addListener(async (msg) => {
      if (!msg || typeof msg.id !== "number" || typeof msg.method !== "string") return;
      try {
        const result = await handle(origin, msg.method, msg.params, port);
        port.postMessage({ id: msg.id, result: result === undefined ? null : result });
      } catch (e) {
        const err = e instanceof RpcError ? { code: e.code, message: e.message, data: e.data }
          : { code: -32603, message: String(e?.message ?? e) };
        try { port.postMessage({ id: msg.id, error: err }); } catch { /* page went away */ }
      }
    });
  });

  // Popup sends use the same confirmation window (fee and nonce shown, pre-signed).
  async function internalSend({ account, to, value, data = "0x" }) {
    if (!HEX_DATA.test(data)) fail(ERR.invalid(tr("data 格式不正确")));
    const network = await w.getNetwork();
    return txRequest({ origin: INTERNAL_ORIGIN, txIn: { to, value, data, from: account.address }, account, network });
  }

  return { confirmActions, notifyAll, internalSend };
}
