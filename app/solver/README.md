# 题仓 Android APK、可选解题 API 与比赛临时 Demo

正式客户端是 Android APK。OCR、原图、订正、手改、复习和备份留在本机。云解题默认关闭，未接入时普通题显示“答案待生成”。长期仅需一个受控 HTTPS API 域名。示例 Worker 不挂载前端静态资源，根路径返回 404。iOS 保持本机模式。

## Android 构建与启用

从 app 目录构建。先按下节安装锁定依赖。使用 JDK 21 和 Android SDK 36，需配置 ANDROID_HOME。以下命令生成仅供测试的 Debug APK。

```sh
pnpm run build
pnpm run prepare:native
pnpm exec cap sync android
TICANG_ANDROID_ORIGIN='' bash android/gradlew -p android assembleDebug
```

- 产物位于 `android/app/build/outputs/apk/debug/app-debug.apk`。包名 `com.nanen9396.ticang`、versionCode 1、versionName 1.0。测试签名仅在隔离设备上安装。原用户升级须沿用原签名，按分发渠道要求提高版本号，先在应用内导出备份。卸载会清除本机题库。
- 上线前由管理员确定专用 HTTPS API 域名。将最后一行的空值换成实际 `TICANG_ANDROID_ORIGIN='https://api.example.com'`，应与服务端 SOLVE_ORIGIN 完全一致，只接受小写域名、默认端口、无路径和尾斜杠。主机写入 Gradle BuildConfig，改域名须重新构建。没有配置的包不会请求云服务。正式包走仓库既有外部签名流程。客户端无需任何密钥。
- 按对应模式设置 API、Turnstile 和预算。公开域名模式另需 WAF。授权后先设 `ANDROID_ENABLED="true"`，保持 `WEB_ENABLED="false"`，最后打开 `SOLVE_ENABLED`。可独立关闭 Android 或总开关。配置齐全的 APK 在待生成题目详情联网读取服务状态，状态请求无题目内容。额度与批准开关由共享 D1 管理。仅在另行批准同源网页解题时启用 WEB_ENABLED，并另配同源静态资源，沿用同一账本及限流绑定。比赛静态包无需该开关。

## workers.dev 受控试用（仅 Android）

