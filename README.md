# PQ Wallet

PQ-Chain 的抗量子浏览器扩展钱包（只支持 SLH-DSA 账户）。本仓库存放钱包的全部代码和文档。

- 设计方案：[docs/design.md](docs/design.md)（在线版含架构图和里程碑图：https://claude.ai/artifact/8REYroomYEFWEB4nKKAqcT）
- PQHD v1 派生规范：[docs/pqhd-v1.md](docs/pqhd-v1.md)
- 组件之间的关系：[docs/组件之间的关系.md](docs/组件之间的关系.md)
- M1 结果与实测数据：[docs/m1.md](docs/m1.md)
- M2 结果：[docs/m2.md](docs/m2.md)
- M3 结果（DApp 接口、预签名）：[docs/m3.md](docs/m3.md)
- 链端仓库：`../pure-pq-chain`（共识、交易格式、`crypto/pq`、`cmd/pqwasm`）

## 目录

- `extension/`：MV3 扩展（service worker、offscreen 文档、签名 Worker、弹窗）
- `cmd/walletwasm/`：签名核心，编译为 `extension/wasm/wallet.wasm`
- `vault/`、`session/`、`txbuild/`：金库加密、解锁会话、交易构造
- `sdk/pqbrowser.js`：DApp 用的浏览器 SDK（EIP-6963 发现、`PQBrowserSigner`）
- `examples/dapp/`：示例 DApp
- `pqmsg/`：PQ 消息签名格式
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
test/e2e.sh           # devnet + 真实 Chrome（钱包、DApp）+ ethers 兼容性；SHOTS=1 另存截图
```

状态：M0–M3 已完成（2026-12-06）。
