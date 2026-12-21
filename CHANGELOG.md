# 更新日志 / Changelog

## Unreleased / 未发布

### 简体中文

<!-- 未发布草稿：同一功能持续更新已有条目。发版前核对实际发布范围、合并去重并整理中英文说明，再移入带版本号和日期的章节。 -->

- 修复 Firefox 首页与页面列表网站图标经常退化为首字母的问题：普通窗口现在会在本地有界缓存已访问页面／站点的标签图标（严格隔离无痕窗口），并改进已打开标签图标匹配与 `/favicon.ico` 失败后的同源兜底。

### English

<!-- Working draft: update existing entries as a feature evolves. Before releasing, reconcile the shipping scope, merge duplicates, and edit matching Chinese and English notes, then move them to a dated version section. -->

- Fixed Firefox homepage and page-list favicons frequently falling back to initials: normal windows now maintain a bounded local cache of visited page/site tab icons (never reading or writing in private windows) and improve open-tab icon matching plus same-origin fallback after `/favicon.ico` fails.

## 1.6.1 (2026-12-16)

### 简体中文

- 在「回到页面」新增嵌入的「可归组」标签页：柔和小圆点提示、零布局跳动原地预览独立分组卡片，支持单行剔除噪音标签、改名选色、一键创建或加入浏览器原生标签组及操作后撤销。
- 提升智能归组精度并接入端内显式反馈自学习层：结合静态／动态 Hub 隔离与通用标题清洗；自学习层仅依据显式操作与拒绝信号在本地微调（通用词法偏好、14 天衰减跨站先验与多次拒选降权），支持在设置页一键重置学习状态。
- 在「设置 → 数据」开放正式版事件日志与学习状态导出，方便排查推荐与归组效果。
- 修复 Firefox 工具栏 Popup 初始打开时宽度过窄并缓慢展开的问题。

### English

- Embedded a "Groups" tab inside Return Pages: displays a soft blue dot without layout shift, previews per-group cards in place, and supports inline per-tab exclusion, title/color editing, one-click native tab group creation/joining, and undo rollback.
- Improved Smart Tab Group accuracy and added an explicit-feedback client-side learning layer: combines static/dynamic hub isolation and generic title cleaning with local preference updates (generic lexical affinity, 14-day decayed cross-host priors, repeated-rejection suppression, and one-click reset in Settings).
- Added production event and learner-state log export under Settings → Data.
- Fixed Firefox toolbar Popup collapsing too narrow on initial open.

## 1.6.0 (2026-12-02)

### 简体中文

- Popup 升级为上下文切换器与统一全局搜索：新增基于当前标签与前台活动的跨站点「相关上下文」与一键移除，支持 Alt/Option + 3 查看「最近切换（MRU）」；搜索支持即时检索全部已打开标签、常用网站并防抖补充书签和历史（严格保留普通／无痕数据隔离）。
- 新增智能标签页归组建议（基础版）：根据本地前台活动将当前普通窗口中的相关未归组标签建议新建或加入原生标签组，支持改名选色、剔除标签、忽略建议、一键撤销与 Alt/Option + 4 切换视图。
- 优化搜索与常用网站列表体验：打开失败时保留查询和选择以便重试，标签页搜索支持标题与网址多词匹配（同名同地址区分窗口与位置），书签与历史支持分页并限定历史最近最多 1,000 条匹配；常用网站菜单在超出预览数时显示「查看全部」，标签页关闭按钮改为悬停或键盘聚焦显示并保持行高与对齐稳定。
- 修复 Firefox 网站图标在菜单、列表与引导页退化为首字母的问题，优先使用标签页图标与站点来源图标。

### English

