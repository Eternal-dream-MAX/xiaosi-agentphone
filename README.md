# Xiaosi-AgentPhone 号码管理台

<img src="public/brand-mark.svg" width="80" height="80" alt="">

用中文查看自己的 AgentPhone 号码、短信、通话和用量。应用在本机运行，只读：不发送短信、拨号、买号码、释放号码或充值。余额、银行卡和自动充值仍在 [AgentPhone 官方后台](https://agentphone.ai/dashboard) 管理。

**这是非官方客户端，由 Xiaosi 独立维护。** 不提供号码销售、代注册或充值服务。客户端按 MIT 开源；AgentPhone 服务及资费仍以其官方说明为准。

## 下载 v1.0.0

[在 GitHub Releases 下载首个公开版](https://github.com/Eternal-dream-MAX/xiaosi-agentphone/releases)。双击打开独立窗口；不必装 Node.js，也不用打开终端。只有主动点击官方设置、充值或官方帮助链接，才会打开系统浏览器。

| 平台 | 选择下载包 | 打开方式 |
| --- | --- | --- |
| macOS 13.5+ | Apple Silicon（M 系列）或 Intel | 解压后双击 **Xiaosi-AgentPhone 号码管理台.app** |
| Windows 11（64 位） | x64（Intel / AMD）或 ARM64 | 点「全部解压缩」，保持整个文件夹，双击 **Xiaosi-AgentPhone 号码管理台.exe** |

使用 ** → 关于本机** 或 **Windows 设置 → 系统 → 关于 → 系统类型** 确认架构。请下载对应的独立桌面包，而非仓库的 Source code ZIP。桌面版内置 Electron，下载文件约 121–159 MB。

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

按终端输出打开本机地址。源码模式默认使用演示数据；与桌面版不同，源码模式仍然在浏览器打开。原有开发启动器也可运行 `bash ./打开中文管理台.command`，用不回显输入传递本次密钥。源码模式不要用于多人共享、中继或公网服务。回环绑定不是访问控制；有真实数据时推荐用进程级会话保护的下载版。

## 能看到哪些数据

| 页面 | 内容 | 边界 |
| --- | --- | --- |
| 号码 | 当前号码、状态和官方提供的到期／能力信息 | 最多读取 100 个；不买号、不释放号码 |
| 短信 | 所选号码的近期收发记录、方向、正文 | 最多读取 100 条；不发送、不加载附件 |
| 通话 | 所选号码的通话记录、方向、状态和时长 | 最多读取 100 条；不外呼、不展示录音或转写 |
| 用量 | 官方返回的项目用量和号码配额 | **不是余额或账单** |
| 官方后台 | 登录、充值、核对账单、设置自动充值 | 中文应用不收集支付信息 |

短信的本机搜索仅针对已加载的记录，不会展开敏感正文。未知状态与缺失数据不会显示成零。选错项目时，先到官方后台确认对应号码，再换正确密钥；不需要为排查付款、发送短信或拨打电话。

下载版只监听 `127.0.0.1`；密钥仅存于运行中的服务内存，真实数据只从 AgentPhone 官方 API 通过 HTTPS GET 读取，不向其他站点转发。记录与密钥不会作为应用配置保存。若他人已看到密钥，请到官方后台撤销或轮换。官方：[API 鉴权](https://docs.agentphone.ai/authentication)、[使用与计费](https://docs.agentphone.ai/usage)。

项目的界面研究见 [设计调研与取舍](docs/UX-RESEARCH.md)。自动化测试使用演示和本机模拟 AgentPhone 数据，不登录真实账号。

## 许可与反馈

项目代码按 [MIT](LICENSE) 发布。桌面版自带 Electron/Chromium，第三方组件的许可证随压缩包分发。MIT 许可不代表 AgentPhone 授权、赞助或背书。

欢迎提交 Issue，注明系统版本、架构、应用版本、是否在演示模式以及复现步骤。请勿上传真实号码、短信正文、录音链接、API Key 或未打码的截图。
