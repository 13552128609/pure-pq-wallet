# M7：自研 Ledger 应用——可行性评估

日期：2026-12-07。

## 结论

- **门槛未通过，因为无法测量。** 设计方案规定：只有在 Ledger 真机上实测 SLH-DSA-SHAKE-128f 签名不超过约 30 秒，才投入开发 Ledger 应用（约 8–12 人周，另需 Ledger 审核）。本环境没有 Ledger 设备，也没有 Ledger 开发工具链，所以本里程碑没有编写设备端 C 应用，而是完成了能在没有设备时完成的部分：核实 Ledger 平台的约束、给出时间估算和测量方案、设计设备协议，并实现、测试了软件侧必须的密钥派生变体。
- **发现一个设计层面的问题，已给出方案并实现：** Ledger 应用无法读取 BIP39 种子，因此 PQHD v1 不能在 Ledger 上运行。改用 SLIP-21 派生出的密钥作为 PQHD 的输入（“Ledger 配置”），软件端已实现并通过 SLIP-21 官方示例。代价是：同一组助记词在 Ledger 上得到的账户与默认配置不同。
- **建议同时评估 ML-DSA。** Ledger 的 SDK 已内置 ML-DSA（FIPS 204），没有 SLH-DSA。若链端愿意新增 ML-DSA 算法 ID，硬件钱包支持的难度和速度会好得多。这需要修改链端仓库，由链端团队决定。

## 已核实的 Ledger 平台事实

来源：Ledger 开发者文档和 `LedgerHQ/ledger-secure-sdk` 源码（2026-12-07 读取）。

| 事项 | 结论 | 来源 |
| --- | --- | --- |
| 应用能否读取 BIP39 种子 | 不能。应用只能请求操作系统沿 BIP32 路径派生节点 | developers.ledger.com `…/psd/application-isolation`；SDK `include/os_seed.h`（只有 `os_perso_derive_node_bip32`、`os_perso_derive_node_with_seed_key` 等） |
| SLIP-21 | 可用（`HDW_SLIP21`），但“只支持主节点下一级的派生”，授权路径在应用注册信息中声明 | `include/os_seed.h` 注释 |
| 曲线和路径限制 | 在 Makefile 中用 `CURVE_APP_LOAD_PARAMS`（secp256k1、secp256r1、ed25519、bls12381g1）和 `PATH_APP_LOAD_PARAMS` 声明，路径至少含一级强化 | developers.ledger.com `…/references/app-permissions` |
| SHA3 / SHAKE | `lib_cxng/include/lcx_sha3.h` 提供 `cx_shake256_hash`、`cx_sha3_xof_init_no_throw` 等（需 `HAVE_SHA3`）；是否有硬件加速，文档没有说明 | SDK 源码 |
| 后量子签名 | SDK 有 `lcx_mldsa.h`（ML-DSA-44/65/87，FIPS 204）和 `lcx_mlkem.h`，**没有 SLH-DSA** | SDK `lib_cxng/include` |
| 安全芯片 | Nano X：ST33J2M0；Nano S Plus、Stax、Flex：ST33K1M5C | developers.ledger.com `…/ledger-os/hardware-architecture` |
| 应用可用 RAM、APDU 长度上限、看门狗时限 | 文档中未找到；只有“Nano X / Flex / Nano Gen5 / Stax 有内部看门狗（模拟器不模拟）”的说明 | `…/references/framework` |

设计方案中引用的 RAM 数字（Nano S Plus 40 KB、Stax/Flex 36 KB、Nano X 28 KB）来自 SDK 链接脚本，本次没有在文档中再次找到，测量时需要一并核对。

## 时间估算

SLH-DSA 的时间几乎全部花在 SHAKE256（Keccak）上。pqm4 在 Cortex-M4 上的实测：SHAKE-128f 签名约 11.8 亿周期，SHAKE-128s 约 245.5 亿周期。安全芯片的主频和 Keccak 实现未知，按不同等效主频换算（纯软件 Keccak）：

| 等效主频 | 128f 签名 | 128s 签名 |
| --- | --- | --- |
| 24 MHz | 约 49 s | 约 17 分钟 |
| 32 MHz | 约 37 s | 约 13 分钟 |
| 48 MHz | 约 25 s | 约 8.5 分钟 |
| 64 MHz | 约 18 s | 约 6.4 分钟 |

结论：