- Upgraded the Popup into a context switcher and unified global search: surfaced cross-site Related Context from tab relationships and foreground activity with one-click dismissal, added Alt/Option + 3 for Recent Switches (MRU), and enabled instant search across open tabs, saved links, bookmarks, and history while preserving normal/incognito isolation.
- Added initial Smart Tab Group Suggestions: suggested creating or joining native tab groups from related ungrouped tabs in the current normal window based on local foreground activity, with title/color editing, tab exclusion, dismissal, one-click undo, and Alt/Option + 4 view switching.
- Improved search and saved-site list ergonomics: retained query and selection when opening a result fails, added multi-term tab matching with window/position cues for duplicates, paginated bookmark/history previews (capped at 1,000 recent history matches), and stabilized site menu/tab close button layouts across hover and keyboard focus.
- Fixed Firefox favicons across menus, lists, and onboarding by preferring native tab and origin favicons over initials.

## 1.5.1

### 简体中文

- 完善 Popup 同站点页面切换、搜索、键盘帮助和自适应预览，支持 Alt/Option + 1、2 进入完整列表。
- 新增常用网站搜索、自定义搜索引擎和站点详情分组，优化首页时钟及保存入口。
- 将构建环境统一到 Node.js 24.22.1+。
- 移除 Android 兼容声明；Firefox Android 不支持当前首页使用的新标签页覆盖接口，此轮仅发布桌面 Firefox 140+。
- 修复 MQTT 更换服务与频道后向新服务发送旧频道主题的问题；新客户端保留提醒主题定义，但不继承旧会话的订阅状态，旧订阅确认晚到也不会污染新会话。

### English

- Improved popup contextual navigation, search, keyboard help, and adaptive previews, with Alt/Option + 1 and 2 opening full lists.
- Added saved-site search, custom search engines, and grouped site details; improved the homepage clock and save actions.
- Standardized builds on Node.js 24.22.1+.
- Removed the Android compatibility declaration because Firefox for Android does not support the new-tab override used by NextTab. This release targets desktop Firefox 140+.
- Prevented old MQTT channel topics from being sent to a replacement broker. New clients retain reminder topic definitions without inheriting prior subscription state, including late acknowledgements from an old client.

## 1.5.0

### 简体中文

- 重设计新标签页和 Popup，以更简洁的明暗界面展示搜索、回到页面和常用网站。
- 新增「回到页面」：按最近 7 天的前台使用推荐最近回访，按最近 30 天的历史访问天数展示最近常用，按本地进入事件展示最近访问。
- 支持查看页面使用详情、切换已打开的标签页、隐藏推荐和屏蔽网站。
- 快捷链接支持原始顺序与字母排序；站点展开后集中查看打开的标签、保存的页面和最近访问记录。
- 命令面板新增命令快捷键，并统一触发键设置；完善历史搜索、键盘操作和窄窗口布局。
- 根据平台显示快捷键：macOS 使用 ⌘，Windows/Linux 使用 Ctrl；首页和引导页保持正确的平台快捷键。
- 统一新标签页、Popup、工具栏、扩展管理页、通知和文档的 Logo，采用倾斜的粗边圆角方框。
- 迁移到 WXT 构建，提供 Chrome/Edge 与 Firefox MV3 发布包；补充自动化测试和发布版本校验。
- 准备 Firefox 140+ 首次上架：固定扩展 ID，声明 MQTT 可选数据权限，授权前不连接，撤销授权后断开。

### English

- Redesigned NewTab and the popup with a simpler light/dark interface for search, returning to pages, and quick links.
- Added Return to a Page: recent revisits based on seven days of foreground use, frequent pages based on 30 days of history, and recent visits from local foreground events.
- Added page usage details, switching to open tabs, hidden recommendations, and excluded websites.
- Added original/alphabetical quick-link sorting and site panels containing open tabs, saved pages, and recent visits.
- Added command shortcuts and unified trigger-key settings; improved history search, keyboard navigation, and narrow-window layouts.
- Made shortcut hints platform-specific: ⌘ on macOS and Ctrl on Windows/Linux, with matching homepage and onboarding shortcuts.
- Unified the Logo across NewTab, popup, toolbar, extension management, notifications, and documentation using the tilted rounded-square outline.
- Migrated builds to WXT with Chrome/Edge and Firefox MV3 packages, automated tests, and release-version validation.
- Prepared the first Firefox 140+ submission with a stable extension ID and optional MQTT data consent; connections require authorization and stop when it is revoked.
