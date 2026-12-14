// M1 open question: does ethers v6 BrowserProvider work on top of a PQ wallet?
// PQ-Chain transactions have no v/r/s; ethers parses every transaction it
// fetches. This test puts the wallet's WASM core behind a minimal EIP-1193
// provider (the shape the extension will inject in M3) and exercises the
// usual DApp calls. Each step is reported separately.
//
//   PQ_RPC=http://127.0.0.1:18660 node test/ethers_compat.mjs
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const RPC = process.env.PQ_RPC ?? "http://127.0.0.1:18660";
const ETHERS = process.env.PQ_ETHERS ?? join(ROOT, "../pure-pq-chain/sdk/js/node_modules/ethers/lib.esm/index.js");
const { BrowserProvider, parseEther } = await import(pathToFileURL(ETHERS).href);
const { normalizeResult } = await import(pathToFileURL(join(ROOT, "extension/lib/ethcompat.js")).href);
const MNEMONIC = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const RECIPIENT = "0x000000000000000000000000000000000000bEEF";

// --- WASM core, same binary as the extension --------------------------------
await import(pathToFileURL(join(ROOT, "extension/wasm/wasm_exec.js")).href);
const go = new globalThis.Go();
const ready = new Promise((r) => { globalThis.__pqwalletReady = r; });
const { instance } = await WebAssembly.instantiate(readFileSync(join(ROOT, "extension/wasm/wallet.wasm")), go.importObject);
go.run(instance);
await ready;
function core(method, params = {}) {
  const r = JSON.parse(globalThis.pqwallet[method](JSON.stringify(params)));
  if (r.error) throw new Error(r.error);
  return r.ok;
}

