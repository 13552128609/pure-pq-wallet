# 内测安装说明

PQ Wallet 目前以未上架的开发者模式分发，仅供内部测试。**不要在测试版中存放有价值的资产。**

## 获取安装包

在仓库根目录运行：

```bash
scripts/build.sh
```

每次构建都会重新生成 `release/` 中的安装包（目录里的其他文件不受影响）：

| 文件 | 用途 |
| --- | --- |
| `pqwallet-chrome-<提交号>.zip` | Chrome、Edge、Brave 等 Chromium 浏览器（需 116 或更高版本） |
| `pqwallet-firefox-<提交号>.zip` | Firefox（需 128 或更高版本） |
| `pqsigner-web-<提交号>.zip` | 离线网页签名器，在从不联网的设备上使用（见使用手册第 9 节） |
| `SHA256SUMS` | 上面三个安装包的 SHA-256 校验值 |

`<提交号>` 是构建时 Git 提交号的前 12 位。工作区有未提交的修改时，后面会加 `-dirty`，这种包不要分发。只想编译、不打包时用 `SKIP_RELEASE=1 scripts/build.sh`。

版本号写在扩展的 `manifest.json` 里（安装后在扩展管理页可见）；GitHub 发布用 `v0.8.0` 这样的标签区分版本。

分发时请同时提供 `SHA256SUMS`，测试人员安装前在安装包所在目录运行 `sha256sum -c SHA256SUMS` 核对。构建是可复现的：同一提交、同一 Go 版本下，任何人构建都应得到相同的校验值。

## Chrome

1. 把 `pqwallet-chrome-<提交号>.zip` 解压到一个固定的目录（之后不要移动或删除它）。
2. 打开 `chrome://extensions`，打开右上角的“开发者模式”。
3. 点“加载已解压的扩展程序”，选择解压后的目录。
4. 点工具栏的拼图图标，把 PQ Wallet 固定到工具栏。

升级：解压新版本覆盖同一目录，然后在 `chrome://extensions` 中点 PQ Wallet 的刷新按钮。钱包数据保存在浏览器中，不会因升级丢失；但**删除扩展会清除钱包数据**，删除前请确认已备份助记词。

## Firefox

1. 打开 `about:debugging#/runtime/this-firefox`。
2. 点“临时载入附加组件”，选择 zip 文件（或解压后目录中的 `manifest.json`）。

临时附加组件在 Firefox 重启后会被移除，钱包数据也随之清除。长期测试需要经 Mozilla 签名（AMO 非公开发布）后安装，这一步尚未进行。

## 首次使用

1. 点击工具栏中的 PQ Wallet 图标。
2. 新建钱包：生成 24 词助记词并抄写在纸上，按提示输入其中一个词确认，再设置至少 8 个字符的解锁密码。
   恢复钱包：输入已有的助记词；连接网络后会自动找回使用过的账户。
3. 在“网络”页添加节点的 RPC 地址。本机节点可用 `http://127.0.0.1:<端口>`；远程节点必须是 HTTPS，浏览器会请求访问该站点的权限。
4. 钱包空闲 15 分钟后自动锁定。

## 给 DApp 开发者

- 钱包通过 EIP-6963 宣告自己（`rdns` 暂定 `org.wanchain.pqwallet`），并提供 `window.pqchain`；不会占用 `window.ethereum`。
- 浏览器 SDK：`sdk/pqbrowser.js`（依赖 ethers v6），示例见 `examples/dapp/`。
- 支持的方法、消息签名格式和错误码见 [M3 结果](m3.md)。

## 反馈问题时请附上

- 浏览器和版本、扩展版本（`chrome://extensions` 或 `about:addons` 中可见）；
- 操作步骤和看到的提示；
- 不要发送助记词、密码或 keystore 文件。