- 128s 在硬件钱包上不可行，Ledger 账户只能使用 128f（算法 ID 2，签名 17,088 字节）。链已经接受 128f 交易。
- 128f 是否低于 30 秒的门槛，取决于芯片实际主频以及 `cx_shake256_*` 是否硬件加速。若有 Keccak 加速，时间可能降到估算的几分之一。这正是必须真机测量的原因。
- 还需确认看门狗允许单次运算持续数十秒，或者签名循环中需要怎样让出控制权。

## 密钥派生：PQHD 的 Ledger 配置（已实现）

PQHD v1 的主节点是 `SHAKE256("PQCHAIN/HD/v1/master" ‖ BIP39 种子)`，而 Ledger 应用拿不到 BIP39 种子。方案：

```
LedgerSeed = SLIP21Key(BIP39 种子, "PQCHAIN/HD/v1")      # 32 字节，Ledger 上用 HDW_SLIP21 取得
然后对 LedgerSeed 运行未修改的 PQHD v1：m / 5051' / chainId' / 2' / account'
```

- 只用到一级 SLIP-21 标签，符合 Ledger 对 SLIP-21 的限制。
- 软件端：`pqhd.SLIP21Key`、`pqhd.LedgerSeed`（`pqhd/slip21.go`）。测试 `TestSLIP21Vectors` 通过 SLIP-0021 规范中的全部示例值（助记词 “all all … all” 的种子，以及 `m`、`m/"SLIP-0021"` 和其下两个子标签的密钥）；`TestLedgerProfile` 确认 Ledger 配置得到有效且与默认配置不同的账户。
- 钱包将来接入 Ledger 时，Ledger 账户就是一种新的账户类型（与二维码账户一样只保存公钥），软件钱包也可以用同一助记词按 Ledger 配置显示这些账户，便于核对。
- Ledger 上取得 `HDW_SLIP21` 时 `curve` 参数如何填写、授权路径如何登记，文档没有写明，需要在 SDK 中实验确认。

## 设备协议草案

为与二维码签名器和本机签名助手保持一致，设备直接处理 `airgap` 包的签名请求（CBOR），由设备自行解析、显示并重建签名哈希。传输层为 APDU，扩展经 WebHID 连接（仅 Chrome 系浏览器；Firefox 没有 WebHID，可经本机签名助手中转）。

| INS | 名称 | 输入 | 输出 |
| --- | --- | --- | --- |
| 0x01 | GET_VERSION | — | 应用版本、支持的算法 |
| 0x02 | GET_PUBLIC_KEY | 路径（4 × uint32 大端），P1=1 时在设备上显示地址 | 32 字节公钥 |
| 0x03 | SIGN_REQUEST | `airgap` 请求 CBOR，按 250 字节分块（P1：首块 / 后续块） | 用户确认后返回签名总长度 |
| 0x04 | GET_SIGNATURE | 偏移量 | 250 字节签名分块（128f 共约 69 块） |

签名 17 KB，若 RAM 不足以同时容纳签名和计算状态，可在计算过程中逐层流式输出：SLH-DSA 签名依次由随机数 R、FORS 签名和各层 XMSS 签名组成，可以按顺序生成、按顺序发送。

## 真机测量方案（门槛）

1. 准备 Nano S Plus、Nano X、Stax、Flex 各一台，以及 Ledger SDK 开发环境（Docker 镜像和 Speculos 模拟器；模拟器不能反映真实速度，只用于功能调试）。
2. 编写最小测试应用：PQClean / SPHINCS+ 参考实现的 SLH-DSA-SHAKE-128f，分别使用 `cx_shake256_*` 和纯软件 Keccak 两种实现。
3. 在每台设备上执行 10 次签名，记录耗时、峰值 RAM，以及是否触发看门狗。
4. 判定：若所有目标设备上 128f 签名的中位数不超过 30 s，则启动应用开发（约 8–12 人周，加 Ledger 审核）；否则维持“二维码签名器 + 本机签名助手”方案，并评估 ML-DSA 路线。

## 需要团队决定

1. 是否采购 Ledger 设备并执行上述测量。
2. 是否接受“Ledger 配置”：同一组助记词在 Ledger 上的地址与默认配置不同，因此需要在界面上明确区分，并把它写入 PQHD 规范的附录。
3. 是否在链端评估新增 ML-DSA 算法 ID。这能让 Ledger 使用 SDK 内置的 ML-DSA，签名 2,420 字节（ML-DSA-44），速度也快得多；但涉及链端共识和地址规则，属于链端仓库的工作。