async function rpc(method, params = []) {
  const r = await (await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json();
  if (r.error) { const e = new Error(r.error.message); e.code = r.error.code; throw e; }
  return r.result;
}

const vault = core("createVault", { mnemonic: MNEMONIC, password: "pw", kdf: "light" });
core("unlock", { vault, password: "pw" });
const chainId = Number(BigInt(await rpc("eth_chainId")));
const [acct] = core("deriveAccounts", { chainId, alg: 1, from: 0, count: 1 });

// --- minimal EIP-1193 provider ----------------------------------------------
// normalize=false forwards node responses unchanged (shows the raw gap);
// normalize=true applies extension/lib/ethcompat.js, as the extension will.
const makeProvider = (normalize) => ({
  async request({ method, params = [] }) {
    switch (method) {
      case "eth_requestAccounts":
      case "eth_accounts":
        return [acct.address];
      case "eth_sendTransaction": {
        const t = params[0];
        if (t.from && t.from.toLowerCase() !== acct.address.toLowerCase()) throw new Error("unknown from");
        const value = t.value ?? "0x0";
        const data = t.data ?? "0x";
        const nonce = t.nonce ?? await rpc("eth_getTransactionCount", [acct.address, "pending"]);
        const gasPrice = t.gasPrice ?? await rpc("eth_gasPrice");
        let gas = t.gas;
        if (!gas) {
          const est = BigInt(await rpc("eth_estimateGas", [{ from: acct.address, to: t.to, value, data }]));
          gas = "0x" + (est + est / 5n).toString(16);
        }
        const signed = core("signTransaction", { account: { type: "hd", alg: acct.alg, index: acct.index }, from: acct.address,
          tx: { chainId: String(chainId), nonce, gasPrice, gas, to: t.to, value, data } });
        return rpc("eth_sendRawTransaction", [signed.raw]);
      }
      case "personal_sign":
      case "eth_sign":
      case "eth_signTypedData_v4": {
        const e = new Error("ECDSA signing is not supported; use pq_signMessage");
        e.code = 4200;
        throw e;
      }
      default: {
        const r = await rpc(method, params);
        return normalize ? normalizeResult(method, r) : r;
      }
    }
  },
});

let fails = 0;
const results = {};
// Raw mode documents the gap and never fails the run; normalized mode must pass.
async function run(mode) {
  const normalize = mode === "normalized";
  results[mode] = {};
  async function step(name, fn) {
    try {
      const detail = await fn();
      results[mode][name] = "ok";
      console.log(`PASS [${mode}]: ${name}${detail ? " (" + detail + ")" : ""}`);
    } catch (e) {
      results[mode][name] = e.shortMessage ?? e.message;
      console.log(`${normalize ? "FAIL" : "GAP "} [${mode}]: ${name} -> ${e.shortMessage ?? e.message}`);
      if (normalize) fails++;
    }
  }
  const provider = new BrowserProvider(makeProvider(normalize));
  let signer, hash;
  await step("getNetwork", async () => `chainId ${(await provider.getNetwork()).chainId}`);
  await step("getSigner", async () => { signer = await provider.getSigner(); return signer.address; });
  await step("getBalance", async () => `${await provider.getBalance(acct.address)} wei`);
  await step("signer.sendTransaction (returns TransactionResponse)", async () => {
    // JsonRpcSigner.sendTransaction sends eth_sendTransaction and then polls
    // provider.getTransaction(hash) until ethers can parse the transaction.
    const sent = await Promise.race([
      signer.sendTransaction({ to: RECIPIENT, value: parseEther("0.001") }),
      new Promise((_, rej) => setTimeout(() => rej(new Error("timed out after 60 s waiting for ethers")), 60000)),
    ]);
    hash = sent.hash;
    return hash;
  });
  if (!hash) {
    // fall back to the raw call so the remaining steps can still run
    await step("eth_sendTransaction via provider.send", async () => {
      hash = await provider.send("eth_sendTransaction", [{ from: acct.address, to: RECIPIENT, value: "0x38d7ea4c68000" }]);
      return hash;
    });
  }
  await step("waitForTransaction (receipt)", async () => {
    const r = await provider.waitForTransaction(hash, 1, 60000);
    if (r.status !== 1) throw new Error("status " + r.status);
    return `block ${r.blockNumber}, gasUsed ${r.gasUsed}`;
  });
  await step("getTransaction (parse tx without v/r/s)", async () => {
    const tx = await provider.getTransaction(hash);
    if (!tx) throw new Error("null");
    if (tx.from.toLowerCase() !== acct.address.toLowerCase()) throw new Error("from " + tx.from);
    return `from ${tx.from}, value ${tx.value}`;
  });
  // Nodes return the full SLH-DSA signature as "signature"; ethers would parse
  // it as ECDSA ("invalid raw signature length"). Checked with a synthetic
  // response too, so it is covered whatever the node build returns.
  await step("tx with an SLH-DSA 'signature' field parses (kept as pqSignature)", async () => {
    const raw = await rpc("eth_getTransactionByHash", [hash]);
    const fake = { ...raw, signature: "0x" + "ab".repeat(7856) };
    const n = normalizeResult("eth_getTransactionByHash", fake);
    if (n.signature !== undefined || n.pqSignature !== fake.signature) throw new Error("signature not moved");
    const { Signature } = await import(pathToFileURL(ETHERS).href);
    Signature.from({ r: n.r, s: n.s, v: n.v });
    return `node sends signature: ${raw.signature !== undefined ? raw.signature.length / 2 - 1 + " bytes" : "no"}`;
  });
  await step("getBlock with prefetched transactions", async () => {
    const r = await provider.getTransactionReceipt(hash);
    const b = await provider.getBlock(r.blockNumber, true);
    return `${b.prefetchedTransactions.length} tx`;
  });
  await step("signMessage is refused with 4200", async () => {
    try { await signer.signMessage("hi"); } catch (e) {
      const code = e.error?.code ?? e.info?.error?.code ?? e.code;
      if (code === 4200 || String(e.message).includes("4200") || String(e.message).includes("ECDSA")) return "refused";
      throw new Error("unexpected error: " + e.message);
    }
    throw new Error("signMessage succeeded");
  });
}

await run("raw");
await run("normalized");

console.log("ETHERS_COMPAT " + JSON.stringify(results));
process.exit(fails ? 1 : 0);
