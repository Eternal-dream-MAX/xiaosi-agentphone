# 中文号码管理台：为什么这样设计，怎样验收

研究日期：2026-12-21（UTC+8）。目的是让号码持有人不用读英文后台，也能找到某个号码最近的短信、核对一通电话、知道何时该去看官方账单。不是把企业客服平台或财务系统全部翻译成中文。本文把检索到的证据、由此作出的设计取舍和仍需执行的测试分开；不是可用性认证。

## 一、从三个实际问题反推界面

| 使用者心里的问题 | 界面应怎么回答 | 不采用什么 |
| --- | --- | --- |
| 这条短信是哪个号收到的？ | 先明确所选号码，再显示通信方向、对方尾号和时间；需要时只展开目标正文。按已加载记录的对方号码筛选，明确范围。 | 不混淆自己的号码和对方号码；不把“这批里没找到”写成“没有历史记录”；不在首页铺满短信全文。 |
| 是没有来电，还是这次没取到？ | 区分已确认的零、字段缺失、读取失败、筛选无结果。引导分别是无需处理、说明来源、重试、清除筛选。 | 上游没返回不补零；一个接口失败不清空整屏或切成演示；刷新失败不显示“刚刚同步成功”。 |
| 还有多少钱，需要充值吗？ | 标出项目近 30 天用量、所选号码的近期记录、账户余额的不同范围。资料不足就说“余额仅在官方后台显示”；入口写“去官方后台查看／充值”。 | 不用短信条数推算余额，不把用量叫账单，不把剩余可分配号码叫余额，不做看似会扣款的本地按钮。 |

首页回答“我正在看什么、有没有需要处理的问题、下一步去哪”。进入通信页面后，能扫读号码、方向、时间比装饰图表更重要。状态既有词也有颜色。短信写“收到／发出”，电话写“来电／去电”，未知方向直说。

## 二、开源案例：参考交互，不把星数当证据

按任务相关性选样本，不是 GitHub 排行榜。星标为检索时 GitHub 官方 API 或仓库页面快照的近似值，有缓存且持续变化。只吸收可核查的结构与交互，不引入框架、不复制代码或视觉资产。

