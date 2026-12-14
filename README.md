# PQ Wallet

PQ-Chain 的抗量子浏览器扩展钱包（只支持 SLH-DSA 账户）。本仓库存放钱包的全部代码和文档。

- **使用手册（带截图）：[docs/使用手册.md](docs/使用手册.md)**
- **User manual (English, with screenshots): [docs/user-manual.md](docs/user-manual.md)**
- 设计方案：[docs/design.md](docs/design.md)（在线版含架构图和里程碑图：https://claude.ai/artifact/8REYroomYEFWEB4nKKAqcT）
- PQHD v1 派生规范：[docs/pqhd-v1.md](docs/pqhd-v1.md)
- 组件之间的关系：[docs/组件之间的关系.md](docs/组件之间的关系.md)
- 离线签名器工作原理：[docs/离线签名器工作原理.md](docs/离线签名器工作原理.md)
- 本机签名助手工作原理：[docs/本机签名助手工作原理.md](docs/本机签名助手工作原理.md)
- 四种签名方式比较：[docs/签名方式比较.md](docs/签名方式比较.md)
- M1 结果与实测数据：[docs/m1.md](docs/m1.md)
- M2 结果：[docs/m2.md](docs/m2.md)
- M3 结果（DApp 接口、预签名）：[docs/m3.md](docs/m3.md)
- M5 结果（二维码离线签名器）：[docs/m5.md](docs/m5.md)
- M6 结果（本机签名助手）：[docs/m6.md](docs/m6.md)
- M7 Ledger 可行性评估：[docs/m7-ledger.md](docs/m7-ledger.md)
- M4 结果（Firefox、安全评审、打包）：[docs/m4.md](docs/m4.md)、[安全评审](docs/security-review.md)、[内测安装说明](docs/install.md)
- 链端仓库：`../pure-pq-chain`（共识、交易格式、`crypto/pq`、`cmd/pqwasm`）

## 目录

- `extension/`：MV3 扩展（service worker、offscreen 文档、签名 Worker、弹窗）
- `cmd/walletwasm/`：签名核心，编译为 `extension/wasm/wallet.wasm`
- `vault/`、`session/`、`txbuild/`：金库加密、解锁会话、交易构造
- `sdk/pqbrowser.js`：DApp 用的浏览器 SDK（EIP-6963 发现、`PQBrowserSigner`）
- `examples/dapp/`：示例 DApp
- `pqmsg/`：PQ 消息签名格式
- `ur/`、`airgap/`：二维码离线签名协议（BC-UR 喷泉码）
- `cmd/pqsigner/`、`signer/`：命令行和网页离线签名器
- `cmd/pqmnemonic/`、`scripts/new_mnemonic.sh`：在本机生成新助记词
- `cmd/pqwallet-host/`：本机签名助手（Native Messaging）
- `bip39/`：BIP39 英文助记词（官方测试向量）
- `pqhd/`：PQHD v1 派生；`pqhd/testdata/pqhd-v1.json` 为测试向量
- `cmd/pqhd-vectors/`：重新生成测试向量
- `scripts/check_pqhd_vectors.py`：只用 Python 标准库的独立校验

## 构建与测试

需要 Go 1.25，并在同级目录检出 `pure-pq-chain`（`go.mod` 用 replace 指向 `../pure-pq-chain`）。

```bash
go test ./...
python3 -I scripts/check_pqhd_vectors.py
scripts/build.sh      # 生成 extension/wasm/，之后在 chrome://extensions 加载 extension/
                      # 同时重新生成 release/：Chrome、Firefox、网页签名器安装包（按提交号命名）和 SHA256SUMS
test/e2e.sh           # devnet + Chrome 和 Firefox（钱包、DApp、离线签名器、空闲）+ ethers 兼容性
                      # MANUAL=1 重新生成使用手册截图（docs/img/manual、docs/img/manual-en）
```

状态：M0–M6 已完成；M7（自研 Ledger 应用）完成可行性评估和软件侧派生，真机测量门槛尚未执行（需要 Ledger 设备）。（2026-12-07）