Cloudflare 管理 workers.dev 的 zone，统一执行 Browser Integrity Check，账户自己的 WAF 规则无法覆盖。同区 Worker 子请求可以通过 x-real-ip 改写 CF-Connecting-IP，跨区默认使用 2a06:98c0:3600::103。应用拒绝带 CF-Worker 标记或保留地址的试用激活、签票、解题请求。标记缺失、IP、Origin 和 Cookie 均不能授权。公开模式拒绝 workers.dev 和 pages.dev。以后使用自有域名时，可按下文启用原同源公开模式及 WAF。[workers.dev 边界](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/) · [请求头](https://developers.cloudflare.com/fundamentals/reference/http-headers/#cf-worker)

获得部署许可后，在 app 目录操作。此路径无需改现有 DNS 或发布网页。

1. 已执行 budget.sql 和 public-budget.sql 的 ticang-budget 只需在 D1 控制台执行 `solver/trial.sql`。保持 approved=0。用 `SELECT COUNT(*) FROM solve_admission;` 确认结果为 0。
2. 复制 `solver/wrangler.trial.example.toml` 为同目录已忽略的 `wrangler.toml`。填数据库 ID、实际 `https://ticang-api.<账户子域>.workers.dev` 源和只允许该主机的 Managed Turnstile 公开站点键。保留 trial、WEB_ENABLED=false、SOLVE_ENABLED=false，设置 ANDROID_ENABLED=true。先运行 `pnpm dlx wrangler@4.76.0 deploy --dry-run -c solver/wrangler.toml`，授权发布时去掉 --dry-run。用同一源作为 TICANG_ANDROID_ORIGIN 按上节重打 APK。
3. 在 Worker 的 Settings → Variables and Secrets 仅以 Secret 写入 TURNSTILE_SECRET_KEY 和获授权的专用 DEEPSEEK_API_KEY。试用模式无需 SOLVE_EDGE_SECRET。禁用请求采样、实时日志、追踪和正文记录。先核实账户免费限额、数据授权、专用余额及价格，再按下文填写预算。visitor_daily 仍须为正，试用的个人次数由每码的 daily_limit 和 total_limit 控制。所有模式共用全站次数、token 和费用预留。
4. 管理员在可信本机执行 `node solver/create-trial.mjs 48 3 6`（有效小时、UTC 每日次数、累计次数）。命令只输出私有临时目录路径。将 register.sql 在 D1 执行，安全留存 revoke.sql，将 activate.txt 通过私密渠道单独交给使用者，随后清理明文。三个文件权限为 0600，禁止复制到仓库、APK、URL、日志或工单。仅在获授权联调时启用 approved=1 和 SOLVE_ENABLED=true。用户在普通题详情激活，逐题确认是否发送题干及裁图。单码停用执行 revoke.sql，全站停用见下方紧急开关。

激活码为 256 位随机数，首次激活经 HTTPS 正文提交。安装端使用随机种子与激活码计算 HMAC-SHA-256，同一安装可重试，其他凭证无法重复绑定。D1 仅保留码和客户端凭证的摘要及策略计数。APK 在本机 WebView localStorage 保存种子和派生凭证，后续用 X-Ticang-Trial 提交凭证。它是可复制的持有者凭证，无法证明设备或 APK 签名。遗失、泄露或清除应用数据后应撤销再发。每次签票和核销重查有效性。试用 action 为 ticang_trial，票据按试用凭证绑定，可切换网络。触发器在同一条核销语句中扣减个人及共享额度，任一失败整笔回滚。

上线前需另行授权，以合成题验证实际主机可注册、WebView 通过 BIC 和 Turnstile、Siteverify 拒绝重放、同区和跨区标记、D1 并发与撤销、日志设置和 CPU 限制。Rate Limit 在每节点近似计数，激活共用每分钟 10 次，签票与解题按凭证分别限速，验证成功后再限签发总量。公开入口仍可能耗尽免费 Worker 或 D1 可用量。任一关键前提缺失时保持关闭。

## Android 逐题校验（下述网段和 action 适用于公开模式）

1. 使用近期 Android System WebView，要求 WebMessageListener、Web Crypto、AbortSignal.any 和 timeout。缺少支持时保持本地模式。用户逐题确认后，本机产生 32 个随机字节作为本次临时校验值，用其十六进制文本、去首尾空白题干和已清理选区（无图为 null）的 JSON 数组计算 SHA-256。
2. 单独的原生 WebView 打开固定 API 路径 `/api/solve/android-check`，只向该 HTTPS 源的主框架交付摘要。没有 Capacitor 数据桥、明文题干或题库访问入口。校验页设置 action 为 ticang_android，cData 为本次摘要。关闭或超时后销毁窗口。保持默认 User Agent，允许 challenges.cloudflare.com，禁用预放行 Cookie。仅在管理员批准后实测真实挑战。[移动端官方说明](https://developers.cloudflare.com/turnstile/get-started/mobile-implementation/) · [cData](https://developers.cloudflare.com/turnstile/get-started/client-side-rendering/widget-configurations/) · [服务端校验](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/)
3. APK 向 ticket 接口提交挑战与摘要。服务端核对 Siteverify 的主机、时效、action 和 cdata，签发 90 秒单次票据。解题 POST 使用 Bearer 票据、X-Ticang-Verifier 临时值和已核对题目。服务端重算摘要，将票据和摘要一起散列后在 D1 核销，同时检查当日网络和所有预留。网段变化或跨 UTC 日需重试。不得记录请求头、正文、票据、临时值、密钥或原始 IP。
4. CORS 仅向 Capacitor 的 https://localhost 开放必要请求头。Origin 只负责选择传输路径。每次验证证明本次请求持有临时值，无法证明安装包签名或唯一设备身份。自行编写的客户端若完成真实挑战仍受相同预算约束。上线前核对不同版本的 WebView 对预检、真实挑战、取消、切网、CSP 和错误回退的行为。

## 比赛 Demo 的发布与撤下

- 从同一次构建打包 `dist/client` 的内容，根目录放 index.html。获准后可临时托管在独立的 HTTPS 静态源，支持 WASM 及 OCR 资源原始字节传输。使用专用空域名或子域，勿复用存有其他应用数据的源。无需 API、登录、Secret 或代理跳转，保持 /api/solve 路径不可用。用浏览器无痕窗口操作示例题。首次在线等待离线资源就绪后可断网刷新。
- 比赛结束前提示需要保留数据的访客导出 .ticang.json，可在 APK 导入。撤掉临时静态项目及其预览入口、清理 CDN 缓存，确认新浏览器无法再打开。保留正式 API、D1、WAF 和按需启用的校验页。已缓存的离线网页可能仍可在旧设备打开，托管下架无法远程删除本地缓存和 IndexedDB。用户可在导出后清除该临时源的站点数据。

## 无密钥复跑

在仓库的 `app` 目录使用 Node 24、pnpm 12 和 Chromium。安装依赖与浏览器需下载公开资源。测试题采用合成数据，Node 替换所有供应商请求并执行真实 SQLite 预算 SQL，浏览器拦截第三方请求。两者均不需要供应商账户。

```sh
pnpm install --frozen-lockfile
pnpm exec playwright install chromium
pnpm run build
node --test tests/solver-contract.test.mjs
pnpm exec playwright test -c playwright.solver.config.ts
pnpm dlx wrangler@4.76.0 deploy --dry-run -c solver/wrangler.example.toml
pnpm dlx wrangler@4.76.0 dev -c solver/wrangler.example.toml --local --ip 127.0.0.1 --port 8799
```

本机 8799 端口只提供 API。另开终端运行 `python3 -m http.server 4190 --bind 127.0.0.1 --directory dist/client` 可检查静态 Demo。`GET /api/solve/status` 与解题接口在示例配置中返回 503 和 `{"enabled":false}`。也可仅托管 `dist/client`，或者沿用仓库的 Sites 静态 Worker。只有后端返回启用状态，已保存题目的详情才会显示解题入口。原图和 OCR 功能无需访问解题接口。

## 公开域名配置

以下线上步骤由获得部署授权的管理员执行。先让 API 以关闭状态运行。

1. 核实 DeepSeek 专用账户的调用权限、当前价格、余额或赠送额度、到期时间和独立消费上限。确认能发送核对后的题干及可选题图，核对学生资料、数据处理地域和保留政策，记录批准的用途与有效期。额度或授权无法核实时，保持关闭。预算只管理题仓通过该 D1 放行的请求，无法约束其他应用或账户用量。使用专用凭证，并停用自动充值。
2. 建立一个专用 D1。所有使用同一份 DeepSeek 授权额度的生产版本和地区使用同一个写入库。依次执行 `solver/budget.sql` 和 `solver/public-budget.sql`；从旧方案升级前先停旧 Worker 的解题入口并排空在途请求。已有日/累计请求计数会保留，首次建公开策略时按每次 1,049,600 tokens、315,802 microUSD 补记历史预留并沿用 UTC 日期。重跑不会重置已有策略。启用前核对旧账单，如果历史实际消耗或核准的保守预留更高，须调高对应的 tokens_today、tokens_total、microusd_today、microusd_total。新策略默认关闭。复制 `solver/wrangler.example.toml` 到同目录下忽略提交的 `wrangler.toml`，填入数据库 ID 与名称、公开完整 HTTPS 源 `SOLVE_ORIGIN`（无尾斜杠）、Turnstile 公开 `TURNSTILE_SITE_KEY`。保持 `SOLVE_ENABLED = "false"`，禁用 workers.dev 与版本预览 URL，保留每小时清理及按路径调用 Worker 的配置。
3. 将 Worker 绑定到专用 API 自定义域名。通常使用 **Workers & Pages → Settings → Domains & Routes → Custom Domain**。同一个域名只能按批准的发布流程切换，避免同时挂载一个绕过边缘校验的其他入口。Worker 只提供状态、签发、解题和 Android 校验页面。完整域名配置由站点管理员处理。[Custom Domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)
4. 在该域名所在 zone 的 **Security → WAF → Custom rules** 建一条 **Block** 规则。只限制解题前缀。直连访客的 `CF-Connecting-IP` 由 Cloudflare 提供；同区 Worker 子请求可修改该值，所以必须先阻断子请求。应用层还拒绝含 CF-Worker 标记和来自跨区 Worker 保留地址的请求。该标记在部分处理阶段不可见，必须用上述 WAF 字段阻断。关闭 Pseudo IPv4 的 Overwrite Headers 设置，保留原始 IPv6 前缀用于限流。上线前需确认此规则与 Worker 同时生效，规则改变时先停解题。[Worker 来源字段](https://developers.cloudflare.com/ruleset-engine/rules-language/fields/reference/cf.worker.upstream_zone/) · [连接 IP 的边界](https://developers.cloudflare.com/fundamentals/reference/http-headers/#cf-connecting-ip)

   ```text
   (http.host eq "ticang.example.com" and
     (http.request.uri.path eq "/api/solve" or starts_with(http.request.uri.path, "/api/solve/")) and
     (cf.worker.upstream_zone ne "" or ip.src eq 2a06:98c0:3600::103))
   ```

5. 建一个 Turnstile **Managed** 小组件，只把受控 API 域名加入允许主机。保留 Worker 配置的 `SOLVE_RATE_LIMIT`。如该站的免费配额仍有可用 WAF 速率限制规则，可在相同路径对异常流量再做边缘拦截；D1 全局预算始终执行。禁用请求体记录、实时尾部日志、追踪与额外的第三方采样。示例关闭 Workers Observability。只有访客逐题同意后，校验页面才加载 Turnstile 的脚本。若站点另设 CSP，按官方说明允许 Turnstile 脚本与框架源。[Turnstile 配置](https://developers.cloudflare.com/turnstile/get-started/) · [CSP](https://developers.cloudflare.com/turnstile/reference/content-security-policy/)
6. 在 **Workers & Pages → Settings → Variables and Secrets** 以 **Secret** 写入 `DEEPSEEK_API_KEY`、`TURNSTILE_SECRET_KEY` 和 `SOLVE_EDGE_SECRET`。第三项使用独立的 32 随机字节，以 64 位十六进制文本保存。禁止将这三项写入前端、版本控制、命令参数或聊天。只把 Turnstile 的 site key 作为公开变量。限流身份密钥轮换会重置当日访客身份，建议在 UTC 换日后恢复，并保留全站预算计数。[Workers Secrets](https://developers.cloudflare.com/workers/configuration/secrets/)
7. 先核对边缘规则能阻止 Worker 子请求、直接访客可使用本地功能、当前 Free 剩余额度充足。由审批人填写下节预算，以 UTC 到期时间为准，再切换 `SOLVE_ENABLED`。以后仅修改 D1 允许的访客日次数和预算。若另获真实联调许可，先只用合成题检查验证、来源和一次预算扣减。当前交付只验证了本地配置和隔离契约。

## 预算、授权与紧急停用

分开核准每网段每日次数、全站每日/累计请求数、每日/累计 token、每日/累计费用。日界线是 UTC 零点（香港 08:00）。费用单位是百万分之一美元（microUSD），`1000000` 等于 1 美元。正数上限至少要容纳一笔预留。填写包含已用额度的累计上限。请用核准值替换下方尖括号字段。先关闭批准开关，逐项写入并复核数值后再批准，最后启用 Worker。缩小上限可以即时减少可用额度。

```sql
UPDATE solve_public_policy SET approved=0 WHERE id=1;

UPDATE solve_budget SET daily_limit=<全站每日次数>, total_limit=<全站累计次数>,
  valid_until=unixepoch('<UTC YYYY-MM-DD HH:MM:SS>') WHERE id=1;

UPDATE solve_public_policy SET
  visitor_daily=<每网段每日次数，1到100>,
  reserve_tokens=<单次保守token预留>, reserve_microusd=<单次保守费用预留>,
  daily_tokens=<全站每日token上限>, total_tokens=<全站累计token上限>,
  daily_microusd=<全站每日费用上限>, total_microusd=<全站累计费用上限>
WHERE id=1;

-- 仅在上游调用、数据处理和可验证余额/预算均获批准后执行。
UPDATE solve_public_policy SET approved=1 WHERE id=1;
```

核对时按 Flash 完整 1 Mi-token 输入上下文加 1024 输出 token、峰时缓存未命中定价计算，并留出额外空间。代码要求至少预留 1,049,600 tokens 及 315,802 microUSD，基于核对时每百万输入 0.30 美元、每百万输出 1.20 美元的峰时价格向上取整。它刻意高于日常短题和单图片的预期消耗。按启用当日官方模型版本、定价与保留金取更保守的值，定价或授权变化时先停用。应用按固定预留扣减，无法代替 DeepSeek 账单，也不会自动查询余额。每笔已预留的请求在超时、取消、失败时均不退还。[DeepSeek 定价](https://api-docs.deepseek.com/quick_start/pricing/) · [图片 token](https://api-docs.deepseek.com/guides/vision/)

紧急停用时先在 D1 执行 `UPDATE solve_public_policy SET approved=0 WHERE id=1;`，随即停止新的预算预留，包括此前签发、尚未使用的凭证。再将 Worker 的 `SOLVE_ENABLED` 改为 `"false"`。已获得预留或已发出的请求可能完成或计费。如需阻止上游继续接受调用，在供应商侧撤销凭证。恢复时重验授权有效期及可用余额，保留已有计数。

## 可选的逐笔对账与回滚

**默认保留整笔预留。** Chat Completion 的 usage 提供 token 数，缺少最终实扣、币种和锁价证明。尚未验证供应商能否导出逐笔匹配的最终账单。若仅有余额差、聚合账单或模型返回的用量，继续全额占用。该功能只调整题仓内部预算。维护者必须独立核账，D1 无法验证人工录入是否真实。客户端没有对账、改限额或发放次数的接口。[响应字段](https://api-docs.deepseek.com/api/create-chat-completion/) · [美元价格](https://api-docs.deepseek.com/quick_start/pricing/) · [人民币价格](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/) · [图像计量](https://api-docs.deepseek.com/guides/vision/)

- 每次仍先在票据核销事务中占用完整 1,049,600 token 和 315,802 microUSD。设置更高预留时只走原有保守规则。日限额、累计限额都必须能覆盖下一整笔。对账只扣回未用的 token 和费用，访客、试用码和全局请求次数全部保留。两张单次码最多共两次。
- 本版本按 Flash 1214 峰时价，输入含图像且一律按缓存未命中。每百万输入/输出分别为 USD 0.30/1.20 或 CNY 2/8。D1 保留 ceil((3×输入+12×输出)/10) microUSD。人民币账单还必须满足实扣微元 ≤ 2×输入+8×输出。两组定价比例为 20/3，独立于外汇汇率。按这组价格，人民币 5.88 元对应的理论预算上界为 882,000 microUSD，单次最大 2.105344 元。实际仍须先核实账户币种、可用余额、其他占用和安全余量，取批准额度与可覆盖额度中较低者。禁止据此自动提额。
- 仅新票据可留下预留摘要、价格批次、时间、响应 ID 的 SHA-256 和计数。仅 HTTP 200、单个有效 solved 结果、模型匹配、用量完整且一致时尝试记录。重复响应 ID、异常字段、未确认、跨 UTC 日、失败、取消、超时和历史请求均保留全额。即使取消与记录写入同时发生，记录本身也无法释放预算。维护者必须排除取消、失败及状态不明请求，无法确认则跳过。

### 经批准后上线

1. 仅授予维护者 D1 管理权限。先关闭 D1 批准和 Worker 总开关，等在途请求结束，备份并核对既有账本、试用码计数和上限。已有前三份迁移的库仅需执行一次 `solver/settlement.sql`，重复执行安全。新增表和触发器无历史回填。核对原计数、批准状态及新表为空，确认所有触发器存在。迁移失败保持关闭。
2. 更新 API Worker，保留 APK trial、Web 关闭及原有防刷配置。默认省略 `SOLVE_USAGE_REVIEW`。只有可独立核实逐笔最终账单时才设为字符串 `"true"`。核实授权、价格与限额后恢复原批准值和总开关。客户端无需更新。
3. 由维护者核对模型、币种、费率和有效期，在 D1 新建短期价格批次。下例仅适用于已确认人民币账户，美元账户用 USD。有效期最多 24 小时，建议在 UTC 日界前截止。没有有效批次时保留原固定预留。

```sql
INSERT INTO solve_price_windows(tariff,currency,valid_until)
VALUES ('flash-1214-3-12-v1','CNY',min(unixepoch()+3600,unixepoch(date('now','+1 day'))));
```

4. 在受控环境对供应商最终账单的原始响应 ID 按 UTF-8 计算 SHA-256 小写十六进制。逐笔核对唯一性、成功状态、同一模型和价格批次、币种、含图输入及完整输出。实扣按账单币种向上取整到微元或微美元。只用账单数据绑定下列参数，禁止从预留表直接批量复制确认。单条 INSERT 触发原子结算。重复确认会报错，状态不明时先按摘要查询确认表，禁止手工补扣或重置。

```sql
INSERT INTO solve_confirmations
  (provider_digest,revision,input_tokens,output_tokens,currency,charged_microunits)
VALUES (?1,?2,?3,?4,?5,?6);
```

### 价格变化或回滚

立即执行 `UPDATE solve_public_policy SET approved=0 WHERE id=1;`，再关闭 Worker 总开关。批准从 1 变 0 会使当前批次失效。新批次也会永久排除旧批次。供应商静默变价无法靠 usage 检测，任何不确定性均停止确认。新价格超出本版假设时需重新评估预留下限并升级计价规则。

回滚时删除 Worker 的 `SOLVE_USAGE_REVIEW` 配置并恢复 22796c1 的 Worker。保留所有 D1 表、触发器、历史确认和净计数。停用期间核查在途费用、剩余预算与所有限额，无法核实则保持关闭。禁止用迁移前快照覆盖后续消费。

## 免费条件

截至 2026-12-29 的官方文档显示，下列公共能力有免费档。具体账户剩余额度、区域与配置需管理员核实。

| 能力 | 免费条件 |
| --- | --- |
| Workers 与 Static Assets | 免费 Workers 每天 100,000 个脚本请求，UTC 零点重置，单次 CPU 最多 10 ms；命中的静态资产请求免费且不限量。API 会占用脚本额度，超额可能收到 Error 1027，静态网页可继续使用。[Workers 限制](https://developers.cloudflare.com/workers/platform/limits/) · [Static Assets](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/) |
| D1 | 每日 500 万行读、10 万行写；账户 5 GB 总存储、每库上限 500 MB、最多 10 个数据库。索引维护和过期数据清理也消耗额度。超出后解题会拒绝，浏览器本机资料不受影响。[D1 计费](https://developers.cloudflare.com/d1/platform/pricing/) · [D1 限制](https://developers.cloudflare.com/d1/platform/limits/) |
| Turnstile | Free 档最多 20 个小组件、每个最多 10 个主机名，挑战次数不限。Cloudflare Rate Limiting binding 按节点近似计数，示例采用 60 秒周期，每网络 10 次并对签发再加节点总限额。免费 WAF 支持 5 条自定义规则，可用于上述 Block 规则。[Turnstile 档位](https://developers.cloudflare.com/turnstile/plans/) · [Rate Limiting binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/) · [WAF 自定义规则](https://developers.cloudflare.com/waf/custom-rules/) |

自定义域名需自行拥有。DeepSeek 单独计费，无可核验的已批准额度时保留本机模式。

## 逐题流程与数据

- 本机保存原图及题干后，可在题目详情查看待发送文字。明确订正与用户答案优先；有变化时保存前再次核对本机记录。逐题提示 DeepSeek 处理及 Turnstile 校验。用户可以拒绝，也可不附图。选择附图时，在本机调整裁框、遮挡姓名和学校，对照压缩预览后确认。题干里可识别的个人信息也需先移除；私人笔记、试答、原图文件和其他题目留在本机。
- Worker 向 Siteverify 校验成功标记、hostname、action 与挑战时间。每个通过的挑战最多签发一枚高随机性匿名凭证，有效 90 秒，与该日网络键绑定。基础账本只存凭证和挑战的摘要、一个基于 UTC 日期的带密钥网络摘要、到期时间及预算计数。网络按 IPv4 或 IPv6 /64 分组，共享网络会共用额度。凭证核销、访客计数与全站预留由同一条 D1 语句原子完成。跨午夜需重新校验。过期记录由每小时任务清理。应用不记录或保存原题、请求图片、原始挑战、密钥或完整 IP。IP 在 Worker 内用于派生网络摘要；Turnstile 作为第三方仍会处理网络与浏览器信号。[Turnstile 隐私](https://www.cloudflare.com/turnstile-privacy-policy/)
- 文字最多 4000 UTF-16 单元。客户端核对支持格式、MIME、魔数和体积，选区压缩为长边不超 1280 像素、体积不超 512 KiB 的 JPEG，去除 EXIF、注释等元数据。Worker 再核对数据 URL、魔数、分段、尺寸和字节数。整个解题请求最多 720000 字节。Siteverify 超时 5 秒。Cloudflare 默认不缓存这些响应。
- Worker 使用 DeepSeek Flash 非流式 JSON，关闭思考，最多 1024 输出 token，上游响应不超过 32768 字节。只接受正常完成的单条助手消息，结果须为 `{"status":"solved","answer":"简答","points":"要点"}` 或 `{"status":"uncertain"}`。上游超时 20 秒，可在请求期间取消。离线、拒答、欠条件或失败均保留待生成和原图。AI 答案标为待核对，可确认、存疑或手改。[DeepSeek 协议](https://api-docs.deepseek.com/api/create-chat-completion/)