| 项目、近似星标 | 一手材料与可观察机制 | 移用与不移用 |
| --- | --- | --- |
| [Chatwoot](https://github.com/chatwoot/chatwoot)，41.7k；[API](https://api.github.com/repos/chatwoot/chatwoot) | [会话筛选指南](https://www.chatwoot.com/hc/user-guide/articles/1677688192-how-to-use-conversation-filters)：用属性和条件缩小当前队列。 | 取“先有范围、再筛选”，保留对方号码和方向；一人管少量号码，不必引入工单分派、复杂条件组和营销标签。 |
| [Grafana](https://github.com/grafana/grafana)，78.6k；[API](https://api.github.com/repos/grafana/grafana) | [Dashboard 使用说明](https://grafana.com/docs/grafana/latest/visualizations/dashboards/use-dashboards/) 把时间范围、过滤条件、刷新作为解读数据的上下文。 | “近 30 天”与“近期已加载”用不同标签；刷新按钮不是成功凭证。不能选时间时不放假的日期选择器，不为单一记录画趋势线。 |
| [IBM Carbon](https://github.com/carbon-design-system/carbon)，9.7k | [Empty states](https://www.carbondesignsystem.com/building-blocks/core/patterns/empty-states) 区别无数据、使用者动作、系统情况，强调下一步。[GitHub Primer](https://primer.style/product/ui-patterns/empty-states/) 可作对照。 | 按原因给“清除筛选”“重试”或首次连接说明。不把确实未收到短信渲染成严重警告。 |
| [Ant Design](https://github.com/ant-design/ant-design)，101k | [Table 官方示例](https://ant.design/components/table/) 展示响应式列与展开行。 | 桌面优先扫读，小屏按自然顺序换行、折叠次要说明；不为只读列表引入电子表格键盘模型。不能只隐藏最后一列，导致时间或状态无处可看。 |

## 三、研究论文：观察、应用及局限

| 一手研究 | 证据类型 | 本项目的设计取舍 |
| --- | --- | --- |
| Shneiderman，[The Eyes Have It](https://drum.lib.umd.edu/items/155a868e-fb83-4115-9899-9187ea8c0498)，IEEE VL 1996 | 信息检索/可视化任务分类：总览、缩小范围、按需看细节。 | “总览 → 某号码的记录 → 单条正文”。分类框架不证明本产品的步骤数最优。 |
| Heer、Shneiderman，[Interactive Dynamics for Visual Analysis](https://www.cs.umd.edu/~ben/papers/Heer2012Interactive.pdf)，2012 | 对筛选、选择、导航和视图变换的整理。 | 明示“匹配条数 / 已加载条数”，可退出筛选。不是引入任何复杂图表的效果实验。 |
| Schaub 等，[A Design Space for Effective Privacy Notices](https://www.usenix.org/conference/soups2015/proceedings/presentation/schaub)，SOUPS 2015 | 隐私告知综述与设计空间；时机、上下文是不同维度。 | 把“显示内容”放到该条短信；官方外链旁解释将离开本地界面。遮盖是为了降低旁观暴露，不等于加密、删除上游历史或防住本机上的其他程序。 |
| Bargas-Avila 等，[Usable error message presentation in the World Wide Web](https://edoc.unibas.ch/entities/publication/b7cc4232-bd8e-4573-afd9-313e02dea377)，2007 | 两项网页表单实验，错误提示时机会影响完成过程。 | 号码还在输入时，暂时无匹配不应弹错；请求已失败则及时给恢复入口。原实验对象是表单校验，不能解释成“应延迟所有网络错误”。 |
| [Effects of the Font Size and Line Spacing of Simplified Chinese Characters on Smartphone Readability](https://doi.org/10.1093/iwc/iwab020)，Interacting with Computers，2021 | 115 人在一款 5.9 英寸设备上的简中阅读实验；字号和行距影响阅读时间。 | 小屏独立检视正文、说明和中英数混排。不能由一部手机的实验推导所有设备的最佳 CSS 字号。 |
| Jeffries 等，[User Interface Evaluation in the Real World](https://www.miramontes.com/writing/uievaluation/index.php)，CHI 1991 | 同产品比较启发式评估、指南、认知走查和用户测试。不同方法能看到不同问题。 | 自动化查状态流转，人工走查检查界面，真人任务才回答“是否好用”；分别记录，不把浏览器测试改称用户测试。 |

## 四、标准如何落地

以 [WCAG 2.2 推荐标准](https://www.w3.org/TR/WCAG22/) 为依据。Understanding 文档是条文解释，ARIA APG 是实现指南；两者都不是合规证书。

* [可见焦点 2.4.7](https://www.w3.org/WAI/WCAG22/Understanding/focus-visible.html)：只用 Tab、Shift+Tab、Enter、空格，也能进入短信、切换号码、展开和收起正文。按 [APG Disclosure](https://www.w3.org/WAI/ARIA/apg/patterns/disclosure/) 优先使用原生展开结构；自制按钮须同步展开状态。刷新不能让使用者从头导航。
* [状态消息 4.1.3](https://www.w3.org/WAI/WCAG22/Understanding/status-messages.html)：不抢焦点，用简短消息告知匹配条数、刷新完成等；不要让整张列表或不断变动的时间都被朗读。真实读屏另验，不用 DOM 属性替代收听。
* [重排 1.4.10](https://www.w3.org/WAI/WCAG22/Understanding/reflow.html)：以 320 CSS px 或 1280px 视口放大 400% 检查常规信息不需横向滚动。这里的记录是线性内容，不应为了省事套用二维复杂表格的例外。
* [点击目标 2.5.8](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html)：AA 的一般基线是 24×24 CSS px，有间距等例外。项目建议主要触屏按钮尽量达到 44×44；这不是要求所有小于 44 的控件都判 AA 失败。
* [文字对比度 1.4.3](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html)：普通文字至少 4.5:1，大号文字至少 3:1，适用例外按原文。检查说明、警示、徽章的实际前景/背景，不用红绿代替“使用中／失败”等标签。
* W3C [中文排版需求](https://www.w3.org/TR/clreq/) 是排版指导，不是 WCAG 条款。优先系统中文字体、适当换行；英文品牌保留，操作写中文。时间、号码等数字的断行不能妨碍理解。

## 五、可直接执行的验收脚本

使用虚构双号码、合成短信/通话以及本机模拟响应。分别记录浏览器及版本、视口/缩放、测试步骤、预期与实得；不要在截图或日志里放真实号码、正文、账单或密钥。

| 场景与对照 | 通过条件 |
| --- | --- |
| A 号收到对方尾号 1739 的短信，B 号没有。先在 A 找到它，再切 B。 | A 的记录可找到，B 不残留 A 的记录或展开正文。范围、号码与结果一致；只搜索已载入的记录。 |
| 已加载 3 条，查不存在的尾号；清除筛选；再把接口改为成功返回空数组。 | 前者是筛选无结果，有清除入口，恢复后是 3 条；后者是当前号码无记录，不是搜索失败。没有号码本身是另一种状态。 |
| 短信/通话正常，仅用量接口失败；另测返回 0 和缺少字段。 | 其他区域保留；失败可恢复，0 和未知有别；三种情形都不编造账单或余额。 |
| 连续切号，A 的请求迟到，B 的响应先返回。 | 标题、选择器和记录属于同一号码；旧请求不会覆盖 B，失败数据不可当新数据。 |
| 默认打开列表，只展开第一条，收起，切页再返回。 | 非主动展开的正文不会进入页面可见内容，收起后移除正文节点；不声称底层同源响应对本机不可见。 |
| 320、390、1280 CSS px；长短信、未知状态、大字号。 | 无整页横滚；正文、时间、标签、入口不被裁切。另在 1280px/400% 和 200% 文字缩放下检查重排和阅读顺序。 |
| 仅键盘操作；再用 VoiceOver/Safari 等真实读屏测试筛选与展开。 | 焦点可见，控件能读出名称与状态；结果更新不抢焦点、不播报折叠正文。没有运行读屏就标记“待测”。 |
| 查找充值入口，不进入支付流程。 | 入口明确指向官方 HTTPS 后台；本地没有金额、银行卡输入和假支付按钮，打开链接不发起支付。 |

**验证边界**：此次对选定 CSS 配色做了相对亮度计算，正文/背景 13.90:1、弱化文字/白底 6.36:1、实号/演示/错误状态样本分别 6.47、7.06、6.63:1，焦点描边对白底 5.06:1。以上只代表采样色对，不验证所有状态、实际渲染或 WCAG 整站符合性。320px 真实浏览器重排、VoiceOver 和真实用户任务在这里不记为通过；以附有浏览器证据的独立验收记录为准。

**给真人的三个任务（建议，不是结果）**：不告诉菜单名，请测试者找出虚构尾号 1739 对应的短信；判断最后一通电话是来电还是去电；回答“这页能证明余额还有 12 美元吗？”。记录是否独立完成、首个误点和是否不必要地展示其他短信。第三题应明确回答“看不到官方余额就不能判断”。若有人把近 30 天用量读成余额，即使自动化通过，也要先改文案再测。
