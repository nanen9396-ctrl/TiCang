# 题仓公开站 · 可选 DeepSeek 解题

同一个 HTTPS 域名同时服务静态网页和同源解题接口。访客无需注册即可本地 OCR、录题、备份和复习。网页构建只有一份。云解题由 Worker 和 D1 控制，默认关闭，原生包始终使用本机模式。测试站与宣传站使用相同代码，按环境设置主机、Turnstile、独立数据库和额度。需要沿用访客的 IndexedDB 数据时，继续使用原来的浏览器源。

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

打开本机 8799 端口即可使用题仓。`GET /api/solve/status` 与解题接口在示例配置中返回 503 和 `{"enabled":false}`。也可仅托管 `dist/client`，或者沿用仓库的 Sites 静态 Worker。只有后端返回启用状态，已保存题目的详情才会显示解题入口。原图和 OCR 功能无需访问解题接口。

## 公开域名配置

以下线上步骤由获得部署授权的管理员执行。先让公开站以关闭状态运行。

1. 核实 DeepSeek 专用账户的调用权限、当前价格、余额或赠送额度、到期时间和独立消费上限。确认能发送核对后的题干及可选题图，核对学生资料、数据处理地域和保留政策，记录批准的用途与有效期。额度或授权无法核实时，保持关闭。预算只管理题仓通过该 D1 放行的请求，无法约束其他应用或账户用量。使用专用凭证，并停用自动充值。
2. 建立一个专用 D1。所有使用同一份 DeepSeek 授权额度的生产版本和地区使用同一个写入库。依次执行 `solver/budget.sql` 和 `solver/public-budget.sql`；从旧方案升级前先停旧 Worker 的解题入口并排空在途请求。已有日/累计请求计数会保留，首次建公开策略时按每次 1,049,600 tokens、315,802 microUSD 补记历史预留并沿用 UTC 日期。重跑不会重置已有策略。启用前核对旧账单，如果历史实际消耗或核准的保守预留更高，须调高对应的 tokens_today、tokens_total、microusd_today、microusd_total。新策略默认关闭。复制 `solver/wrangler.example.toml` 到同目录下忽略提交的 `wrangler.toml`，填入数据库 ID 与名称、公开完整 HTTPS 源 `SOLVE_ORIGIN`（无尾斜杠）、Turnstile 公开 `TURNSTILE_SITE_KEY`。保持 `SOLVE_ENABLED = "false"`，禁用 workers.dev 与版本预览 URL，保留每小时清理及按路径调用 Worker 的配置。
3. 将静态资源和 Worker 绑定到计划沿用的公开自定义域名。通常使用 **Workers & Pages → Settings → Domains & Routes → Custom Domain**。同一个域名只能按批准的发布流程切换，避免同时挂载一个绕过边缘校验的其他入口。Workers 路由仅服务三个 API，其他资源优先走静态服务。完整域名配置由站点管理员处理。[Custom Domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)
4. 在该域名所在 zone 的 **Security → WAF → Custom rules** 建一条 **Block** 规则。只限制解题前缀。直连访客的 `CF-Connecting-IP` 由 Cloudflare 提供；同区 Worker 子请求可修改该值，所以必须先阻断子请求。应用层还拒绝含 CF-Worker 标记和来自跨区 Worker 保留地址的请求。该标记在部分处理阶段不可见，必须用上述 WAF 字段阻断。关闭 Pseudo IPv4 的 Overwrite Headers 设置，保留原始 IPv6 前缀用于限流。上线前需确认此规则与 Worker 同时生效，规则改变时先停解题。[Worker 来源字段](https://developers.cloudflare.com/ruleset-engine/rules-language/fields/reference/cf.worker.upstream_zone/) · [连接 IP 的边界](https://developers.cloudflare.com/fundamentals/reference/http-headers/#cf-connecting-ip)

   ```text
   (http.host eq "ticang.example.com" and
     (http.request.uri.path eq "/api/solve" or starts_with(http.request.uri.path, "/api/solve/")) and
     (cf.worker.upstream_zone ne "" or ip.src eq 2a06:98c0:3600::103))
   ```

5. 建一个 Turnstile **Managed** 小组件，把公开域名加入允许主机。保留 Worker 配置的 `SOLVE_RATE_LIMIT`。如该站的免费配额仍有可用 WAF 速率限制规则，可在相同路径对异常流量再做边缘拦截；D1 全局预算始终执行。禁用请求体记录、实时尾部日志、追踪与额外的第三方采样。示例关闭 Workers Observability。只有访客逐题同意后，网页才加载 Turnstile 的脚本。若站点另设 CSP，按官方说明允许 Turnstile 脚本与框架源。[Turnstile 配置](https://developers.cloudflare.com/turnstile/get-started/) · [CSP](https://developers.cloudflare.com/turnstile/reference/content-security-policy/)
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
- Worker 向 Siteverify 校验成功标记、hostname、action 与挑战时间。每个通过的挑战最多签发一枚高随机性匿名凭证，有效 90 秒，与该日网络键绑定。D1 只存凭证和挑战的摘要、一个基于 UTC 日期的带密钥网络摘要、到期时间及预算计数。网络按 IPv4 或 IPv6 /64 分组，共享网络会共用额度。凭证核销、访客计数与全站预留由同一条 D1 语句原子完成。跨午夜需重新校验。过期记录由每小时任务清理。应用不记录或保存原题、请求图片、原始挑战、密钥或完整 IP。IP 在 Worker 内用于派生网络摘要；Turnstile 作为第三方仍会处理网络与浏览器信号。[Turnstile 隐私](https://www.cloudflare.com/turnstile-privacy-policy/)
- 文字最多 4000 UTF-16 单元。客户端核对支持格式、MIME、魔数和体积，选区压缩为长边不超 1280 像素、体积不超 512 KiB 的 JPEG，去除 EXIF、注释等元数据。Worker 再核对数据 URL、魔数、分段、尺寸和字节数。整个解题请求最多 720000 字节。Siteverify 超时 5 秒。Cloudflare 默认不缓存这些响应。
- Worker 使用 DeepSeek Flash 非流式 JSON，关闭思考，最多 1024 输出 token，上游响应不超过 32768 字节。只接受正常完成的单条助手消息，结果须为 `{"status":"solved","answer":"简答","points":"要点"}` 或 `{"status":"uncertain"}`。上游超时 20 秒，可在请求期间取消。离线、拒答、欠条件或失败均保留待生成和原图。AI 答案标为待核对，可确认、存疑或手改。[DeepSeek 协议](https://api-docs.deepseek.com/api/create-chat-completion/)
