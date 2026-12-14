// Minimal ERC-20 support: ABI encoding of the few calls the wallet makes and
// decoding of their results. No dependencies; amounts are BigInt.
export const SEL = {
  name: "0x06fdde03",
  symbol: "0x95d89b41",
  decimals: "0x313ce567",
  balanceOf: "0x70a08231",
  transfer: "0xa9059cbb",
};

const word = (hex) => hex.replace(/^0x/, "").toLowerCase().padStart(64, "0");
export const encodeBalanceOf = (owner) => SEL.balanceOf + word(owner);
export const encodeTransfer = (to, amount) => SEL.transfer + word(to) + word(BigInt(amount).toString(16));

export function decodeUint(hex) {
  const h = (hex ?? "0x").replace(/^0x/, "");
  if (!h) throw new Error("empty result");
  return BigInt("0x" + h.slice(0, 64));
}

// A string result: ABI dynamic string, or bytes32 (some old tokens).
export function decodeString(hex) {
  const h = (hex ?? "0x").replace(/^0x/, "");
  if (h.length === 64) return bytesToText(h);
  if (h.length < 128) throw new Error("bad string result");
  const off = Number(BigInt("0x" + h.slice(0, 64))) * 2;
  const len = Number(BigInt("0x" + h.slice(off, off + 64)));
  if (off + 64 + len * 2 > h.length || len > 256) throw new Error("bad string result");
  return bytesToText(h.slice(off + 64, off + 64 + len * 2));
}
function bytesToText(h) {
  const bytes = new Uint8Array(h.match(/../g).map((b) => parseInt(b, 16)));
  return new TextDecoder().decode(bytes).replace(/\0+$/, "").trim();
}

// Decimal string <-> base units.
export function parseUnits(s, decimals) {
  const m = /^\s*(\d+)(?:\.(\d*))?\s*$/.exec(String(s));
  if (!m) throw new Error("bad amount");
  const frac = m[2] ?? "";
  if (frac.length > decimals) throw new Error(`at most ${decimals} decimals`);
  return BigInt(m[1]) * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, "0") || "0");
}
export function formatUnits(v, decimals, maxFrac = 6) {
  const b = BigInt(v), d = 10n ** BigInt(decimals);
  const whole = b / d;
  if (!decimals) return whole.toString();
  const frac = (b % d).toString().padStart(decimals, "0").slice(0, maxFrac).replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole.toString();
}
