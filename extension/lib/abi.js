// Contract ABIs imported by the user: keccak-256 selectors and calldata
// decoding, so the confirmation window can show "mint(to, amount)" with named,
// decoded arguments instead of "unknown contract method".
//
// Supported argument types: address, bool, uintN, intN, bytesN, string,
// bytes, T[] and T[k] of those, and tuples of those. Anything the decoder
// cannot read makes decodeCall throw; the caller then shows the raw data.

// ---------------------------------------------------------------- keccak --
// Keccak-256 (the Ethereum variant: padding 0x01, not SHA3's 0x06), on
// 64-bit BigInt lanes. Only short inputs (function signatures) are hashed.
const M64 = (1n << 64n) - 1n;
const RC = [
  0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an, 0x8000000080008000n, 0x000000000000808bn,
  0x0000000080000001n, 0x8000000080008081n, 0x8000000000008009n, 0x000000000000008an, 0x0000000000000088n,
  0x0000000080008009n, 0x000000008000000an, 0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n,
  0x8000000000008003n, 0x8000000000008002n, 0x8000000000000080n, 0x000000000000800an, 0x800000008000000an,
  0x8000000080008081n, 0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n,
];
// rotation offsets r[x][y], lanes indexed x + 5y
const R = [0, 1, 62, 28, 27, 36, 44, 6, 55, 20, 3, 10, 43, 25, 39, 41, 45, 15, 21, 8, 18, 2, 61, 56, 14];
const rotl = (v, n) => (n === 0 ? v : ((v << BigInt(n)) | (v >> BigInt(64 - n))) & M64);

function keccakF(A) {
  for (let round = 0; round < 24; round++) {
    const C = [0, 1, 2, 3, 4].map((x) => A[x] ^ A[x + 5] ^ A[x + 10] ^ A[x + 15] ^ A[x + 20]);
    for (let x = 0; x < 5; x++) {
      const D = C[(x + 4) % 5] ^ rotl(C[(x + 1) % 5], 1);
      for (let y = 0; y < 25; y += 5) A[x + y] ^= D;
    }
    const B = new Array(25);
    for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) B[y + 5 * ((2 * x + 3 * y) % 5)] = rotl(A[x + 5 * y], R[x + 5 * y]);
    for (let x = 0; x < 5; x++) for (let y = 0; y < 25; y += 5) A[x + y] = B[x + y] ^ ((~B[(x + 1) % 5 + y] & M64) & B[(x + 2) % 5 + y]);
    A[0] ^= RC[round];
  }
}

export function keccak256(bytes) {
  const rate = 136, A = new Array(25).fill(0n);
  const padded = new Uint8Array(Math.floor(bytes.length / rate + 1) * rate);
  padded.set(bytes); padded[bytes.length] ^= 0x01; padded[padded.length - 1] ^= 0x80;
  for (let off = 0; off < padded.length; off += rate) {
    for (let i = 0; i < rate / 8; i++) {
      let lane = 0n;
      for (let k = 7; k >= 0; k--) lane = (lane << 8n) | BigInt(padded[off + 8 * i + k]);
      A[i] ^= lane;
    }
    keccakF(A);
  }
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) out[i] = Number((A[i >> 3] >> BigInt(8 * (i & 7))) & 0xffn);
  return out;
}

const enc = new TextEncoder();
const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
export const keccakHex = (text) => "0x" + hex(keccak256(enc.encode(text)));

// --------------------------------------------------------------- the ABI --

// Canonical type of an ABI input: tuples become (t1,t2,...), with array suffixes.
function canonical(p) {
  if (!p.type.startsWith("tuple")) return p.type;
  return "(" + (p.components ?? []).map(canonical).join(",") + ")" + p.type.slice(5);
}

// parseAbi(text) -> [{selector, name, signature, inputs}] for the functions in
// a JSON ABI (an array, or an object with an "abi" field as Hardhat/Foundry
// artifacts have). Throws with a reason when the text is not an ABI.
export function parseAbi(text) {
  let j;
  try { j = typeof text === "string" ? JSON.parse(text) : text; } catch { throw new Error("not JSON"); }
  if (j && !Array.isArray(j) && Array.isArray(j.abi)) j = j.abi;
  if (!Array.isArray(j)) throw new Error("not an ABI array");
  const fns = [];
  for (const it of j) {
    if (!it || it.type !== "function" || typeof it.name !== "string") continue;
    const inputs = (it.inputs ?? []).map((p) => ({ name: p.name ?? "", type: p.type, components: p.components }));
    for (const p of inputs) if (typeof p.type !== "string") throw new Error(`bad input type in ${it.name}`);
    const signature = `${it.name}(${inputs.map(canonical).join(",")})`;
    fns.push({ selector: keccakHex(signature).slice(0, 10), name: it.name, signature, inputs });
  }
  if (!fns.length) throw new Error("no functions in ABI");
  return fns;
}

// --------------------------------------------------------------- decoding --

const MAX_ITEMS = 256; // longer arrays are refused rather than rendered

