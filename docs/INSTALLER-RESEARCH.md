# v1.2 安装、长效连接和隐私：依据与验收决策

范围：非官方单机中文号码管理台。调研日 2026-12-24；开源项目是设计参考，不是依赖清单。论文不是本产品的使用者研究，星标和 SHA-256 都不是安全证明。六个功能页的设计依据另见 [中文工作台 UX 研究](UX-RESEARCH.md) 和 [设置能力与验收](SETTINGS.md)。

## 先确认三个可复核的原因

1. [v1.1.0 打包脚本](https://github.com/Eternal-dream-MAX/xiaosi-agentphone/blob/cc61c530deae90391e48c32ef9bf4542406ffd37/desktop/electron/build.py) 最终只写平台 ZIP，没有 Windows Installer 产品注册或 macOS Installer 收据。
2. [v1.1.0 服务](https://github.com/Eternal-dream-MAX/xiaosi-agentphone/blob/cc61c530deae90391e48c32ef9bf4542406ffd37/server.mjs) 只在当前进程保有密钥；闲置约 30 分钟后清除服务会话，退出应用则丢失内存。
3. [v1.1.0 前端](https://github.com/Eternal-dream-MAX/xiaosi-agentphone/blob/cc61c530deae90391e48c32ef9bf4542406ffd37/public/app.js) 另有 30 分钟隐私遮蔽，但没有受保护的本机凭据可重连，用户看到的结果是被要求再次粘贴。遮蔽通信内容合理；重复填写并非必须。

## 选择真正的安装，而非给 ZIP 换扩展名

| 一手资料 | 应用取舍与可以验证的事实 |
| --- | --- |
| [Apple：分发 Mac 软件时的封装选择](https://developer.apple.com/documentation/xcode/packaging-mac-software-for-distribution)、[Electron Forge：PKG maker](https://www.electronforge.io/config/makers/pkg) | ZIP 是归档，DMG 是磁盘映像，PKG 由系统 Installer 部署。这版的安装目标是 /Applications、固定 app/收据标识和可升级版本；不把拖拽复制说成安装。包内不收集密钥。用系统工具检查收据及最终 .app；仅忘记收据不是卸载文件。 |
| [VS Code Windows 安装文档](https://code.visualstudio.com/docs/setup/windows)、[VS Code 打包源代码](https://github.com/microsoft/vscode/blob/main/build/win32/code.iss)、[electron-builder](https://github.com/electron-userland/electron-builder)、[electron-builder NSIS 文档](https://www.electron.build/docs/nsis/)、[Electron Forge](https://github.com/electron/forge) | VS Code 区分用户级安装、系统级安装和 ZIP。electron-builder 提供 NSIS 作为常见方案；不代表本项目也采用 NSIS。本分支选择系统 Windows Installer（MSI）：单用户、不自建更新服务、开始菜单可启动、已安装应用可卸载。上述三个项目仓库约 194.6k、14.7k、7.2k 星（检索时快照），只用于定位可追溯案例。 |
| [Microsoft：MSI Major Upgrades](https://learn.microsoft.com/en-us/windows/win32/msi/major-upgrades) | 要同时验证稳定升级标识、产品版本、同架构更新、拒绝错误架构及较旧版本，不只测文件名。安装失败或副本正在运行时不能显示成功。旧 ZIP 不是已注册的 MSI，不把首次安装说成原地升级便携目录。 |
| [Apple Developer ID](https://developer.apple.com/help/glossary/developer-id-certificate/)、[Apple 公证](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution)、[Microsoft SmartScreen 信誉](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation) | 安装格式不等于发布者受信。应用/安装器签名、公证、来源、摘要分别说明。没有发布者凭证时不能声称公证或 Authenticode 签名；不要求关防护。从 GitHub 下载并比对散列能检验文件完整性，不能独立证明发行者身份或排除所有风险。 |

## 一次填写，不等于一次同意所有操作

| 论文或规范 | 这版具体做法 | 明确不推论什么 |
| --- | --- | --- |
| [Felt 等，SOUPS 2012：Android Permissions](https://research.google/pubs/android-permissions-user-attention-comprehension-and-behavior/) | 软件安装、本机记住密钥和发出短信/通话是三种不同同意。安装时不索要账号；首次连接界面可见选择“安全记住”或“仅本次”，校验成功后再保存。 | 安装时提示的研究不证明本软件今天的理解率。 |
| [Vance 等，SOUPS 2019：The Fog of Warnings](https://www.usenix.org/conference/soups2019/presentation/vance)、[Nielsen：界面可用性启发式](https://www.nngroup.com/articles/ten-usability-heuristics/) | 正常恢复用状态说明；付费操作另显示发件号码、对象、内容/Agent，再逐次确认。区分退出、退出演示、断开并忘记、官网撤销。结果未知≠失败：先核对真实记录，绝不自动重发。 | 不借浏览器/其他领域研究宣称本产品通过可用性认证。 |
| [Electron safeStorage（所用版本官方说明）](https://github.com/electron/electron/blob/v45.8.2/docs/api/safe-storage.md) | 仅原生受支持系统、Electron ready 后初始化；macOS 使用钥匙串保护的材料、Windows 使用 DPAPI。在用户目录仅放受保护密文；系统不可用不降级为明文。会话停止与删除已记住的密钥分开。 | 不是跨设备同步；不能防已控制同一 OS 账号的程序。macOS 系统可能再次请求授权；密钥撤销、丢失或系统账户变更不保证永远免输。 |
| [AWS Well-Architected：控制重试](https://docs.aws.amazon.com/wellarchitected/latest/framework/rel05-bp03.html) | 自动路径只读；限制并发和重复尝试，临时故障不删密钥；401、项目权限不足、密钥库不可用不是同一种问题。工作范围代数保证旧账号的异步结果不会覆盖新连接。 | 超时不等于官方没有执行请求。授权长效不等于购买、短信、外呼、改设置可在后台重试。 |
| [Torres-Arias 等，USENIX Security 2019：in-toto](https://www.usenix.org/conference/usenixsecurity19/presentation/torres-arias)、[Samuel 等，ACM CCS 2010：Survivable Key Compromise in Software Update Systems](https://ssl.engineering.nyu.edu/papers/samuel_tuf_ccs_2010.pdf) | 将源码树、上游 Electron 版本及摘要、封装载荷、最终安装包、运行的版本相互对照。检查适用版本/架构和来源，不做未经验证的静默自动更新。 | 借鉴思路而非声称采用 in-toto/TUF；摘要不能替代发布者签名与更新新鲜度验证。 |
| [Pillai 等，OSDI 2014：All File Systems Are Not Created Equal](https://www.usenix.org/conference/osdi14/technical-sessions/presentation/pillai) | 对保存失败、不能替换、不能删除、数据损坏分别测试。换号失败不得悄悄保留错误身份；忘记失败不得报告已删。 | 一个平台上写入成功和原子更名不证明所有文件系统上突然断电后的状态。 |

## 从依据到放行门槛

- 启动入口：分别测试原生安装包、已安装程序、可选便携包、源码。浏览器中的演示过关不能证明系统安装或原生密钥库可用。
- 隐私：启动/解锁只恢复连接，**不持久化通信记录、不重放草稿和已确认操作**。前台无人值守时应持续遮蔽，不能因窗口仍聚焦而立即重新显示；用户实际返回才重新读取。明确忘记后重启仍不得恢复；只离开演示不能删密钥。
- 全产品：逐项检查总览、号码、短信、通话、用量和设置。涵盖演示与合成连接、长文本、窄屏和键盘、空/部分/断网/撤销、切换范围、编辑/取消/预览和结果未知。不使用用户真实密钥、短信或计费账户。
- 安装矩阵：Mac Intel、Mac Apple Silicon、Windows x64、Windows ARM64 各自检查载荷、启动、认证状态、退出/重启、重复或覆盖安装、卸载、重装。每一项区分静态检查、模拟、真实 OS 和人工 UI。可用 [GitHub 托管 runner 参考](https://docs.github.com/en/actions/reference/runners/github-hosted-runners) 确认架构；Server runner 不是 Windows 11 桌面，Linux 解包也不代表 Apple 安装成功。
- 系统防护：先辨别安装失败、信任告警、密钥库未授权、网络或上游拒绝。没有签名/公证/原生实测时不要写“全部通过”，也不要要求用户绕过防护。
