// Make PQ-Chain JSON-RPC responses parseable by Ethereum libraries (ethers v6).
//
// PQ-Chain transactions carry an SLH-DSA signature (sigAlg, publicKey) and no
// ECDSA v/r/s; blocks have no difficulty. ethers rejects both ("missing r",
// "invalid value for value.difficulty"). The wallet's provider rewrites read
// responses with fixed placeholders. The placeholder r = s = 1, v = 27 is the
// same NO_ECDSA marker sdk/js PQWallet uses; it is not a valid ECDSA signature,
// so nothing can mistake it for one. The real PQ fields are kept unchanged.

const ONE32 = "0x" + "00".repeat(31) + "01";

export function normalizeTx(tx) {
  if (!tx || typeof tx !== "object" || tx.r !== undefined) return tx;
  return { ...tx, v: "0x1b", r: ONE32, s: ONE32 };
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
