# 系统安装与升级

v1.2.0 使用系统安装包，**不是解压即用 ZIP**。这是独立的第三方中文客户端，不是 AgentPhone 官方应用。不要把 API Key 发给作者、贴在反馈中或输入任何安装程序。主窗口完成首次连接时可选择“记住”；旧的仅本次连接不包含可迁移的密钥。充值及账单仍由官网处理。

| 系统 | 文件名结尾 | 安装后从哪里打开 |
| --- | --- | --- |
| macOS 13.5+，Apple 芯片 | Mac-Apple-Silicon.pkg | 访达 → 应用程序 → Xiaosi-AgentPhone 号码管理台 |
| macOS 13.5+，Intel 芯片 | Mac-Intel.pkg | 同上 |
| Windows 64 位，Intel / AMD | Windows-X64.msi | 开始菜单 → Xiaosi-AgentPhone |
| Windows 64 位，ARM | Windows-ARM64.msi | 同上 |

**签名状态：v1.2.0 安装包没有发行者证书。** macOS 内部应用是 ad hoc 签名，PKG 未被 Developer ID Installer 签名、未公证；Windows 安装包及品牌化可执行文件没有这个项目的 Authenticode 签名。文件散列匹配不代表系统已信任发布者。若 macOS Gatekeeper、组织策略或 Windows 安全提示阻止安装，请停止并等待可信签名发行版；不要关闭安全保护。无证书和公证材料时不能承诺公众设备双击即可通过验证。

### 操作

1. 退出早先的便携应用，选择与电脑 CPU 一致的文件。下载后比对该次发行附带的 SHA-256（macOS：`shasum -a 256 文件.pkg`；PowerShell：`Get-FileHash 文件.msi -Algorithm SHA256`）。
2. **Mac：**双击 PKG，系统 Installer 将单个应用安装到 `/Applications`，可能要求管理员确认，不会在安装器中登录、替你打开应用或主动拨号。**Windows：**双击 MSI 由 Windows Installer 执行标准安装（不是定制中文向导），仅安装到当前账户的 `%LOCALAPPDATA%\Programs\Xiaosi-AgentPhone` 并添加开始菜单快捷方式。「设置 → 应用 → 已安装的应用」可查版本并卸载。应用面板的版本是本产品版本；某些运行时 EXE 文件属性仍显示 Electron 上游版本，它不是本项目的发行者签名。
3. 同一台设备、同一系统用户，退出正在运行的应用后用新包覆盖升级。不会移动或删除下载目录里的旧便携版。Mac 若已手工把旧 app 放到 **同一** `/Applications/...app` 路径，此处会由新 app 替换；之后从应用程序启动，不再启动下载目录里的副本。Windows 卸载和重装均只管理本包登记的文件；串用不同架构不是升级策略。Windows 拒绝降级及同版本跨架构并装；要改架构先退出并卸载，再装正确版本。Mac 不承诺防降级，别主动覆盖为旧版本。
4. 应用数据与安装目录分开。默认的升级/卸载不代表删除已记住的凭据。换设备/系统账户、密钥被撤销、系统密钥服务拒绝授权或数据迁移均可能需要重新连接。**彻底移除本机凭据，先在应用内“忘记”，再卸载**。不能打开应用且怀疑泄露时，到 AgentPhone 官方设置撤销/轮换该 API Key。Mac 卸载时退出，从「应用程序」将本应用移到废纸篓；仅清除 PKG 收据不等同卸载。不要删除整个系统钥匙串或 DPAPI 数据。

### 构建边界

