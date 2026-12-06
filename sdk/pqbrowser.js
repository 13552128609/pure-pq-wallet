// PQ Wallet browser SDK for DApps (ethers v6).
//
//   import { BrowserProvider } from "ethers";
//   import { findPQWallet, PQBrowserSigner, hashPQMessage } from "./pqbrowser.js";
//   const wallet = await findPQWallet();                  // EIP-6963 discovery
//   const signer = await PQBrowserSigner.connect(wallet.provider);
//   await (await signer.sendTransaction({ to, value })).wait();
//   const sig = await signer.signPQMessage("Sign in to Example");  // {alg, publicKey, signature, message32, ...}
//
// PQ-Chain has no ECDSA: signMessage / signTypedData do not exist. signPQMessage
// returns an SLH-DSA signature that contracts verify with PQVerify (0x…0901).
import { BrowserProvider, JsonRpcSigner, concat, keccak256, toUtf8Bytes } from "ethers";

export const PQ_RDNS = "org.wanchain.pqwallet";
export const PQ_MESSAGE_PREFIX = "\x19PQ-Chain Signed Message:\n";

/** The 32-byte value signed for a text message (pqmsg.HashText in the wallet). */
export function hashPQMessage(text) {
  const bytes = toUtf8Bytes(text);
  return keccak256(concat([toUtf8Bytes(PQ_MESSAGE_PREFIX + bytes.length), bytes]));
}

/** Find PQ Wallet via EIP-6963 ({info, provider}); falls back to window.pqchain. */
export function findPQWallet({ timeoutMs = 500 } = {}) {
  return new Promise((resolve, reject) => {
    const onAnnounce = (e) => {
      if (e.detail?.info?.rdns === PQ_RDNS || e.detail?.provider?.isPQWallet) {
        window.removeEventListener("eip6963:announceProvider", onAnnounce);
        resolve(e.detail);
      }
    };
    window.addEventListener("eip6963:announceProvider", onAnnounce);
    window.dispatchEvent(new Event("eip6963:requestProvider"));
    setTimeout(() => {
      window.removeEventListener("eip6963:announceProvider", onAnnounce);
      if (window.pqchain) resolve({ info: { name: "PQ Wallet", rdns: PQ_RDNS }, provider: window.pqchain });
      else reject(new Error("PQ Wallet not found"));
    }, timeoutMs);
  });
}

export class PQBrowserSigner extends JsonRpcSigner {
  /** Ask the wallet for an account and return a signer for it. */
  static async connect(eip1193) {
    const provider = new BrowserProvider(eip1193);
    const [address] = await provider.send("eth_requestAccounts", []);
    return new PQBrowserSigner(provider, address);
  }

  /** Sign UTF-8 text (kind "text") or a raw 32-byte hash (kind "hash", shown to the user as blind signing). */
  async signPQMessage(message, { kind = "text" } = {}) {
    return this.provider.send("pq_signMessage", [{ message, kind, address: this.address }]);
  }

  /** Same as signPQMessage(hash32, {kind: "hash"}); the result feeds PQVerify.verify(alg, message32, publicKey, signature). */
  async signForContract(hash32) { return this.signPQMessage(hash32, { kind: "hash" }); }

  /** Sign without broadcasting; returns {raw, hash, size}. */
  async signPQTransaction(tx) {
    const hexTx = this.provider.getRpcTransaction(await this.populateTransaction(tx));
    return this.provider.send("pq_signTransaction", [hexTx]);
  }

  async getPublicKey() { return this.provider.send("pq_getPublicKey", [this.address]); }

  async signMessage() { throw new Error("PQ-Chain has no ECDSA; use signPQMessage()"); }
  async signTypedData() { throw new Error("PQ-Chain has no ECDSA (EIP-712); use signForContract(hash)"); }
}