function isDynamic(p) {
  const t = p.type;
  if (t === "string" || t === "bytes") return true;
  const m = /^(.*)\[(\d*)\]$/.exec(t);
  if (m) return m[2] === "" || isDynamic({ ...p, type: m[1] });
  if (t === "tuple") return (p.components ?? []).some(isDynamic);
  return false;
}
// size in words of a static type in the head
function headWords(p) {
  const m = /^(.*)\[(\d+)\]$/.exec(p.type);
  if (m && !isDynamic(p)) return Number(m[2]) * headWords({ ...p, type: m[1] });
  if (p.type === "tuple" && !isDynamic(p)) return p.components.reduce((n, c) => n + headWords(c), 0);
  return 1;
}

function word(data, off) {
  if (off < 0 || off + 32 > data.length) throw new Error("calldata too short");
  return data.subarray(off, off + 32);
}
const big = (b) => BigInt("0x" + (hex(b) || "0"));
function offsetAt(data, off) {
  const n = big(word(data, off));
  if (n > BigInt(data.length)) throw new Error("offset out of range");
  return Number(n);
}

// decode one value of type p whose head is at `pos`, inside the frame starting at `base`
function decodeAt(p, data, base, pos) {
  if (isDynamic(p)) return decodeTail(p, data, base + offsetAt(data, pos));
  return decodeStatic(p, data, pos);
}

function decodeStatic(p, data, pos) {
  const t = p.type;
  const arr = /^(.*)\[(\d+)\]$/.exec(t);
  if (arr) {
    const inner = { ...p, type: arr[1] }, n = Number(arr[2]);
    if (n > MAX_ITEMS) throw new Error("array too long");
    const w = headWords(inner), out = [];
    for (let i = 0; i < n; i++) out.push(decodeStatic(inner, data, pos + 32 * w * i));
    return out;
  }
  if (t === "tuple") {
    const out = []; let at = pos;
    for (const c of p.components) { out.push(decodeStatic(c, data, at)); at += 32 * headWords(c); }
    return out;
  }
  const w = word(data, pos);
  if (t === "address") {
    if (w.subarray(0, 12).some((x) => x)) throw new Error("bad address");
    return "0x" + hex(w.subarray(12));
  }
  if (t === "bool") {
    const v = big(w);
    if (v > 1n) throw new Error("bad bool");
    return v === 1n;
  }
  let m = /^uint(\d*)$/.exec(t);
  if (m) {
    const bits = Number(m[1] || 256), v = big(w);
    if (v >> BigInt(bits)) throw new Error(`value too large for ${t}`);
    return v;
  }
  m = /^int(\d*)$/.exec(t);
  if (m) {
    const bits = Number(m[1] || 256);
    const v = BigInt.asIntN(256, big(w));
    if (BigInt.asIntN(bits, v) !== v) throw new Error(`value out of range for ${t}`);
    return v;
  }
  m = /^bytes(\d+)$/.exec(t);
  if (m) {
    const n = Number(m[1]);
    if (n < 1 || n > 32 || w.subarray(n).some((x) => x)) throw new Error(`bad ${t}`);
    return "0x" + hex(w.subarray(0, n));
  }
  if (t === "function") return "0x" + hex(w.subarray(0, 24));
  throw new Error(`unsupported type ${t}`);
}

function decodeTail(p, data, at) {
  const t = p.type;
  if (t === "string" || t === "bytes") {
    const len = big(word(data, at));
    if (len > BigInt(data.length - at - 32)) throw new Error("length out of range");
    const b = data.subarray(at + 32, at + 32 + Number(len));
    if (t === "bytes") return "0x" + hex(b);
    return new TextDecoder("utf-8", { fatal: false }).decode(b);
  }
  const arr = /^(.*)\[(\d*)\]$/.exec(t);
  if (arr) {
    const inner = { ...p, type: arr[1] };
    let n, start = at;
    if (arr[2] === "") { n = big(word(data, at)); start = at + 32; if (n > BigInt(MAX_ITEMS)) throw new Error("array too long"); n = Number(n); }
    else n = Number(arr[2]);
    const out = [], w = isDynamic(inner) ? 1 : headWords(inner);
    for (let i = 0; i < n; i++) out.push(decodeAt(inner, data, start, start + 32 * w * i));
    return out;
  }
  if (t === "tuple") {
    const out = []; let pos = at;
    for (const c of p.components) { out.push(decodeAt(c, data, at, pos)); pos += 32 * (isDynamic(c) ? 1 : headWords(c)); }
    return out;
  }
  throw new Error(`unsupported type ${t}`);
}

// decodeCall(fn, calldataHex) -> [{name, type, value}] with value as BigInt,
// string, boolean or nested arrays. Throws when the data does not fit.
export function decodeCall(fn, dataHex) {
  const all = Uint8Array.from((dataHex.slice(2).match(/../g) ?? []).map((x) => parseInt(x, 16)));
  const data = all.subarray(4);
  const out = []; let pos = 0;
  for (const p of fn.inputs) {
    out.push({ name: p.name, type: canonical(p), value: decodeAt(p, data, 0, pos) });
    pos += 32 * (isDynamic(p) ? 1 : headWords(p));
  }
  return out;
}

// A one-line text for a decoded value.
export function formatValue(v) {
  if (Array.isArray(v)) return "[" + v.map(formatValue).join(", ") + "]";
  if (typeof v === "bigint") return v.toString();
  if (typeof v === "string" && !v.startsWith("0x")) return JSON.stringify(v);
  return String(v);
}
