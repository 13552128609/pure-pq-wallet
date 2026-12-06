#!/usr/bin/env python3
"""Independent check of PQHD v1 vectors using only the Python standard library.

Recomputes seed -> master -> nodes -> leaf -> keygenSeed from docs/pqhd-v1.md
and compares with pqhd/testdata/pqhd-v1.json. (SLH-DSA keygen itself is not in
the stdlib; PK.seed == keygenSeed[32:48] is checked instead.)

    python3 -I scripts/check_pqhd_vectors.py pqhd/testdata/pqhd-v1.json
"""
import hashlib, json, sys, unicodedata

def shake(data, n):
    return hashlib.shake_256(data).digest(n)

def check(v):
    m = unicodedata.normalize("NFKD", " ".join(v["mnemonic"].lower().split()))
    p = unicodedata.normalize("NFKD", v["passphrase"])
    seed = hashlib.pbkdf2_hmac("sha512", m.encode(), ("mnemonic" + p).encode(), 2048, 64)
    assert seed.hex() == v["seed"], "seed"
    node = shake(b"PQCHAIN/HD/v1/master" + seed, 64)
    assert node.hex() == v["master"], "master"
    path = [5051, v["chainId"], v["alg"], v["account"]]
    assert v["path"] == "m/" + "/".join(f"{i}'" for i in path), "path"
    for i, want in zip(path, v["nodes"]):
        assert i < 2**31
        node = shake(b"PQCHAIN/HD/v1/child" + node + (i | 0x80000000).to_bytes(4, "big"), 64)
        assert node.hex() == want, "node"
    leaf = shake(b"PQCHAIN/HD/v1/leaf" + node, 32)
    assert leaf.hex() == v["leaf"], "leaf"
    kg = shake(b"PQCHAIN/KEYGEN/v1" + bytes([v["alg"]]) + leaf, 48)
    assert kg.hex() == v["keygenSeed"], "keygenSeed"
    assert v["publicKey"][:32] == kg[32:].hex(), "PK.seed"

vs = json.load(open(sys.argv[1] if len(sys.argv) > 1 else "pqhd/testdata/pqhd-v1.json"))
for v in vs:
    check(v)
print(f"ok: {len(vs)} vectors")
