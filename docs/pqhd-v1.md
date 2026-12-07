# PQHD v1：从 BIP39 助记词派生 SLH-DSA 账户

状态：草案（M0）。测试向量一经发布即冻结；任何改动都必须发布为 v2，并使用新的域字符串。

## 1. 目标

用一组 BIP39 助记词确定性地派生任意多个 PQ-Chain SLH-DSA 账户。软件钱包、二维码签名器和硬件应用只要实现本规范，就能从同一助记词得到逐字节相同的公钥和地址。

SLH-DSA 的密钥没有代数结构，无法像 BIP32 那样由父公钥算出子公钥（没有 xpub）。因此 PQHD 只有强化（hardened）派生，全部计算只用 SHAKE256。

## 2. 记号

- `‖`：字节串拼接。
- `SHAKE256(x)[:n]`：FIPS 202 SHAKE256 对 x 输出的前 n 字节。
- `be32(i)`：i 的 4 字节大端编码。
- 域字符串一律是 ASCII，不带长度前缀和结尾 0。三个派生域名互不为前缀，后接的输入长度固定，因此不会产生歧义。

## 3. 派生步骤

### 3.1 助记词 → 种子（BIP39）

1. 对用户输入做规范化：Unicode NFKD，转小写，所有空白折叠为单个空格并去掉首尾空白。
2. 用英文词表校验单词和校验和。只接受 12、15、18、21 或 24 个词；新建钱包默认 24 个词（256 位熵）。
3. `seed = PBKDF2-HMAC-SHA512(NFKD(mnemonic), "mnemonic" ‖ NFKD(passphrase), 2048, 64)`，与 BIP39 完全一致。口令（passphrase）可以为空。

### 3.2 主节点

```
master = SHAKE256("PQCHAIN/HD/v1/master" ‖ seed)[:64]
```

seed 至少 32 字节。来自 BIP39 时固定为 64 字节。

### 3.3 子节点（只有强化派生）

```
child(node, i) = SHAKE256("PQCHAIN/HD/v1/child" ‖ node ‖ be32(i | 0x80000000))[:64]
```

要求 `0 ≤ i < 2^31`，超出范围即报错，不能截断或取模。

### 3.4 叶子种子与密钥

```
leaf = SHAKE256("PQCHAIN/HD/v1/leaf" ‖ node)[:32]
key  = pq.KeyFromSeed(alg, leaf)
```

`pq.KeyFromSeed`（链端 `crypto/pq/pq.go`）的定义是：

```
stream = SHAKE256("PQCHAIN/KEYGEN/v1" ‖ byte(alg) ‖ leaf)
SK.seed ‖ SK.prf ‖ PK.seed = stream[:3n]        # n = 16（128s 与 128f 相同）
(pk, sk) = slh_keygen_internal(SK.seed, SK.prf, PK.seed)   # FIPS 205 算法 18
```

公钥 `pk = PK.seed ‖ PK.root`，共 32 字节。地址 = `SHAKE256("PQCHAIN/ADDR/v1" ‖ byte(alg) ‖ pk)[:32]` 的后 20 字节。

硬件或其他语言的实现只需复现前 48 字节（测试向量中的 `keygenSeed`），再调用任何符合 FIPS 205 的 `slh_keygen_internal`。

## 4. 路径

```
m / 5051' / chainId' / alg' / account'
```

| 层级 | 含义 | 取值 |
| --- | --- | --- |
| 5051' | purpose，固定值，与 BIP44 的 44' 区分 | 5051 |
| chainId' | PQ-Chain 的 chainId | `0 ≤ chainId < 2^31`，超出范围的链不能使用 PQHD v1 |
| alg' | 签名算法 ID | 1 = SLH-DSA-SHAKE-128s，2 = SLH-DSA-SHAKE-128f |
| account' | 账户序号 | 从 0 开始，`< 2^31` |

