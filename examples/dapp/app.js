// Example DApp. Each action is also exposed on window.app so tests can drive it.
import { Contract, formatUnits, parseEther, parseUnits } from "ethers";
import { findPQWallet, hashPQMessage, PQBrowserSigner } from "/sdk/pqbrowser.js";

const $ = (id) => document.getElementById(id);
const log = (...a) => { $("log").textContent = a.join(" ") + "\n" + $("log").textContent; };

const ERC20 = ["function balanceOf(address) view returns (uint256)", "function transfer(address,uint256) returns (bool)",
  "function decimals() view returns (uint8)", "function symbol() view returns (string)"];
const VERIFY = ["function check(uint8 alg, bytes32 message, bytes publicKey, bytes signature) view returns (bool)"];

let wallet = null;
let signer = null;
const events = [];

const app = {
  events,
  async discover() {
    wallet = await findPQWallet();
    wallet.provider.on("accountsChanged", (a) => { events.push({ accountsChanged: a }); log("accountsChanged", JSON.stringify(a)); });
    wallet.provider.on("chainChanged", (c) => { events.push({ chainChanged: c }); log("chainChanged", c); });
    return wallet.info;
  },
  async connect() {
    if (!wallet) await app.discover();
    signer = await PQBrowserSigner.connect(wallet.provider);
    const net = await signer.provider.getNetwork();
    $("who").textContent = `${signer.address} · chainId ${net.chainId}`;
    return signer.address;
  },
  async send(to, amount) {
    const tx = await signer.sendTransaction({ to, value: parseEther(String(amount)) });
    log("sent", tx.hash);
    const r = await tx.wait();
    log("mined in block", r.blockNumber);
    return { hash: tx.hash, status: r.status, block: r.blockNumber };
  },
  async tokenBalance(token, who) {
    const c = new Contract(token, ERC20, signer.provider);
    return (await c.balanceOf(who ?? signer.address)).toString();
  },
  async tokenTransfer(token, to, amount) {
    const c = new Contract(token, ERC20, signer);
    const dec = await c.decimals();
    const tx = await c.transfer(to, parseUnits(String(amount), dec));
    const r = await tx.wait();
    log("token transfer", tx.hash, "status", r.status);
    return { hash: tx.hash, status: r.status };
  },
  async signAndVerify(text, verifier) {
    const s = await signer.signPQMessage(text);
    const expect = hashPQMessage(text);
    const c = new Contract(verifier, VERIFY, signer.provider);
    const ok = await c.check(s.alg, s.message32, s.publicKey, s.signature);
    // Tampered message must fail on chain.
    const bad = await c.check(s.alg, hashPQMessage(text + "!"), s.publicKey, s.signature);
    log("message signed; contract check:", ok, "tampered:", bad);
    return { ok, bad, sameHash: s.message32 === expect, sigBytes: (s.signature.length - 2) / 2, address: s.address };
  },
  async signTxOnly(to, amount) {
    const r = await signer.signPQTransaction({ to, value: parseEther(String(amount)) });
    return r;
  },
  async raw(method, params = []) { return wallet.provider.request({ method, params }); },
};
window.app = app;

$("connect").onclick = () => app.connect().catch((e) => log("错误", e.message));
$("send").onclick = () => app.send($("to").value, $("amount").value).catch((e) => log("错误", e.shortMessage ?? e.message));
$("tbal").onclick = () => app.tokenBalance($("token").value).then((b) => log("余额", formatUnits(b, 18))).catch((e) => log("错误", e.message));
$("tsend").onclick = () => app.tokenTransfer($("token").value, $("tto").value, $("tamount").value).catch((e) => log("错误", e.shortMessage ?? e.message));
$("sign").onclick = () => app.signAndVerify($("msg").value, $("verifier").value).then((r) => log(JSON.stringify(r))).catch((e) => log("错误", e.message));
