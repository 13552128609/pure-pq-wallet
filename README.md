# PQ Wallet

PQ-Chain 的抗量子浏览器扩展钱包（只支持 SLH-DSA 账户）。本仓库存放钱包的全部代码和文档。

- 设计方案：[docs/design.md](docs/design.md)（在线版含架构图和里程碑图：https://claude.ai/artifact/8REYroomYEFWEB4nKKAqcT）
- PQHD v1 派生规范：[docs/pqhd-v1.md](docs/pqhd-v1.md)
- 链端仓库：`../pure-pq-chain`（共识、交易格式、`crypto/pq`、`cmd/pqwasm`）

## 目录

- `bip39/`：BIP39 英文助记词（官方测试向量）
- `pqhd/`：PQHD v1 派生；`pqhd/testdata/pqhd-v1.json` 为测试向量
- `cmd/pqhd-vectors/`：重新生成测试向量
- `scripts/check_pqhd_vectors.py`：只用 Python 标准库的独立校验

## 构建与测试

需要 Go 1.25，并在同级目录检出 `pure-pq-chain`（`go.mod` 用 replace 指向 `../pure-pq-chain`）。

```bash
go test ./...
python3 -I scripts/check_pqhd_vectors.py
```

状态：M0（PQHD v1 规范、测试向量、Go 实现）已完成。
