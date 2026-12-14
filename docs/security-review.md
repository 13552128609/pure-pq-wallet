# 内部安全评审（M4）

日期：2026-12-06。范围：`extension/` 全部代码，以及 `cmd/walletwasm`、`session`、`vault`、`txbuild`、`pqhd`、`pqmsg`。链端仓库的 `crypto/pq` 和 `core/types` 只作参考，不在评审范围内。

评审由一个独立的审查代理逐个代码路径完成，事先没有告诉它设计者的结论。报告的每条问题都对照代码复核过，全部属实，并已修复。下表的“回归测试”列出在端到端测试中复现该问题的检查。

## 结论

没有发现任何路径能让网页、其他扩展或恶意节点读到秘密，或在用户毫不知情的情况下取得签名。但有几处“用户确认的内容”与“实际执行的操作”不一致，以及一处可被渲染进程被攻破的网页绕过确认的通道。这些都已修复。

## 问题与修复

| 编号 | 严重度 | 问题 | 修复 | 回归测试 |
| --- | --- | --- | --- | --- |
| M1 | 中 | `wallet_addEthereumChain`：网站声称添加 chainId 999，实际给出一个代理真实链的恶意节点（返回 7777 和真实创世哈希）；钱包先保存并切换到该网络，之后才发现 chainId 不符。结果是用户的 7777 网络被换成攻击者的节点 | `addNetwork` 在保存前核对节点 chainId 与请求一致；网站不能为钱包已有的 chainId 再添加网络；网站添加网络后不自动切换 | `addEthereumChain whose node reports another chainId is not saved and does not switch` |
| M2 | 中 | 弹窗转账直接使用节点报出的 gas 价格和 gas 上限，签名前不显示手续费；恶意节点可以把余额全部变成手续费 | 弹窗转账改为使用与 DApp 相同的确认窗口（显示最高手续费、Nonce，并预签名）；所有交易的 gas 价格不得超过链最低价（`pq_chainInfo.minGasPrice`）的 100 倍，gas 上限必须在 21000 到 3000 万之间 | `popup send shows fee and nonce before signing` |
| M3 | 中 | Chrome 的 offscreen 文档把任何 `target: "offscreen"` 消息转给签名 Worker，不检查发送者；内容脚本也能向扩展页面发消息，被攻破的网页渲染进程可以直接调用签名 | offscreen 只接受本扩展 `background.js` 发出、且不来自标签页的消息 | 端到端测试中所有签名都经后台转发并通过，说明合法通道未受影响；伪造发送者需要被攻破的渲染进程，无法在测试中构造 |
| M4 | 中 | 确认窗口把 `transferFrom` 的转出方显示成接收方，把接收方地址当作数量 | 按方法逐个解码参数：`transfer`、`approve`、`transferFrom` 分别显示各自的参数名和值；调用数据长度不符时给出警告 | `transferFrom shows from, to and amount` |
| L1 | 低 | 没有 `0x` 前缀的 `data` 在窗口中显示为“未知方法”，但 Go 端照常解码为真实调用 | `data` 必须是 `0x` 开头的偶数位十六进制，否则以 -32602 拒绝；显示与签名使用同一个规范化后的值 | `data without 0x prefix is refused (-32602)` |
| L2 | 低 | 多个交易请求在进入确认队列之前就各自取了 nonce，会拿到相同的 nonce | nonce 和 gas 改为在确认队列内、上一笔交易广播之后才获取 | 队列顺序由下一条修复保证 |
| L3 | 低 | 用户点了确认、签名尚未完成时关闭窗口，网站收到“拒绝”，但交易仍被广播 | 用户确认后关闭窗口不再视为拒绝，网站收到真实结果 | `immediate approve waits for the signature, then sends` |
| L4 | 低 | 窗口每 700 ms 刷新一次，会重新启用已点过的确认按钮；连点两次会执行两次 | 页面记录已提交状态；后台的 `resolvePending` 对同一请求只执行一次 | — |
| L5 | 低 | 确认期间切换网络，为链 A 签名的交易会被发往链 B 的节点 | 广播前核对当前网络的 chainId 与交易一致，并重新核对创世哈希 | — |
| L6 | 低 | 未连接的网站可以排队无数个确认请求；网页关闭后排队的请求仍会弹窗，确认后仍会执行 | 每个网站同时只能有一个待确认请求（第二个返回 -32002）；网页断开时取消其未确认的请求 | `second request while one is pending is refused (-32002)` |
| L7 | 低 | 消息签名的确认窗口不显示签名账户和网络 | 窗口显示签名账户和网络；锁定时在解锁后确定 | `message shown as text` |
| L8 | 低 | 导出 keystore 的新密码只要求非空 | 至少 8 个字符（与钱包密码相同） | Go 单元测试 `TestImportExportKeystore` |
| I1 | 提示 | 未连接的网站可以通过钱包的只读方法和 `eth_sendRawTransaction` 访问本机节点，绕过浏览器的 CORS 和私有网络访问限制 | 只读和广播方法只对已连接的网站开放（`eth_chainId`、`net_version` 除外） | `unconnected site cannot use the wallet's node (4100)` |

## 评审确认无问题的部分

- 后台只接受本扩展页面的消息；其他扩展只能到达未注册的 `onMessageExternal`。
- 网站身份取自端口的 `sender.origin`（或 URL），不取自网页数据；内容脚本只注入顶层页面。
- 没有 `web_accessible_resources`，网页无法嵌入或打开确认窗口；扩展页面 CSP 为 `script-src 'self' 'wasm-unsafe-eval'`。
- 确认窗口和弹窗只用 `textContent` 渲染，没有 HTML 注入。
- 预签名的结果在用户确认前不会离开后台。
- 签名核心核对 `from` 与密钥一致；节点返回的交易哈希与本地计算值比对。
- 交易签名域 `PQCHAIN/TX/v1` 与消息签名域 `PQCHAIN/EVM/v1/<chainId>`（加 `\x19` 前缀）分离，二者不能互相重放；盲签哈希有醒目警告。
- PQHD 每一级都是强化派生，有域标签和范围检查。
- 金库：Argon2id + AES-GCM 并带附加数据；篡改的 KDF 参数被限制在合理范围；所有需要密码的操作都重新解密金库。
- 创世哈希在切换网络和每次发送前核对；非本机节点必须使用 HTTPS。
- 锁定会结束签名 Worker（Chrome 关闭 offscreen 文档）。

## 已知限制（不在本轮修复）

- Go 和 JS 都有垃圾回收，内存中的秘密无法保证被彻底清除；对策是缩短解锁时间窗口，并在锁定时销毁整个 Worker。
- 文本消息的签名不绑定 chainId 和网站来源（与 EIP-191 相同），一个网站拿到的签名可以在另一个网站使用。若需要绑定，应在项目的登录消息规范（类 EIP-4361）中写入域名和 chainId，这仍是设计文档中的待决问题。
- 存储中的账户地址等公开数据不会重新派生校验。能写入浏览器扩展存储的攻击者可以篡改显示的收款地址，但无法用它签名。这需要本机权限，超出扩展的威胁模型。
- offscreen 发送者检查无法在自动化测试中构造攻击来验证（需要被攻破的渲染进程）。
