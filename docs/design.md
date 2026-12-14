# PQ-Chain 抗量子浏览器扩展钱包设计方案

Dec 4, 2026 · @Jacob

## 概述

结论：做一个自研的 Chrome/Firefox Manifest V3 扩展钱包（暂名 PQ Wallet），只管理 SLH-DSA 账户，签名核心直接复用仓库里已有的 `cmd/pqwasm` → `sdk/js/pqchain.wasm`，链端与钱包共用同一份 Go 实现。MVP 约 12 人周可交付内测版；硬件钱包分两步：先做气隙二维码签名器（不依赖任何厂商），再评估自研 Ledger 应用。

**为什么不用 MetaMask Snap**：此前的 [Snap 设计](https://claude.ai/artifact/KJDgGnNcLBQ6DXgEQCw7PQ) 已确认两点——MetaMask 暂停了第三方 Snap 的上架审核；MetaMask 的 EVM 交易流程以 ECDSA 为前提（v/r/s、`personal_sign`、EIP-712），PQ-Chain 交易没有这些字段。独立扩展可以完整控制交易编码、签名耗时和账户模型。

**范围**

- 支持：BIP39 助记词创建/恢复、单助记词派生多账户、导入 `pqwallet` keystore、转账与合约交互、DApp 连接（EIP-1193 + EIP-6963 + `pq_*` 扩展方法）、多网络、气隙签名器。
- 不支持：任何 ECDSA 账户、`personal_sign` / `eth_signTypedData_v4`（链上不存在 ecrecover，签了也无法验证），改为 `pq_signMessage`（FIPS 205 上下文 `PQCHAIN/EVM/v1/<chainId>`，合约用 0x…0901 预编译验签）。

**关键数字**（本机实测，`go test ./crypto/pq -bench .`，2026-12-04；WASM 约慢 2–2.5 倍）

| 参数集 | 公钥 | 签名 | 原生签名 | 原生生成密钥 | 验签 |
| --- | --- | --- | --- | --- | --- |
| SLH-DSA-SHAKE-128s（用户默认） | 32 B | 7,856 B | 1.70 s | 0.20 s | 1.6 ms |
| SLH-DSA-SHAKE-128f | 32 B | 17,088 B | 0.079 s | 0.003 s | 4.1 ms |

已知 WASM 下 128s 签名约 3.4 s。一笔 128s 交易约 8 KB，是以太坊交易的 50 倍左右，影响二维码签名和硬件传输的设计。

## 总体架构

扩展由下图 8 个部分组成，只有签名 Worker 接触明文秘密；service worker 只做路由和授权，因此它被 Chrome 回收（空闲 30 s）不会丢失解锁状态，也不会把秘密泄露给网页。

> 图：扩展组件与数据流 · 8 个部分（见在线文档 https://claude.ai/artifact/8REYroomYEFWEB4nKKAqcT）

网页的每个请求都经 content script 中继到 service worker；只有用户在扩展自己的确认窗口批准后，签名结果才会从 Worker 返回。

**manifest 要点**

- `manifest_version: 3`；Chrome 用 `background.service_worker`，Firefox 用 `background.scripts`（事件页），同一份 manifest 可同时声明两者。
- `permissions`：`storage`、`offscreen`、`alarms`；`host_permissions` 只含内置 RPC 域名。
- `content_security_policy.extension_pages`：`script-src 'self' 'wasm-unsafe-eval'; object-src 'self';`。
- 代码与 WASM 全部打包进扩展，MV3 不允许加载远程代码。

**为什么用 offscreen 文档**：Chrome 文档没有说明扩展 service worker 能否创建 Web Worker，而 offscreen API 明确提供 `WORKERS` reason，且这类文档没有生命周期上限。每个扩展同时只能有一个 offscreen 文档，里面只能用 `runtime` API，正合签名隔离的需要。WASM 能否直接在 service worker 里实例化，文档也未写明；M1 的做法是只在 offscreen 文档的 Worker 里加载 WASM，已在 Chrome 157 上验证可行，因此不需要在 service worker 里实例化（见“M1 已验证的问题”）。

## 助记词 → SLH-DSA 账户派生方案（PQHD v1）

方案：沿用 BIP39 助记词和种子，之后改用只含哈希的、全部强化（hardened）的派生链，叶子种子交给现有 `pq.KeyFromSeed(alg, seed)` 生成密钥。不使用 BIP32：BIP32 的子私钥运算依赖 secp256k1 曲线加法，对 SLH-DSA 没有意义。

**与 MetaMask 的根本差异**：SLH-DSA 没有“公钥派生”，不存在 xpub。每个账户的公钥都必须先有种子、跑一次完整密钥生成（128s 原生约 0.2 s，WASM 约 0.5 s）才能得到。因此只读钱包、硬件钱包配对、账户扫描都不能像 BIP32 那样只拿一个扩展公钥，而要逐个导出账户公钥并缓存。

**派生步骤**

1. 助记词：BIP39，默认 24 词（256 位熵），英文词表；允许可选口令（BIP39 passphrase）。
2. BIP39 种子：`seed = PBKDF2-HMAC-SHA512(mnemonic, "mnemonic"+passphrase, 2048, 64B)`，完全按 BIP39，便于用现有工具和测试向量校验。PBKDF2/SHA-512 都是哈希构造，不引入任何量子脆弱假设。
3. 主节点：`node₀ = SHAKE256("PQCHAIN/HD/v1/master" ‖ seed, 64B)`。
4. 子节点（每一级都强化，索引最高位恒为 1）：`nodeⱼ₊₁ = SHAKE256("PQCHAIN/HD/v1/child" ‖ nodeⱼ ‖ uint32_be(iⱼ | 0x80000000), 64B)`。
5. 路径：`m / 5051' / chainId' / alg' / account'`。`5051` 是 "PQ" 的 ASCII，作为 purpose，避免与 BIP44 路径混淆；chainId 让测试网与主网地址天然不同（可在设置中关闭，详见待决问题）；alg 取 1（128s）或 2（128f）。
6. 叶子种子：`leaf = SHAKE256("PQCHAIN/HD/v1/leaf" ‖ node_account, 32B)`。
7. 密钥：`pq.KeyFromSeed(alg, leaf)`，它内部再加一层 `"PQCHAIN/KEYGEN/v1" ‖ alg` 域分离后喂给 SLH-DSA 密钥生成。地址仍是 `last20(SHAKE256("PQCHAIN/ADDR/v1" ‖ alg ‖ pubkey))`。

**实现与测试**

- 派生代码写在 Go 端（建议新增 `crypto/pq/hd` 包，并在 `cmd/pqwasm` 导出 `deriveAccount(mnemonic, passphrase, path)`），这样 `pqwallet` 命令行和扩展共用同一实现；不改 `core/`。
- 发布固定测试向量（助记词 → 路径 → 公钥 → 地址），Go、WASM 和未来的硬件实现都必须逐字节一致。
- 账户发现：恢复钱包时按 account 0、1、2…依次派生，用 `eth_getTransactionCount` 和 `eth_getBalance` 检查，连续 5 个空账户即停止（不用 BIP44 的 20：每个账户 WASM 下要 0.5 s）。
- 缓存：派生出的公钥与地址写入加密金库，下次解锁无需重新生成；签名时再按需从种子重建私钥并在用后清零。
- 导出：支持导出单个账户的 `pqwallet` keystore（Argon2id + AES-256-GCM，现有格式），也支持导入外部 keystore 作为“独立账户”（不随助记词恢复，界面上明确标注）。

## 密钥库加密与锁定模型

金库只有一个加密对象，存在 `chrome.storage.local`；解密后的秘密只存在签名上下文的内存里，不写磁盘、不进入 popup 或网页。加密算法与 `pqwallet` keystore 一致（Argon2id + AES-256-GCM），两者对量子攻击都只受 Grover 平方根加速，256 位密钥仍有 128 位安全。

**金库格式**（JSON，`version: 1`）

- `kdf`：Argon2id，默认沿用 `pq.StandardKDF`（t=3、m=64 MiB、p=4）、随机 16 B salt。Go WASM 单线程，p=4 只影响结果不影响并行，解锁耗时目标 ≤ 2 s，超出则在创建时自动下调 t。M1 在 Chrome 157 的 WASM 中实测为 0.8–0.9 s，保留标准参数。
- `cipher`：AES-256-GCM，12 B 随机 nonce，每次重新加密都换 nonce；AAD = `"PQWALLET/VAULT/v1"`。
- 明文内容：BIP39 熵（不存助记词字符串）、可选 BIP39 口令、导入的独立私钥、硬件/二维码账户的公钥；账户名、地址等非秘密元数据放在金库外，锁定状态下也能显示余额。

**解锁与自动锁定**

1. 用户在 popup 输入密码 → 经 `runtime` 消息交给签名上下文（Chrome 为 offscreen 文档里的 Worker，见架构）。
2. 签名上下文跑 Argon2id、解密金库，把种子保留在内存；密码本身不保留。
3. Chrome 的 MV3 service worker 空闲 30 秒就会被终止，所以秘密不能放在 service worker 里；放在 offscreen 文档的 Worker 里，它的生命周期由扩展自己控制。
4. 自动锁定默认 15 分钟无操作（用 `chrome.alarms`），锁定时关闭 offscreen 文档，连同 Worker 和内存一起丢弃。浏览器重启、扩展更新后必然锁定。
5. 不在 `chrome.storage.session` 里存种子。它虽然只在内存、默认不对 content script 开放，但任何扩展页面都能读；只用它存“是否已解锁”和已授权站点的会话状态。

**存储容量**：Chrome `storage.local` 配额 10 MiB（可用 `unlimitedStorage` 解除）。金库只有几 KB；7.9 MB 的 WASM 随扩展包分发，不占配额。一笔 128s 交易约 8 KB，本地只存交易摘要（哈希、状态、金额），不存原始交易，因此不需要 `unlimitedStorage`。

**内存清零的局限**：Go WASM 和 JS 都有 GC，字节数组可以手动写零，但无法保证没有副本。对策是缩短解锁窗口、锁定时直接销毁整个 Worker，而不是依赖清零。

## DApp Provider API

Provider 遵循 [EIP-1193](https://eips.ethereum.org/EIPS/eip-1193) 的 `request({method, params})` 接口和事件，用 [EIP-6963](https://eips.ethereum.org/EIPS/eip-6963) 宣告自己；只提供链上真正能验证的签名，其余 ECDSA 方法一律返回 4200。

**注入与宣告**

- `inpage.js` 用 `content_scripts` 的 `"world": "MAIN"` 在 `document_start` 注入（Chrome 111+、Firefox 128+），另有一个隔离世界的 content script 做中继：页面 `postMessage` → 中继 → `runtime.Port` → service worker。
- 通过 `eip6963:announceProvider` 宣告，`info = {uuid, name: "PQ Wallet", icon, rdns}`（rdns 待定域名）；收到 `eip6963:requestProvider` 时重新宣告。
- 不抢占 `window.ethereum`：防止与 MetaMask 互相覆盖，也防止只认 ECDSA 的 DApp 误用。另外暴露 `window.pqchain`，并带 `isPQWallet: true`。

**方法表**

| 方法 | 处理 | 说明 |
| --- | --- | --- |
| `eth_requestAccounts` / `eth_accounts` | 钱包 | 弹出连接授权，按站点记录允许的账户 |
| `eth_chainId` / `net_version` | 钱包 | 当前网络 |
| `wallet_switchEthereumChain` / `wallet_addEthereumChain` | 钱包 | 添加前用 `pq_chainInfo` 确认对方是 PQ-Chain 节点 |
| `eth_sendTransaction` | 钱包 | 补全 nonce/gasPrice/gas（与 `PQWallet.populatePQ` 同逻辑），确认、签名、广播，返回交易哈希 |
| `pq_signTransaction` | 钱包 | 同上但不广播，返回 `{raw, hash, size}` |
| `pq_signMessage` | 钱包 | 对 32 字节哈希或 UTF-8 文本（先 keccak256）签名，上下文为 `PQCHAIN/EVM/v1/<chainId>`（绑定链 ID，签名在其他网络无效），返回 `{alg, publicKey, signature, precompileInput}`，可直接传给 0x…0901 |
| `pq_getPublicKey` | 钱包 | 返回已授权账户的 `{alg, publicKey}`，合约验签和线下验签都需要 |
| `pq_getCapabilities` | 钱包 | 支持的算法、预计签名耗时、账户类型（软件/二维码/硬件） |
| 只读 `eth_*`（`call`、`estimateGas`、`getBalance`、`getLogs` 等） | 转发 RPC | 从 service worker 发出，不暴露 RPC 地址给页面 |
| `eth_sign`、`personal_sign`、`eth_signTypedData*` | 拒绝 | 4200，错误信息指向 `pq_signMessage` |

**错误码与事件**：沿用 EIP-1193 的 4001 用户拒绝、4100 未授权、4200 不支持、4900/4901 断连；事件 `connect`、`disconnect`、`chainChanged`、`accountsChanged`，签名进度经 `message` 事件推送 `{type: "pq_signing", data: {requestId, stage}}`。签名要 2–5 s，DApp 不应对 `eth_sendTransaction` 设短超时。

**与 `sdk/js` 的兼容**

- 在 `sdk/js` 新增 `PQBrowserSigner`（ethers v6 `AbstractSigner`），与现有 `PQWallet` 对外接口一致：`sendTransaction` → `eth_sendTransaction`，`signTransaction` → `pq_signTransaction`，`signForContract` / `signTextForContract` → `pq_signMessage`，`signMessage` / `signTypedData` 如 `PQWallet` 一样报错。返回的 `TransactionResponse` 同样挂上 `NO_ECDSA` 占位签名。
- 现有 DApp 从私钥切到扩展只需换一行：`new PQWallet(key, provider)` → `new PQBrowserSigner(window.pqchain, provider)`，`ethers.Contract` 代码不动。
- ethers 自带的 `BrowserProvider.getSigner()` 发交易后会拉 `eth_getTransactionByHash` 解析，而节点返回的交易没有 v/r/s（只有 `sigAlg`、`publicKey`）。M1 实测确认会解析失败；provider 对读请求的返回统一经过 `extension/lib/ethcompat.js` 规范化后，ethers 可以正常使用（见“M1 已验证的问题”）。

## 交易签名流程与体验

核心思路：在用户阅读确认页的同时，就在后台 Worker 里开始签名（“预签名”）；用户点确认时签名多半已经算完，体感延迟接近 0。签名结果在用户批准前不离开 Worker，用户拒绝或修改参数就直接丢弃。

**流程**

1. DApp 调用 `eth_sendTransaction` → service worker 检查站点授权，补全 nonce、gasPrice、gas（含每笔 3000 gas 的验签附加费），打开确认窗口（`chrome.windows.create`，`type: "popup"`）。
2. 确认窗口展示解码后的交易：收款方、金额、合约方法（有 ABI 时解码）、手续费上限、交易大小（约 8 KB）。
3. 与此同时，service worker 把待签交易发给签名 Worker，开始预签名（128s：原生约 1.7 s，WASM 约 3.4 s）。
4. 用户点“确认”：签名已完成则立即广播；未完成则按钮变为进度环，显示剩余秒数（基于首次安装时本机实测的签名耗时）。
5. 用户修改 gas 或点“拒绝”：取消当前签名、丢弃结果；修改后重新预签名。
6. `eth_sendRawTransaction` 广播，向 DApp 返回交易哈希；popup 活动列表显示 pending → 确认。

**签名 Worker**

- Chrome：offscreen 文档（reason `WORKERS`）里创建一个专用 Web Worker 加载 `pqchain.wasm`。Firefox：MV3 后台是事件页而不是 service worker，可直接在后台页创建 Worker。
- 只开一个 Worker，签名请求排队。Go WASM 是单线程，每个实例常驻内存数十 MB，开多个收益不大；多笔交易（如 approve + swap）依次签名，并在确认页显示“第 1/2 笔”。
- service worker 与 offscreen 文档之间用长连接端口通信，签名期间 service worker 不会因空闲被回收（Chrome 114 起长连接端口可保活，单个请求上限 5 分钟，签名远低于此）。

**为什么不默认用 128f**：128f 原生签名仅 0.08 s，但签名 17,088 B，是 128s 的 2.2 倍，交易更大、链上存储更多。默认 128s 加预签名已能掩盖延迟；128f 作为高级选项，主要留给硬件钱包和高频机器人账户。

**后续优化（不在 MVP）**：SLH-DSA 超树最顶层的 XMSS 树对同一密钥固定不变，解锁后可缓存其节点，128s 每次签名约省 1/7 的计算；需要修改 CIRCL 的内部实现，并补充与 OpenSSL 的交叉校验。

## 网络配置

钱包内置 PQ-Chain 主网、测试网和本地开发网三个网络，用户可自定义；任何网络在添加和切换时都要通过 `pq_chainInfo` 握手，确认对方确实是 PQ-Chain 节点且 chainId 一致。

| 字段 | 说明 |
| --- | --- |
| `chainId` | 写入每笔交易的签名哈希，防跨链重放；也是派生路径的一级 |
| `rpcUrls` | 可配多个，失败自动切换；只允许 HTTPS（`localhost` 除外） |
| `nativeCurrency` | 名称、符号、小数位 |
| `blockExplorerUrls` | 可选 |
| `expectedGenesisHash` | 可选，内置网络必填；与 `eth_getBlockByNumber(0)` 比对，防止被引到同 chainId 的假节点 |
| `allowedAlgs` | 该网络接受的签名算法，取自 `pq_chainInfo` 的 `supportedAlgs`（同时读取 `blockPeriod`、`minGasPrice`） |

- DApp 调用 `wallet_addEthereumChain` 时必须弹窗确认；拒绝任何 chainId 与已知以太坊系网络冲突且握手失败的网络。
- RPC 请求一律从 service worker 发出，`host_permissions` 只申请内置节点域名，自定义节点用 `optional_host_permissions` 在添加时向用户申请。
- 余额和交易状态用轮询（仅在 popup 打开时，按 blockPeriod 间隔），不常驻 WebSocket，避免长期保活 service worker。

## 安全模型与威胁分析

安全边界：秘密只存在于签名 Worker；网页和 content script 只能发请求、拿到公开结果（地址、公钥、签名、交易哈希）；每一次签名都必须经过扩展自己的确认窗口。钱包不保护已被恶意软件完全控制的电脑，这类用户应使用二维码或硬件签名器。

| 威胁 | 对策 |
| --- | --- |
| 量子计算机伪造签名 | 全链只用 SLH-DSA，钱包也不生成任何 ECDSA 密钥；金库用 AES-256 + Argon2id，只受 Grover 平方根加速 |
| 恶意网页诱导签名 | 确认窗口由扩展创建，显示来源域名、解码后的调用和金额；无限额 approve 等高风险调用高亮警告；按站点授权账户 |
| 网页篡改 MAIN world 的 provider | inpage 脚本不含任何秘密，也不信任页面传来的 origin；来源以 `runtime.Port` 的 `sender.origin` 为准 |
| 跨域重放签名 | 交易签名带 FIPS 205 上下文 `PQCHAIN/TX/v1` 和 chainId；消息签名用 `PQCHAIN/EVM/v1/<chainId>`，两者不能互相冒充。建议 `pq_signMessage` 强制在哈希前加入 DApp 域名和 chainId（类似 EIP-4361） |
| 金库文件被窃后离线爆破 | Argon2id 64 MiB；创建时要求密码强度；建议使用 BIP39 口令 |
| 解锁状态下内存泄露 | 秘密只在 Worker，15 分钟自动锁定并销毁 Worker；不存入 `storage.session` |
| 恶意 RPC 节点 | 内置网络校验 genesis 哈希；签名内容（nonce、金额、收款方）全部在确认页展示，节点只能影响显示的余额，不能改签名内容 |
| 供应链攻击 | WASM 由仓库可重现构建，发布时公布 SHA-256；扩展打包锁定依赖，不加载远程代码（MV3 本身禁止） |
| 假冒钱包 / 调包 | 通过 Chrome Web Store 与 Firefox AMO 发布，官网公布扩展 ID；EIP-6963 的 `rdns` 只是自报名称，不能作为身份证明 |

**CSP**：`"extension_pages": "script-src 'self' 'wasm-unsafe-eval'; object-src 'self';"`。Chrome 与 Firefox 在 MV3 都允许 `wasm-unsafe-eval`（Firefox 102+、Chrome 103+），`unsafe-eval` 则会被 Chrome 拒绝安装。Go 的 `wasm_exec.js` 不使用 `eval`，需在 CI 中用严格 CSP 加载一次以确认。

**审计**：内测前做一次内部安全评审，公开发布前请外部机构审计扩展、派生方案和金库格式。

## 硬件钱包方案

结论：目前没有任何商用硬件钱包能为用户账户做 SLH-DSA 签名。第一步做气隙二维码签名器（不依赖厂商，约 4 人周）；第二步先在 Ledger 上实测 128f 签名耗时，再决定是否投入自研 Ledger 应用。

**厂商现状**（截至 2026-12）

- [Trezor Safe 7](https://trezor.io/guides/trezor-devices/trezor-safe-7/going-quantum-our-choices-for-trezor-safe-7-s-quantum-readiness)：“抗量子”指设备自身的启动与固件校验（SLH-DSA-128 + Ed25519 混合）和设备认证（ML-DSA-44），没有用户账户的 PQ 签名。
- [Ledger](https://www.ledger.com/blog-post-quantum-cryptography-ledger-sdk)：在 SDK/固件里以软件形式实现了 ML-KEM 和 ML-DSA，未见 SLH-DSA 设备支持。
- Keystone 等二维码钱包：未找到任何 PQ 签名支持；但其使用的 [BC-UR](https://github.com/BlockchainCommons/Research/blob/master/papers/bcr-2020-005-ur.md) 编码与算法无关，可直接复用。

**候选方案对比**

| 方案 | 做法 | 签名耗时 | 链上改动 | 工作量 | 建议 |
| --- | --- | --- | --- | --- | --- |
| A. 气隙二维码签名器 | 离线手机 App 或专用设备运行现有 Go 签名代码，扩展与它互扫动态二维码 | 原生 128s 约 1.7 s | 无 | 约 4 人周 | 第一步做 |
| B. 本地原生签名助手 | 扩展经 Native Messaging 调用本机 `pqwallet` 签名进程，可接 PKCS#11 HSM | 原生，比 WASM 快约 2 倍 | 无 | 约 2 人周 | 机构用户、HSM 对接 |
| C. 自研 Ledger 应用 | 在 Ledger 安全芯片上跑 SLH-DSA-SHAKE-128f，通过 WebHID 连接 | 待实测，估计十几秒到数十秒 | 无 | 约 8–12 人周 + Ledger 审核 | 先实测再决定 |
| D. 有状态哈希签名（LMS/XMSS）硬件账户 | 签名状态存在不可克隆的硬件中，签名快、更小 | 快 | 需新增算法 ID 和预编译 | 大 | 仅列为研究项 |

**A. 气隙二维码签名器**

1. 配对：签名器按 PQHD 路径导出账户列表（路径、算法、公钥、地址），扩展扫码后得到只读账户。因为没有 xpub，新增账户时要再扫一次。
2. 请求：扩展显示 `ur:pq-sign-request`（CBOR：requestId、chainId、路径、算法、未签名交易 RLP），普通转账不到 300 B，一张码即可。
3. 签名器自行解码并显示收款方、金额、手续费，用户确认后签名。
4. 响应：`ur:pq-signature` 只含 requestId + 7,856 B 签名（公钥已在配对时保存）。单张二维码理论上限约 2,953 B，但摄像头稳定识别应控制在每帧数百字节，即 128s 约 10–20 帧喷泉码，需实测扫描时间。128f 签名 17 KB，帧数翻倍，所以气隙方案默认 128s。
5. 扩展用 WASM 新增的 `assembleTransaction(unsigned, pubkey, sig)` 拼出原始交易、本地验签后广播。

**C. 自研 Ledger 应用**

- 内存够用：Ledger 应用 RAM 为 Nano S Plus 40 KB、Stax/Flex 36 KB、Nano X 28 KB（[SDK 链接脚本](https://github.com/LedgerHQ/ledger-secure-sdk/blob/master/target/nanos2/script.ld)），而 [pqm4](https://github.com/mupq/pqm4/blob/master/benchmarks.md) 中 SLH-DSA 签名栈用量约 2.5 KB。
- 速度是关键：pqm4 在 Cortex-M4 上 sphincs-shake-128s 签名约 245 亿周期、128f 约 11.8 亿周期。按 24 MHz 换算 128s 约 17 分钟，128f 约 49 s；安全芯片主频更高但未必有 Keccak 加速。因此硬件账户只用 128f，且必须先在真机实测；超过约 30 s 则只适合低频大额账户。
- 传输：扩展用 WebHID（Chrome 117+ 可在扩展 service worker 中使用，但 `requestDevice()` 必须在扩展页面里调用），17 KB 签名分成约 70 个 APDU 回传。
- 前提：上架 Ledger Live 需要通过 Ledger 审核，应尽早接洽；Ledger 的 [Vanadium](https://github.com/LedgerHQ/vanadium) 虚拟机可把内存加密换页到主机，是备选路线。
- 账户派生与软件钱包完全一致（同一助记词 + PQHD 路径），靠测试向量保证。

**D. 有状态哈希签名**：LMS/XMSS（NIST SP 800-208）比 SLH-DSA 快得多、签名更小，但每个一次性密钥只能用一次，状态一旦回滚（备份恢复、设备克隆）就会泄露密钥，与“用助记词恢复”的用户习惯冲突。它还需要在 `core/` 新增算法 ID 和预编译，适合作为机构冷钱包的研究项，不列入本期。

## 里程碑与工作量

按 1 名熟悉仓库的全职工程师估算：软件钱包内测版约 12 人周；二维码签名器和原生助手再加 6 人周，可在 M1 之后由第二人并行；Ledger 应用只有在真机实测 128f 签名不超过约 30 s 后才启动。

> 图：里程碑 · 软件钱包 5 步，硬件签名 3 项 + 1 个门槛（见在线文档 https://claude.ai/artifact/8REYroomYEFWEB4nKKAqcT）

各里程碑的验收标准：

- M0：PQHD v1 规范和至少 10 组测试向量合入仓库，Go 实现通过。
- M1：`crypto/pq/hd` + `cmd/pqwasm` 新增 `deriveAccount`、`assembleTransaction`；扩展能在 offscreen Worker 内解锁金库并签出一笔能上链的交易；完成 ethers `BrowserProvider` 兼容性测试。
- M2：从助记词创建与恢复、账户发现、多账户切换、转账、导入/导出 `pqwallet` keystore、网络管理。
- M3：EIP-1193/6963 provider、全部 `pq_*` 方法、确认窗口与预签名、`sdk/js` 的 `PQBrowserSigner` 及示例 DApp（ERC-20 转账 + PQVerify 合约验签）。
- M4：Firefox 版本通过同一套端到端测试；内部安全评审问题清零；以未上架（开发者模式）方式分发内测。
- M5–M7：见硬件钱包方案；M5 要求扩展与签名器完成一次 128s 交易往返，并记录扫码耗时。

## 风险与待决问题

最大的风险是 DApp 生态兼容：大多数现有前端默认 `window.ethereum` 和 ECDSA 消息签名，需要引导生态改用 EIP-6963 发现和 `pq_signMessage`。

**风险**

| 风险 | 影响 | 应对 |
| --- | --- | --- |
| DApp 依赖 `personal_sign` / EIP-712 登录与 permit | 这些功能无法使用 | 提供 `pq_signMessage` + PQVerify 合约示例和登录消息规范；在 FAQ 中说明 |
| ethers `BrowserProvider` 解析无 v/r/s 的交易失败 | 现成代码发交易后报错 | M1 已确认会失败；provider 用 `ethcompat.js` 补占位 v/r/s 和 `difficulty` 后通过；长期可在 `rpcapi` 直接返回占位字段 |
| 低端电脑 WASM 签名超过 5 s | 确认后等待明显 | 预签名掩盖阅读时间；提供本地原生助手（方案 B）；顶层树缓存优化 |
| WASM 7.9 MB 拖慢解锁与首次加载 | popup 打开慢 | WASM 只在签名 Worker 加载，popup 不加载；评估 TinyGo 或 `-ldflags=-s -w` 缩小体积 |
| 无 xpub，硬件/二维码账户新增需重新配对 | 体验比 MetaMask 差 | 配对时预先导出前 5 个账户 |
| Ledger 上 128f 签名过慢或审核不通过 | 方案 C 无法落地 | 以实测为门槛；二维码方案始终可用 |
| PQHD 是自定标准 | 其他钱包可能不兼容 | 公开规范和测试向量，一旦发布不再更改 v1 |
| Firefox 与 Chrome 后台模型不同 | 双份代码路径 | 把“签名宿主”抽象成一层：Chrome = offscreen + Worker，Firefox = 事件页 + Worker |

**M1 已验证的问题（2026-12-06）**

以下三个问题在设计阶段无法从文档确定，M1 用真实 Chrome 157 和本地 devnet 做了实测。测试脚本为 `test/e2e.sh`，完整数据见 [M1 结果](m1.md) 和证据日志 `test/evidence/m1-e2e-2026-12-06.log`。

1. **WASM 能否在扩展 service worker 中直接实例化**
   - 结论：不需要。签名核心只在 offscreen 文档（reason `WORKERS`）的专用 Worker 里加载，service worker 不加载 WASM。
   - 实测：Chrome 157 中扩展加载正常，Worker 内 WASM 加载 213–271 ms，后续创建金库、派生账户、签名均在该 Worker 中完成。
   - 影响：架构保持不变；service worker 被回收也不会丢失解锁状态。

2. **Argon2id 64 MiB 在 WASM 中的解锁耗时**
   - 结论：0.8–0.9 s，低于 2 s 的目标，保留标准参数（t=3、m=64 MiB、p=4），不需要自动下调。
   - 实测：首次解锁 800–854 ms，重新解锁 836–944 ms；同时派生一个 128s 账户约 0.7–0.8 s，签名一笔 128s 转账 4.9 s。测试时机器的磁盘和 CPU 被其他任务占用，签名耗时偏保守（同机原生 Go 签名 1.7 s）。
   - 影响：解锁体验可接受；签名耗时证实了预签名的必要性。

3. **ethers `BrowserProvider` 能否解析没有 v/r/s 的交易**
   - 结论：直接对接节点时不能，规范化后可以。
   - 实测（原始返回）：`signer.sendTransaction` 与 `provider.getTransaction` 报 “missing r”；`getBlock(n, true)` 因 `difficulty` 为 null 报错。`getNetwork`、`getBalance`、`waitForTransaction` 正常。
   - 实测（规范化后）：`extension/lib/ethcompat.js` 给交易补上占位 `v=27, r=s=1`（与 `sdk/js` `PQWallet` 的 `NO_ECDSA` 标记相同，不是有效的 ECDSA 签名），给区块补上 `difficulty=0`，`sigAlg`、`publicKey` 等真实字段不变。此后 `sendTransaction`、`wait`、`getTransaction`、`getBlock(…, true)` 全部通过，`signMessage` 按设计以 4200 拒绝。
   - 影响：M3 的 provider 对所有读请求套用 `ethcompat.js`。若希望区块浏览器等其他以太坊工具也能直接使用，可在链端 `rpcapi` 直接返回这些占位字段，需由链端决定。

**待决问题**

- [ ] 派生路径是否包含 chainId？包含则测试网与主网地址不同（更安全），不包含则与 MetaMask 习惯一致（同一地址跨网）。
- [ ] 扩展的正式名称、图标和 EIP-6963 `rdns` 域名。
- [ ] 是否提供“兼容模式”注入 `window.ethereum`（默认关闭）。
- [ ] `pq_signMessage` 的标准消息格式（类 EIP-4361），是否写成项目规范。
- [ ] 是否申请 SLIP-44 币种号，或继续使用独立的 `5051'` purpose。
- [ ] 气隙签名器的形态：手机 App（Go mobile）还是专用设备（如无网络的树莓派）。

## 参考资料

以下页面均于 2026-12-04 打开核对。

**Chrome 扩展（MV3）**

- [Manifest CSP](https://developer.chrome.com/docs/extensions/reference/manifest/content-security-policy)：`extension_pages` 最低策略含 `'wasm-unsafe-eval'`，`'unsafe-eval'` 拒绝安装
- [chrome.storage](https://developer.chrome.com/docs/extensions/reference/api/storage)：`local` 与 `session` 各 10 MiB；`session` 仅内存、重启清空、默认不对 content script 开放
- [Service worker 生命周期](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle)：空闲 30 s 终止、单请求 5 分钟、Chrome 114 长连接端口保活
- [Service worker 概述](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers)
- [chrome.offscreen](https://developer.chrome.com/docs/extensions/reference/api/offscreen)：`WORKERS` reason、同时只能有一个、仅支持 `runtime` API、Chrome 109+
- [content\_scripts](https://developer.chrome.com/docs/extensions/reference/manifest/content-scripts) 与 [chrome.scripting](https://developer.chrome.com/docs/extensions/reference/api/scripting)：`world: MAIN`
- [WebHID in extensions](https://developer.chrome.com/docs/extensions/how-to/web-platform/webhid)：Chrome 117+

**Firefox（MDN）**

- [background](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/background)：不支持 `service_worker`，MV3 使用非常驻事件页
- [content\_security\_policy](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/content_security_policy)：MV3 允许 `'wasm-unsafe-eval'`（Firefox 102+）
- [storage.local](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/storage/local)、[storage.session](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/storage/session)
- [browser-compat-data: content\_scripts](https://raw.githubusercontent.com/mdn/browser-compat-data/main/webextensions/manifest/content_scripts.json)：`world: MAIN` Firefox 128+、Chrome 111+

**标准**

- [EIP-1193](https://eips.ethereum.org/EIPS/eip-1193)、[EIP-6963](https://eips.ethereum.org/EIPS/eip-6963)
- [BC-UR（BCR-2020-005）](https://github.com/BlockchainCommons/Research/blob/master/papers/bcr-2020-005-ur.md)

**硬件与性能**

- [Trezor Safe 7 抗量子设计](https://trezor.io/guides/trezor-devices/trezor-safe-7/going-quantum-our-choices-for-trezor-safe-7-s-quantum-readiness)
- [Ledger 后量子 SDK](https://www.ledger.com/blog-post-quantum-cryptography-ledger-sdk)、[Ledger secure SDK 链接脚本](https://github.com/LedgerHQ/ledger-secure-sdk/blob/master/target/nanos2/script.ld)、[Vanadium](https://github.com/LedgerHQ/vanadium)
- [pqm4 benchmarks](https://github.com/mupq/pqm4/blob/master/benchmarks.md)
- [MetaMask Snaps 上架暂停说明](https://docs.metamask.com/snaps/how-to/get-allowlisted/)

**项目内**

- [MetaMask Snap 设计](https://claude.ai/artifact/KJDgGnNcLBQ6DXgEQCw7PQ)、[项目 FAQ](https://claude.ai/artifact/XGXVhKoP3rdUx3cAkPthn9)
- 仓库：`crypto/pq/pq.go`（`KeyFromSeed`、地址派生）、`crypto/pq/keystore.go`、`cmd/pqwasm`、`sdk/js/index.js`、`rpcapi/pq.go`（`pq_chainInfo`）