- 源在 `desktop/electron/installer.py`。不接受现成未知 ZIP：先按 build.py 固定 SHA256 核验 Electron 45.8.2 官方运行时，再复制明确的源白名单、写入图标、固定 bundle ID `cn.xiaosiai.agentphone.personal`，校验 PE/Mach-O 架构。在安装负载中保留 MIT、Electron 和 Chromium notices。
- Mac 交叉构建使用 Electron 项目维护的 [@electron/osx-sign](https://github.com/electron/osx-sign) 2.7.3（build-only，npm 清单/散列锁定），生成真正的 flat XAR、gzip CPIO、二进制 Bom、PackageInfo、Distribution；**不是苹果原生 pkgbuild/productbuild 实测**。Linux 上的 app 仅经 rcodesign 0.29.0 作 ad hoc 封装，无证书、密钥、签名秘密或公证操作。payload 限单个 app；没有安装脚本/外部下载/后台服务。固定目标，不按 bundle ID 搜索并挪动旧便携副本；不覆盖父目录权限。
- Windows 使用 [GNOME msitools](https://gitlab.gnome.org/GNOME/msitools) 的 wixl/msibuild，生成真正 OLE Windows Installer 数据库+内嵌 CAB。ARM64 模板为 `Arm64;1033`，x64 为 `x64;1033`；两者 MSI 5.00、原生 PE、64 位组件、每用户 HKCU 组件 key path；不用提权或运行 custom action。只有自有文件/空目录可卸载。稳定 UpgradeCode，版本和架构独立的 ProductCode，先初始化事务再移除旧版本。事务设计不等于实测断电自动恢复。安装器不启动、强杀应用或操作通信记录。
- 每次构建直接校验并使用仓库已有的 `public/brand-mark.svg` 固定 SHA-256，以轻量 librsvg 的 `rsvg-convert` 在临时目录渲染 1024×1024 RGBA。验证透明角、图形范围、填充面积、蓝色渐变、交叉笔画及端点颜色，ICNS/Windows 图标仍由原有编码器生成；不提交图像缓存或二进制品牌衍生物。不同 SVG 渲染器抗锯齿或透明像素的 RGB 表示可有差异。更换 Logo 时需独立复审源散列、视觉门禁和图标容量兼容性。
- 构建依赖：Python 3.10+、Pillow、librsvg2-bin（rsvg-convert）、Node 22.12+、macOS 原生 codesign 或 Linux x86_64 的 rcodesign、Windows 打包的 wixl/msitools。Linux 参考：
  ```sh
  npm ci --prefix desktop/electron/installer --ignore-scripts --no-audit --no-fund
  python3 desktop/electron/installer.py --target darwin-arm64 --output dist --rcodesign /path/to/rcodesign
  python3 desktop/electron/installer.py --target win32-x64 --output dist
  ```
  将 target 替换为 `darwin-x64` 或 `win32-arm64` 以构建另两种架构。可选 `--runtime path/to/official.zip` 跳过下载，不能跳过散列验证。输出 `.json` 记录安装包大小、SHA256、实际 staging 内源文件散列、平台与签名状态。安装器工具只在构建时使用，不进入应用，不需用户装 Node/Python。

### 验收与发行门禁

- [官方 GitHub-hosted runner](https://docs.github.com/en/actions/reference/runners/github-hosted-runners) CI 仅有 `contents: read`；不部署、不签名、不接触真实号码或 API Key。Linux 交叉构建本身不证明 macOS/Windows 可安装。每个架构拥有独立的 build→native 依赖，不在四架构全部完成之前卡住已成功的架构。每个 native job 必须拿到同次 CI 的**同一组字节**，核对 SHA256 后执行。每次重建时间和 MSI PackageCode 等可能不同，禁止把不同 SHA 的本地包当做原生已测件。
- Mac：原生 `pkgutil --expand-full`，合成旧包→升级→覆盖重装→移走本 app→重装；验证系统 receipt、Info.plist/version、Mach-O、安装负载源散列、codesign、用户目录留存、/Applications 权限/ACL 未改、窗口证据。Windows：受控的旧 MSI→升级，EXE 架构、ARP 注册、开始菜单、已安装窗口、修复缺失文件、拒降级、卸载与重装，检查模拟用户数据和旁置文件不被删除。测试旧包叫 `ci-only/previous.msi`，是不能运行的极小假数据夹具，**不是旧版产品，不得发布给用户**。windows-2025 是 Windows Server x64，不能代替真实 Windows 11 x64 普通用户互动。
- 另一个独立门禁：相同 SHA 固定版本的官方未改 Electron 启动三个独立进程，调用本项目的真实 vault 与系统 safeStorage 写入随机不可用字符串，次进程读取后忘记，第三进程验证删除；磁盘检查不能包含明文。这个实验不向运营商请求，不等于用户的真实 API Key/实际收费通信已端到端验证。另有独立的 renderer+vault 测试：两个夹具共用一次下载并再次校验的官方原始 Electron ZIP；精确 Git blob 渲染真实 UI，使用测试用 BrowserWindow 驱动首次保存、第二独立进程自动重连/忘记、第三次冷启动不再恢复。运营商响应仅限进程内合成 GET，不是安装包本身的真实账户端到端实验。
- 发布前由维护者逐一审核四个 native job、安装过程与实际窗口、普通用户安全提示、未签名/公证状态，并仅提升**同一已验证安装工件**。Hash 与自动化不替代实际签名、公证、真实权限环境或人工判断。正式可信公开签名分发需要由所有者配置已授权的 Apple Developer ID Application/Installer、Apple 公证和 Windows 可信代码签名，再次运行同等验收；不要重命名 ZIP、伪造颁发者、绕过保护或将 CI 过期 artifact 当正式发行。

参考：[Apple 软件分发](https://developer.apple.com/documentation/xcode/packaging-mac-software-for-distribution)、[MSI 64 位包](https://learn.microsoft.com/en-us/windows/win32/msi/64-bit-windows-installer-packages)、[Major upgrades](https://learn.microsoft.com/en-us/windows/win32/msi/major-upgrades)、[ICE38](https://learn.microsoft.com/en-us/windows/win32/msi/ice38)、[ICE64](https://learn.microsoft.com/en-us/windows/win32/msi/ice64)。

### 首轮原生 CI 虚警/基础设施修正（run 51582558617）

首轮各平台的真实运行继续独立记录：Windows 检验此前把 checkout 自动 CRLF 与安装文件散列失败混为一条消息；新版分别检验 Git 原始 blob/实际安装 bytes，并附三组 SHA、大小及行尾诊断，不对包内文件归一化。两个 OS store 夹具不得顶层 await app.whenReady()，因为 Electron 需要主 ESM 模块完成才发出 ready；现只注册回调并经过白名单阶段追踪。Ubuntu 曾耗时在 Inkscape/镜像下载，并非 Windows ARM 安装执行失败；新版只为每个目标装必要且缺失的签名仓库依赖，不改变系统镜像或绕过签名。以上是验收工具修正，不代表四平台全部已通过；仍以每次原生工作流的真实结果和同字节包为准。

### 第二轮原生 Windows 安装的精确补验

run 51588550405 的 Windows x64/ARM64 安装均已达到三方 11/11 源字节一致；两个架构的真实 OS DPAPI 和原 UI + 合成只读 provider 的三进程安全存储门禁通过，但旧测试只用单一 HKCU Uninstall 路径按名称聚合、没有打印查询值，导致安装验收停止。当前不能证明安装器确实缺少 ARP、也不能仅凭 MSI 成功推断 UI 可见。新验证使用微软 MsiEnumProductsExW 与 MsiGetProductInfoExW 精确 ProductCode 当前用户/机器上下文、系统 Uninstall 双视图和同一用户 Installer 注册路径，要求实际安装状态、发行版本、每用户非托管、可发现且非隐藏及精确卸载命令。另以 Programs and Features 官方 Shell namespace 获取当前用户的唯一显示条目和卸载 verb，再用注册 GUID（不是下载文件路径）实际 msiexec /x、验证文件/快捷方式/注册消失且旁置与用户数据保留；Shell namespace 证据不等价于用户亲手在 Settings 点了卸载。各独立检查阶段全部收集，任何失败最终仍红。

针对这次验收工具改动，短期 CI 仅在 run 51588550405 提交树和当前树差异精确限定为验证工具/文档范围时重用两份同 SHA 的原 MSI。Apple Silicon 的同一份既有 PKG 另在标准 macOS 26（M1）runner 进行原生命周期和两个真 OS 存储门，作为仍排队的 macOS 15 runner 的独立补验；其真实系统版本必须分别报告，不将 macOS 26 当成 macOS 15 或最低支持 13.5。其他任何源码变化、历史不可查或期限到期则回到四架构正常构建和原生验收；若已过期/下载失败，不能把之前的测试当作新安装成功。此复查不修改既有产品安装包，也不另写隐藏或重复 ARP 注册键。

微软原生 API 与 UI 参考：[MsiEnumProductsExW](https://learn.microsoft.com/en-us/windows/win32/api/msi/nf-msi-msienumproductsexw)、[MsiGetProductInfoExW](https://learn.microsoft.com/en-us/windows/win32/api/msi/nf-msi-msigetproductinfoexw)、[ARP](https://learn.microsoft.com/en-us/windows/win32/msi/configuring-add-remove-programs-with-windows-installer)、[Control Panel canonical names](https://learn.microsoft.com/en-us/windows/win32/shell/controlpanel-canonical-names)。

第三轮 Windows x64 精确安装复验已经实际通过 MSI 注册、窗口、修复、拒降级、GUID 卸载与重装；仅 Programs and Features 测试 PowerShell 脚本误用了不分大小写自动变量 `$Matches`，其随后被正则 `-match` 写成 Hashtable，导致数组追加失败（run 51590279089）。修正为独立数组和无副作用的 Regex.IsMatch，增加使用同一真实 PowerShell 解析函数的 5 组合成正反例；Windows ARM64 同一轮另一次冷起 Shell 命名空间超出 30 秒，诊断器改为只列名称、仅读取精确目标的详细字段，使用固定阶段记号和 90 秒明确上界；超时仍保留未验证失败而不是空列表。以上不改安装器或产品文件，也不把测试错误及 Shell 迟滞当成 Windows 系统或安装器注册失败。
Windows 视觉证据只捕获经进程与 HWND 所有权确认的应用窗口 `PrintWindow(PW_RENDERFULLCONTENT)`，排除桌面/OOBE/任务栏，验证画面非空；捕获仍失败是视觉证据未通过，不允许更改或选择系统隐私权限来消除遮挡。自动非空判定也不能替代真正的截图肉眼验收。

### v1.2.0 发行验收记录

已通过的四架构安装包是 [run 51588550405](https://github.com/Eternal-dream-MAX/xiaosi-agentphone/actions/runs/51588550405) 的原始工件：[run 51591966469](https://github.com/Eternal-dream-MAX/xiaosi-agentphone/actions/runs/51591966469) 对**同一字节** Windows MSI 复验通过注册、标准卸载入口、实际启动窗口、修复、降级拒绝、卸载数据保留与重装。macOS 15 Intel/Apple Silicon 的系统安装生命周期和各平台隔离原界面/真实系统密钥库三进程门禁均在 run 51588550405 通过。额外 macOS 26 runner 未启动即取消，不作为测试通过；Windows x64 环境为 Windows Server 2025，ARM64 为 Windows 11。合成数据实验不是实际账户或收费通信端到端验收。安装包及 SHA-256 校验清单请以 [v1.2.0 Releases](https://github.com/Eternal-dream-MAX/xiaosi-agentphone/releases/tag/v1.2.0) 为准。
