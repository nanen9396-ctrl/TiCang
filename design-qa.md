# 题仓改版验收与字段对照

基线：[交互原型](docs/design/ti-cang-prototype.html) · [实现说明 §7、§9](docs/design/ti-cang-codex-spec.md)。本轮核验范围是本地题库、录入、复习、数据统计及移动端网页资源，不是已签名的安装包或应用市场发布验收。

本轮分组执行，140 项自动检查通过，重跑不重复计数：

- 64 项本地数据、模型、备份、图标、打包与资源测试。
- 68 项应用浏览器测试：改版专项 10、原有首页和分类 47、存储 6、框选 3、离线 OCR 2。入口见 [改版专项](app/tests/prototype/ticang-redesign.spec.ts)、[框选回归](app/tests/prototype/scan-crop.spec.ts) 和 [断网识别](app/tests/prototype/ocr-offline.spec.ts)。
- 8 项[手机界面基础行为](app/tests/mobile-runtime.spec.ts)测试。遮罩点击位置避开屏幕圆角；收键盘手势从输入框外的可拖区域开始，保留原有行为断言。

类型检查、生产构建、移动端前端资源准备及 29 个受保护文件完整性检查通过。主脚本压缩后约 524 kB（gzip 约 167 kB），超过构建工具的 500 kB 提示线，后续可按加载耗时评估拆包。

## 截图及差异

两侧都是 393 × 852。左侧直接运行原型，右侧运行应用，并通过真实的本地存储方法写入隔离测试记录。右侧没有读取用户题库，也没有为生产环境预置例题。两侧状态相同，不要求昵称、题干、时间、题量和比例相同。

| 同状态对照 | 实际差异 |
| --- | --- |
| [首页](docs/design/screenshots/compare-home.png) | 右侧显示本机昵称或“题仓用户”，短句独立随机。说明文案反映真实流程：框选识别、确认后先入待分类。初始未掌握的分类显示空轨道。 |
| [复习·看题](docs/design/screenshots/compare-session.png) | 均为第一题、未展开答案。错题次数按历史自评计算。有原题图片时额外显示原图。 |
| [复习·看答案](docs/design/screenshots/compare-answer.png) | 均显示答案和两种自评。实际答案是安全渲染的纯文本，不拼接原型 HTML；没录答案时如实提示。 |
| [分类详情](docs/design/screenshots/compare-detail.png) | 列表长度取决于实存题目。题卡可进入单题查看、完善答案及分类；另保留搜索与顺序/乱序练习。 |
| [数据页](docs/design/screenshots/compare-data.png) | 右侧只完成过一次自评。目标由测试在“我的”手动设置；无记录的日期不画假柱，上周没有数据则不编造涨幅。 |

其他浏览器截图：[复习](docs/design/screenshots/app-review.png) · [录入面板](docs/design/screenshots/app-capture.png) · [深色首页](docs/design/screenshots/app-home-dark.png) · [深色数据](docs/design/screenshots/app-data-dark.png) · [深色我的](docs/design/screenshots/app-me-dark.png)。

## §9 自检

| 项目 | 结果与证据 |
| --- | --- |
| 视觉 1 · 页面配色 | 暖纸底 #F4F3EE，墨蓝 #2451D3，正文、统计与标题分级。 |
| 视觉 2 · 今日复习 | 白色/深色表面、1px 边框、轻阴影；实测环 84 × 84，浅轨道、主题进度、圆头，实心胶囊按钮。 |
| 视觉 3 · 顶部 | 问候和短句直接起头，无模拟时间、日期或状态栏。 |
| 视觉 4 · 录入 | 横条图标 38 × 38，中央悬浮键 52 × 52，三处打开同一面板。 |
| 视觉 5 · 分类 | 六个固定分类的顺序、题量、到期数、更新时间、进度及待处理角标已核对；待分类满条珊瑚红不是掌握率。 |
| 视觉 6 · 深色 | 浏览器切换系统偏好，核对首页、数据、我的以及录入表单；原生跟随另列。 |
| 交互 1 · 标签 | 四标签切换、滚动回顶；拍照键留在当前标签。 |
| 交互 2 · 问候 | 在五个本地时段重新加载，检查时段与短句轮换；不把短句写入存储。尚未测试杀掉原生进程。 |
| 交互 3 · 搜索 | 按分类名实时匹配、清空恢复、无匹配空态；题干全文检索在分类内“搜索与练习”。 |
| 交互 4 · 详情 | 六类逐个核对统计与题卡、空分类提示、返回；最近录入及总错题进入所属分类。 |
| 交互 5 · 复习 | 看题、展开、自评两分支、退出重载、总结、回到首页 100%；写入失败不跳题，跨午夜重新检查到期题。 |
| 交互 6 · 录入 | 紧凑条、相册快捷项、悬浮键均可唤起；拍照与多选相册调用不同选择器；取消和遮罩不新增；保存后待分类、总量、最近和提示联动。 |
| 数据 1 · 示例隔离 | 生产代码无原型演示题量、题干和示例用户作为默认记录。示例仅存在于设计文档和测试。 |
| 数据 2 · 同源 | 分类卡、详情、复习、数据读取同一题库。验证自定义分类掌握率及首页进度与今日完成量。 |
| 数据 3 · 映射 | 见下文，列出字段来源及尚缺能力。 |
| 对比 1 · 截图 | 见上方五组并排对比。 |
| 对比 2 · 设备 | **未完成。** 浏览器 iPhone、Pixel 外框已检查搜索框与键盘、导航和面板取消按钮的相对位置；模拟器没有成功启动，不能替代系统输入法、底部安全区和深色跟随验收。 |

