// Make PQ-Chain JSON-RPC responses parseable by Ethereum libraries (ethers v6).
//
// PQ-Chain transactions carry an SLH-DSA signature (sigAlg, publicKey) and no
// ECDSA v/r/s; blocks have no difficulty. ethers rejects both ("missing r",
// "invalid value for value.difficulty"). The wallet's provider rewrites read
// responses with fixed placeholders. The placeholder r = s = 1, v = 27 is the
// same NO_ECDSA marker sdk/js PQWallet uses; it is not a valid ECDSA signature,
// so nothing can mistake it for one. The real PQ fields are kept unchanged.

const ONE32 = "0x" + "00".repeat(31) + "01";

// The node also returns the full SLH-DSA signature as "signature" (about
// 7.8 KB) for eth_getTransactionByHash; ethers parses a "signature" field as a
// 65-byte ECDSA signature and throws "invalid raw signature length". It is
// kept as pqSignature.
export function normalizeTx(tx) {
  if (!tx || typeof tx !== "object") return tx;
  let out = tx;
  if (typeof tx.signature === "string" && tx.signature.length !== 132) {
    const { signature, ...rest } = tx;
    out = { ...rest, pqSignature: signature };
  }
  if (out.r === undefined) out = { ...out, v: "0x1b", r: ONE32, s: ONE32 };
  return out;
}

export function normalizeBlock(b) {
  if (!b || typeof b !== "object") return b;
  const out = { ...b };
  if (out.difficulty == null) out.difficulty = "0x0";
  if (Array.isArray(out.transactions)) out.transactions = out.transactions.map(normalizeTx);
  return out;
}

const TX_METHODS = new Set([
  "eth_getTransactionByHash",
  "eth_getTransactionByBlockHashAndIndex",
  "eth_getTransactionByBlockNumberAndIndex",
]);
const BLOCK_METHODS = new Set(["eth_getBlockByNumber", "eth_getBlockByHash"]);

// normalizeResult(method, result) -> result as Ethereum tooling expects it
export function normalizeResult(method, result) {
  if (TX_METHODS.has(method)) return normalizeTx(result);
  if (BLOCK_METHODS.has(method)) return normalizeBlock(result);
  return result;
}
