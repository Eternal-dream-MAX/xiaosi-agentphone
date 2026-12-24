# Xiaosi-AgentPhone 号码管理台

<img src="public/brand-mark.svg" width="80" height="80" alt="">

用中文查看自己的 AgentPhone 号码、短信、通话和用量。v1.1.0 桌面版可编辑并确认发送短信、发起或结束语音 Agent 外呼，并用中文管理子账号及查看用量。仍不购买号码、释放号码或充值。余额、银行卡和自动充值仍在 [AgentPhone 官方后台](https://agentphone.ai/dashboard) 管理。

**这是非官方客户端，由 Xiaosi 独立维护。** 不提供号码销售、代注册或充值服务。客户端按 MIT 开源；AgentPhone 服务及资费仍以其官方说明为准。

## 下载 v1.1.0 正式版

[v1.1.0 下载页及 SHA-256 校验清单](https://github.com/Eternal-dream-MAX/xiaosi-agentphone/releases/tag/v1.1.0)。解压后双击打开独立窗口；不必装 Node.js，也不用打开终端。只有主动点击官方设置、充值或官方帮助链接，才会打开系统浏览器。

| 平台 | 选择下载包 | 打开方式 |
| --- | --- | --- |
| macOS 13.5+ | [Apple Silicon（M 系列）](https://github.com/Eternal-dream-MAX/xiaosi-agentphone/releases/download/v1.1.0/Xiaosi-AgentPhone-1.1.0-Mac-Apple-Silicon.zip) 或 [Intel](https://github.com/Eternal-dream-MAX/xiaosi-agentphone/releases/download/v1.1.0/Xiaosi-AgentPhone-1.1.0-Mac-Intel.zip) | 解压后双击 **Xiaosi-AgentPhone 号码管理台.app** |
| Windows 11（64 位） | [x64（Intel / AMD）](https://github.com/Eternal-dream-MAX/xiaosi-agentphone/releases/download/v1.1.0/Xiaosi-AgentPhone-1.1.0-Windows-X64.zip) 或 [ARM64](https://github.com/Eternal-dream-MAX/xiaosi-agentphone/releases/download/v1.1.0/Xiaosi-AgentPhone-1.1.0-Windows-ARM64.zip) | 点「全部解压缩」，保持整个文件夹，双击 **Xiaosi-AgentPhone 号码管理台.exe** |

使用 ** → 关于本机** 或 **Windows 设置 → 系统 → 关于 → 系统类型** 确认架构。请下载对应的独立桌面包，而非仓库的 Source code ZIP。桌面版内置 Electron，下载前可在发布页核对大小。如只需要原来的只读版，可下载 [v1.0.0](https://github.com/Eternal-dream-MAX/xiaosi-agentphone/releases/tag/v1.0.0)。

## 首次连接

1. 想先看看可以点 **先看演示**；演示号码和通信记录都是虚构的，不访问 AgentPhone。
2. 查看自己号码时，先用原注册邮箱到 [AgentPhone 官网页面](https://agentphone.ai/settings) 登录。
3. 在 **Settings → API Keys** 复制对应项目的密钥，粘贴到中文工作台并点 **连接我的号码**。不在本机界面填写邮箱、验证码或支付信息。

断开连接会清除本次密钥及已加载的数据；重新启动后需要再次连接。用完点页面底部「退出应用」，或关闭桌面窗口。不要把密钥发到聊天、GitHub、截图或工单中。Mac 版未做 Developer ID 签名和 Apple 公证，Windows 版没有本项目的 Authenticode 发布者签名，初次打开可能有系统提示。请核对文件来自本仓库的 Releases，并按发布页 SHA256SUMS.txt 核对文件，不要关闭系统安全防护。[Apple 首次打开说明](https://support.apple.com/zh-cn/102445)。

## 源码开发

需要 Node.js 22 或更新版本，无需安装依赖：

```bash
npm test
npm start
```

按终端输出打开本机地址。源码模式默认使用演示数据；与桌面版不同，源码模式仍然在浏览器打开。原有开发启动器也可运行 `bash ./打开中文管理台.command`，用不回显输入传递本次密钥。源码模式不允许真实通信写操作；不要用于多人共享、中继或公网服务。回环绑定不是访问控制；有真实数据时推荐用进程级会话保护的下载版。

## 能看到哪些数据

| 页面 | 内容 | 边界 |
| --- | --- | --- |
| 号码 | 当前号码、状态和官方提供的到期／能力信息 | 最多读取 100 个；不买号、不释放号码 |
| 短信 | 所选号码的近期收发记录、方向、正文 | 最多读取 100 条；v1.1.0 桌面版支持已开通的标准号码编辑、发送单收件人文本 SMS，不加载附件 |
| 通话 | 所选号码的通话记录、方向、状态和时长 | 最多读取 100 条；v1.1.0 桌面版支持已绑定 Agent 的外呼及结束请求，不展示录音或转写 |
| 用量 | 官方返回的项目用量和号码配额 | **不是余额或账单** |
| 官方后台 | 登录、充值、核对账单、设置自动充值 | 中文应用不收集支付信息 |

短信的本机搜索仅针对已加载的记录，不会展开敏感正文。未知状态与缺失数据不会显示成零。选错项目时，先到官方后台确认对应号码，再换正确密钥；不需要为排查付款、发送短信或拨打电话。

下载版只监听 `127.0.0.1`；密钥仅存于运行中的服务内存，真实数据只从 AgentPhone 官方 API 通过 HTTPS 读取；仅在受会话保护的桌面版内，通过独立确认的固定 POST 路径发送短信、外呼或结束外呼，不向其他站点转发。记录与密钥不会作为应用配置保存。若他人已看到密钥，请到官方后台撤销或轮换。官方：[API 鉴权](https://docs.agentphone.ai/authentication)、[使用与计费](https://docs.agentphone.ai/usage)。

项目的界面研究见 [设计调研与取舍](docs/UX-RESEARCH.md)。自动化测试使用演示和本机模拟 AgentPhone 数据，不登录真实账号。

## v1.1.0 的短信与外呼

- **短信**：选择标准 SMS 号码，编辑单个带国家区号（E.164）的收件人和 1–1600 字符文本；也可从已有记录点击「编辑回复」。向美国号码发短信前，核对当前主／子账号、发件号码和该范围已有的登记。登记通过不等于该号码已激活；请确认该号码的 outboundSms 为 enabled，不要因暂不可发而重复付费登记。先预览，再明确确认发送。官方受理不代表送达。
- **语音 Agent 外呼**：选择已绑定语音 Agent 的标准号码，预览主叫和目的号码及 Agent 标识，再确认外呼。使用该 Agent 的原有配置；不启用本机麦克风、不建立 SIP、不自动创建或绑定 Agent。真人软电话需要官方额外开通 SIP 并配置独立语音平台。本客户端可对当前号码的正在进行的外呼提出结束请求；服务端异步更新最终状态，关闭应用不会挂断。每次外呼请求关闭音频录音，官方仍可能捕获转写。
- 真实操作可能扣除账户余额，按目的地、分段、语音模式和时长计费，须在官方后台核对。外呼还可能因资金、并发、运营商限制而不可用。网络异常时先查记录，不自动重发/重拨。单次确认不可重复提交，但服务商可能已经执行，记录为空也不能证明未执行。同一连接会话中，切换页面、号码或刷新不会解除结果未确认的提醒；须明确确认已核对并知悉后续操作可能再次计费，才能从新草稿开始。退出、重新连接或重启不保留此提醒。
- 演示通信只更新本机内存中的虚构记录，不访问 AgentPhone 或产生费用。模拟号码 0146 未启用短信，切换到 0191 可演示发送。源码浏览器只开放模拟通信；真实通信必须使用有独立会话授权的桌面运行模式。单次预览 120 秒有效，切换账号或过期失效；服务端在提交前重新核验号码并一次性消费确认凭证。
- 官方文档：[短信](https://docs.agentphone.ai/documentation/guides/messages)、[语音](https://docs.agentphone.ai/documentation/guides/calls)、[SIP](https://docs.agentphone.ai/sip-trunking)、[计费](https://docs.agentphone.ai/usage)。

## 许可与反馈

项目代码按 [MIT](LICENSE) 发布。桌面版自带 Electron/Chromium，第三方组件的许可证随压缩包分发。MIT 许可不代表 AgentPhone 授权、赞助或背书。

欢迎提交 Issue，注明系统版本、架构、应用版本、是否在演示模式以及复现步骤。请勿上传真实号码、短信正文、录音链接、API Key 或未打码的截图。

## 中文设置中心

打开左侧「设置」。点「先看演示」可在本机练习：创建子账号 → 重命名 → 切入子账号 → 返回默认账号。每次修改先核对预览再确认。切换的是**应用的工作范围**，不是官网的登录状态。一个主账号的钱包可能供多个子账号共用。

| 设置区 | 可以在应用里做什么 | 哪些操作需到官网 |
| --- | --- | --- |
| 个人资料 · Profile | 查看密钥所属账号 ID，不推断个人身份 | 查看姓名、邮箱 |
| 项目 · Project | 区分默认账号与子账号，预览里标明范围 | 核对项目名称和标识、Rename（重命名主项目） |
| 子账号 · Sub-Accounts | 已核对的列表、创建、改名、切换、返回；创建日期仅在官方提供时显示 | 删除指定子账号：从列表里的链接打开 Settings，在官网重新核对目标与后果 |
| 团队 · Team | 中文指引，不读取人员名单 | 查看成员、角色和加入日期，按邮箱邀请 |
| 密钥 · API Keys | 使用已有密钥连接，不显示或储存其值 | 掩码列表、创建日期、New Key 创建、Revoke 撤销 |
| 危险区域 · Danger Zone | 说明永久影响，不提供本地删除账户按钮 | 核对并删除整个账户：会释放账户下的全部电话号码 |

**账单和用量是独立功能。** 在设置页还可查当前范围固定近 30 日/6 月的通信计数；缺失不是零，计数不是费用。充值、银行卡、自动充值、录音加购和收据仍到官方后台的 Billing。未经核实不会显示任何余额、费率或卡片资料。

页面依据、API 界限、数据隔离和可以自行重复的验收步骤见 [设置能力与验收](docs/SETTINGS.md)。