## §7 实际数据来源

React 19 + TypeScript + Vite 8，使用 Capacitor 8 移动端容器。页面和操作在 [Prototype.tsx](app/src/Prototype.tsx)，样式在 [ticang-redesign.css](app/src/ticang-redesign.css) 及 [prototype.css](app/src/prototype.css)。题库没有远程 API：[wrongbook-store.ts](app/src/wrongbook-store.ts) 通过 IndexedDB 的 `wrongbook` v1 / `questions` 表执行 `listQuestions`、`addQuestion`、`updateQuestion`、删除与导入。只有写事务成功提交后才更新界面。

| 原型字段 | 应用中的来源与口径 |
| --- | --- |
| categories.id / name / icon / color / pending | [wrongbook-model.ts](app/src/wrongbook-model.ts) 的 `libraryGroupsWithCounts` 返回 id、title、icon；配色按 icon。原型 kaoyan / gongwu / gaozhong / daxue / pending / all 对应 postgraduate-math / civil-service / high-school / university / uncategorized / all。自定义学习目标形成额外分类，置于“全部错题”前。 |
| total / due / master / updated | `questionsForGroup` 过滤；实际条数、`isDue`、`masteryOf`、最新的 `updatedAt ?? createdAt`。空库显示“暂无更新”。按用户明确要求，“全部错题”也显示题量和更新时间。 |
| questions / recent：cat、tag、cls、time、status、text | 目标 target 与科目 subject 生成分类和标签，任一未定则也计入待分类；标签按目标和科目选色。题干 prompt、时间 updatedAt 或 createdAt，最近三条按录入顺序。连续成功 0 / 1–2 / 3 次分别为 weak / mid / good。总量按真实题目条数，不相加重叠分类。 |
| deck：tag、wrong、q、a | `studyMetrics().due` 的题目 ID；目标与科目、历史未掌握次数、prompt、answer。原图来自 image Blob；纯文字录入不伪造照片。题型 questionType、笔记 note、原图和历史保留在本地及 [v1 备份](app/src/wrongbook-backup.ts)。 |
| 今日环、剩余、总结 | [study-metrics.ts](app/src/study-metrics.ts) 读取每题 `reviews[]` 的 at、mastered。按本地自然日、题目 ID 去重；进度为今天完成数 ÷（今天完成数 + 当前到期数）。一次自评成功不等于长期掌握。 |
| 复习计划、反复错题 | 新题当日到期；未掌握次日重来，连续成功一次、两次分别间隔 2、4 天，连续三次毕业。由此统计 tomorrow、weekDue、mastered；累计未掌握 ≥ 3 入 weak。 |
| KPI、周图、各科掌握率 | 当前总题量、周一以来新增 weekAdded、全库 mastery、对比上周末的 masteryDelta、连续复习日 streak、截至今天七日 chart。各科使用与卡片相同的 masteryOf，含自定义目标，不把“全部”和“待分类”当学科。 |
| 个人资料、目标与短句 | 本机 `localStorage.ticang.profile` 的 name、goal；头像取昵称首字。未设目标则不画目标线。整理天数按最早留存题目的本地日期推算，不是连续复习天数。按本地小时分段，冷启动和切回首页从 12 条中随机取一句。 |

## 缺失字段、功能与验收边界

- 当前离线版的录入、归类、备份和复习都不需要服务器。没有登录账号、远端昵称或头像、跨设备同步接口。若要同步，需要用户 ID、资料、题目与图片、带唯一 ID 的自评事件、更新时间与删除记录，以及冲突处理。
- 整理天数、上周末掌握率、连续复习历史由仍保留的题目推算。删除题目会改变历史统计。若要求永久保留，需独立的学习事件记录或日期快照，可先在本机实现。
- “我的”现有昵称、目标、跟随系统外观和含原图的 JSON 备份管理。未提供原型里的 PDF 错题本、打印复习单、每日系统提醒、独立新建空库、回收站。提醒时间及启用状态、独立分类记录、删除时间及可恢复内容目前没有对应字段；这些可以通过本地存储和平台能力实现，不必为此接云端。不可把备份当作 PDF，删除前请先备份。
- [框选](app/src/question-crop.ts) 支持拖动选区、移动和调整四角、恢复整图。换图会重置选区。[离线 OCR](app/src/ocr.ts) 在框选期间预热，只识别选区，保存时仍保留完整原图。像素验证用测试替身检查了 1000 × 500 原图中选取的 500 × 250 区域；另用真实中英文引擎在阻止外网情况下验证了印刷体识别。未测手机耗时，不声称固定倍数提速。

## 设备补验方法

1. 在隔离测试机安装本次构建，使用手势导航和三键导航分别打开首页、分类、复习和录入面板。底部标签、拍照键和取消按钮应可点且不被遮挡。
2. 打开系统中文输入法，搜索分类，清空并收起键盘后切换标签；在“我的”连续填写昵称和目标，检查焦点与键盘收起行为。
3. 前台切换系统深浅色，检查首页、数据、录入、答题、详情。退出进程后重开，确认题目和当天进度保留，短句可以变化。
4. 拍摄包含两道题的纸面，分别检查选择其中一道、换图、相册多选和离线识别。记录设备型号、照片尺寸、首次与再次识别耗时，核对详情仍显示完整原图。
