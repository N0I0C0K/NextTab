# 更新日志 / Changelog

## Unreleased / 未发布

### 简体中文

- 修复 Firefox 常用网站、页面列表、搜索、菜单及引导中的网站图标：优先使用当前页面标签提供的图标，再尝试站点图标，失败时显示首字母，不依赖 Chromium 专属接口。

- 搜索结果打开失败时保留查询和选择以便重试；标签搜索支持标题与网址多词匹配，书签和历史预览新增分页入口，历史明确限定为最近最多 1,000 条匹配。继续查看入口直接位于分组标题旁，适用结果显示 Ctrl／⌘+Enter 新开提示；同名同地址标签补充窗口和位置以便区分。

<!-- 未发布草稿：同一功能持续更新已有条目。发版前核对实际发布范围、合并去重并整理中英文说明，再移入带版本号和日期的章节。 -->

- 常用网站菜单仅在收藏或标签页超过预览数量时显示“查看全部”；站点标签页的关闭按钮位于“更多”左侧，仅行末按钮保留外侧圆角，悬停或键盘聚焦时显示，触屏保持可见。按钮隐藏时保留位置，避免移出鼠标或操作菜单时列表跳动。

- Popup 升级为上下文切换器与全局搜索：基于当前标签与前台活动识别跨站点“相关上下文”并支持一键移除，支持 Alt/Option + 3 查看与切换“最近切换（MRU）”，搜索框即时检索全部已打开标签与常用网站并防抖补充书签和历史（严格保留普通／无痕数据隔离）。

- 改进智能标签页归组建议（L3 / L3.5）：基于当前窗口未分组标签与本地前台活动，识别可新建或归入已有原生标签组的页面组合；通过静态与动态 Hub 隔离、严格双向／乒乓行为判定及高密度核心生长抑制无关页面串组，并用通用站点无关规则清洗组名、剥离未读计数与冗余面包屑。工具栏图标继续提供柔和圆点提醒，新标签页将建议以柔和圆点直接嵌入「回到页面」的「可归组」标签页，零布局跳动即可原地预览、单行剔除噪音页面或一键归组／加入，无建议时自动隐藏；同时加入仅基于显式反馈的端内轻量自学习层（通用词法匹配、14 天衰减跨站先验、多次拒选自动降权与阈值微调，支持撤销回滚与设置页一键重置），并在「设置 → 数据」提供正式版可用的事件日志与学习状态导出入口。

- 修复 Firefox 工具栏 Popup 初始测量窗口宽度过窄的问题：在渲染前同步标记 Firefox 环境并固定默认 `30rem` 宽度，仅在非 Firefox 窄视口下回退为 `100vw`。

### English

- Fix Firefox favicons across saved sites, page lists, search, menus, and onboarding. Prefer the current page’s tab icon, then its origin favicon, with an initial fallback instead of relying on Chromium-only APIs.

- Keep search and selection when opening a result fails; search tabs by title and URL, and browse beyond bookmark/history previews with pagination and an explicit 1,000-match history limit. Continuation is visible beside group headings, applicable results show the Ctrl/⌘+Enter hint, and identical tabs include window/position cues.

<!-- Working draft: update existing entries as a feature evolves. Before releasing, reconcile the shipping scope, merge duplicates, and edit matching Chinese and English notes, then move them to a dated version section. -->

- Show “View all” in site menus only when bookmarks or tabs exceed the preview limit. Tab close buttons sit to the left of More, with outer rounded corners only on the last action. Actions appear on hover or keyboard focus and remain visible on touchscreens. Hidden actions retain their space so rows stay stable when moving the pointer away or using menus.

- Upgrade the Popup into a context switcher and unified global search: surface cross-site Related Context based on tab relationships and foreground activity with one-click dismissal, add Alt/Option + 3 for Recent Switches (MRU), and search across all open tabs, saved links, bookmarks, and history while preserving normal/incognito isolation.

- Add and refine Smart Tab Group Suggestions (L3 / L3.5): suggest new native tab groups or additions to existing groups from related ungrouped tabs in the current normal window based on local foreground activity. Prevent unrelated hairball clusters via static/dynamic hub isolation, strict bidirectional/ping-pong behavioral edges, and dense core cluster growth, and replace hardcoded site suffixes with a generic title cleaner that strips unread counts and redundant breadcrumbs. Surface New Tab suggestions inside an embedded Return Pages “Groups” tab with a soft blue dot and zero layout shift—allowing inline review, per-tab exclusion, and one-click grouping alongside the full review dialog and Popup view (`Alt/Option + 4`)—and add an explicit-feedback-only client-side learner (generic lexical affinity, 14-day decayed cross-host Beta priors, personal hub suppression, threshold tuning, undo rollback, a settings reset control, and production-accessible activity/learner log export under Settings → Data).

- Fix Firefox toolbar Popup width collapsing during initial viewport measurement by tagging the Firefox document before mount and keeping its width at `30rem`, scoping the `100vw` narrow-viewport rule to non-Firefox browsers.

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