- 路径文本中每一级都必须标 `'`（也接受 `h`）。不允许未强化的层级、前导 0 或空层级。
- 密钥使用的算法一律取自路径第三级，不能另行指定，以免同一叶子种子被两种算法共用。
- 路径包含 chainId，因此同一助记词在测试网和主网得到不同地址，一条链上的签名不会因为同一密钥而在另一条链上有效。代价是与 MetaMask “同一地址跨链通用”的习惯不同。
- 由于没有 xpub，只读钱包、硬件签名器和二维码签名器配对时，要逐个导出账户的 `(path, alg, publicKey, address)`。

## 5. 账户发现

恢复钱包时，对每条已配置的链、每种算法，从 account = 0 开始依次派生，并用 `eth_getTransactionCount` 和 `eth_getBalance` 检查。连续 5 个账户都没有交易且余额为 0 时停止。在 WASM 下派生一个 128s 账户约需 0.5 秒，所以间隔上限取 5，而不是 BIP44 的 20。

## 6. 实现要求

- 节点和叶子种子都是秘密，用完立即清零。参考实现提供 `Node.Wipe`，`DeriveNode` 会清除中间节点。
- 校验失败（助记词、路径、范围、算法）时直接报错，不能回退到默认值。
- 用户界面中的路径一律显示为规范形式 `m/5051'/…`。

## 7. 参考实现与测试向量

- Go 参考实现：`bip39/`（BIP39，通过官方 24 组英文向量）和 `pqhd/`。
- 测试向量：`pqhd/testdata/pqhd-v1.json`，共 13 组，覆盖 128s 和 128f、账户 0/1/2/2^31−1、chainId 1/7777/2^31−1、空口令和 ASCII 口令、NFC 与 NFD 两种写法的非 ASCII 口令（两组结果必须相同）、12 词和 24 词。每组都给出 seed、master、每一级节点、leaf、keygenSeed、publicKey 和 address。
- 重新生成向量：`go run ./cmd/pqhd-vectors > pqhd/testdata/pqhd-v1.json`。`go test ./pqhd` 会逐字段比对；已发布的向量一旦变化，测试即失败。
- 独立校验：`python3 -I scripts/check_pqhd_vectors.py` 只用 Python 标准库，复算 seed 到 keygenSeed 的每一步，并检查 `publicKey[:16] == PK.seed`。

## 8. 安全说明

- 全部原语都是哈希（PBKDF2-HMAC-SHA512、SHAKE256），不依赖任何会被量子计算机破解的困难问题。BIP39 种子有 512 位，256 位熵的助记词在 Grover 算法下仍有约 128 位安全强度。
- 各派生步骤使用不同的域字符串，并且都与链上的 `PQCHAIN/KEYGEN/v1`、`PQCHAIN/ADDR/v1`、`PQCHAIN/TX/v1` 区分开。
- 不用 BIP32：BIP32 依赖 secp256k1 的点加运算，对 SLH-DSA 没有意义；与 BIP32 共用同一助记词也不会泄露 PQHD 的密钥，因为两边经过的哈希和域完全不同。

## 附录 A：Ledger 配置（草案）

Ledger 等安全芯片钱包的应用无法读取 BIP39 种子，只能请求操作系统按 BIP32 或 SLIP-21 派生（见 [M7 可行性评估](m7-ledger.md)）。为此定义 PQHD v1 的 Ledger 配置：

```
LedgerSeed = SLIP21Key(BIP39 种子, "PQCHAIN/HD/v1")    # SLIP-0021：Key(m/"PQCHAIN/HD/v1")，32 字节
```

然后把 `LedgerSeed` 当作第 3.2 节的 seed，其余步骤不变。硬件账户使用算法 2（SLH-DSA-SHAKE-128f），路径为 `m/5051'/chainId'/2'/account'`。

- 同一组助记词，Ledger 配置与默认配置得到的账户**不同**，钱包界面必须把两者区分为不同的账户类型。
- 参考实现：`pqhd.SLIP21Key`、`pqhd.LedgerSeed`；SLIP-21 部分通过规范中的全部示例值（`TestSLIP21Vectors`）。
- 本附录在真机验证之前是草案，测试向量尚未发布，可能修改。
