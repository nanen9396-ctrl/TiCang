# 题仓比赛版 · DeepSeek 私有解题

默认关闭。公开演示和原生包用本机 Tesseract，普通题显示「答案待生成」。私有版本用单独的 Cloudflare Worker 托管静态应用与同源 `POST /api/solve`。只有用户明确同意，才向 DeepSeek 发送本题文字和可选的裁剪图。真实模型准确率、账户额度、云端访问策略与计费尚待实际授权后验证。

## 无密钥复跑

在仓库的 `app` 目录使用 Node 24 和 pnpm 12。安装依赖及 Chromium 需要下载公开资源。以下测试只使用隔离数据。浏览器测试拦截网络，Node 契约测试替换外部请求、生成临时签名身份、用内存 SQLite 执行实际预算 SQL。

```sh
pnpm install --frozen-lockfile
pnpm exec playwright install chromium
pnpm run build
node --test tests/solver-contract.test.mjs
pnpm exec playwright test -c playwright.solver.config.ts
pnpm dlx wrangler@4.76.0 deploy --dry-run -c solver/wrangler.example.toml
pnpm dlx wrangler@4.76.0 dev -c solver/wrangler.example.toml --local --ip 127.0.0.1 --port 8799
```

本机端口 8799 打开首页。示例配置下 POST /api/solve 返回 503 和 `{"enabled":false}`，不会访问模型。Ctrl+C 停止。需单独查看私有交互时，运行 `VITE_SOLVER_ENABLED=true pnpm exec vite --host 127.0.0.1`。此 Vite 端口只提供界面，发送请求会失败，隔离模拟响应仅存在于测试中。

## 公开预览

使用独立的公开域名。清除构建环境中的 `VITE_SOLVER_ENABLED` 或设为 false，执行 `pnpm run build`，只发布 `dist/client` 的静态产物，或沿用原 Sites 静态 Worker。公开域名不挂解题路由、Access 应用凭据或模型密钥。私有构建会覆盖同一输出目录，两套构建请分开保管。原生包始终禁用服务。公开与私有站点的本机数据按域隔离。

## 私有预览 · 仅由获授权的管理员操作

1. 取得向 DeepSeek 发送题干与选区的授权，确认学生隐私和上游留存政策。在 [DeepSeek 控制台](https://platform.deepseek.com/) 核实专用账户可用余额、免费额度有效期、最新单价与消费上限，保留核验记录。核实 Cloudflare 资源可用额度。没有可验证额度或无法保证费用符合授权范围时，保持关闭。请求数与金额并非固定换算，按最坏输入、图像和输出成本留余量。
2. 在 Cloudflare Zero Trust 的 Access → Applications 创建自托管应用，覆盖完整私有 HTTPS 主机（含 /api/solve）。只 Allow 指定评委或测试人员，使用登录校验，拒绝匿名和 Bypass。记录应用 AUD 与团队域名前缀。Worker 使用团队公钥验签并检查签发者、AUD、过期时间和主体。配置说明见 [Access JWT](https://developers.cloudflare.com/cloudflare-one/identity/authorization-cookie/validating-json/)。
3. 在 Cloudflare D1 建立一个专用数据库。所有消耗该份额度的 Worker 和地区共用该库。在 D1 Console 执行 `solver/budget.sql`。初始日限、总限和授权有效期均为零。复制 `solver/wrangler.example.toml` 为同目录本机专用 `wrangler.toml`，填写 database_id、database_name、SOLVE_ORIGIN（完整私有 HTTPS 源，无路径或尾斜杠）、ACCESS_TEAM（仅团队前缀）、ACCESS_AUD。保持 SOLVE_ENABLED 为字符串 "false"，禁用 workers.dev 和额外预览 URL。
4. 在隔离的私有构建目录执行 `VITE_SOLVER_ENABLED=true pnpm run build`，再执行 `pnpm dlx wrangler@4.76.0 deploy -c solver/wrangler.toml --dry-run`。核对资产目录只含网页文件。获得独立部署授权后，管理员才可去掉 --dry-run 发布关闭状态的 Worker，并在 Workers & Pages → ticang-private-solver → Settings → Domains & Routes 绑定已受 Access 保护的私有主机。验证未登录或非允许身份无法进入。禁用请求体采样、调试代理记录和含题干或图像的日志。
5. **安全密钥入口**。在 [DeepSeek API Keys](https://platform.deepseek.com/api_keys) 创建专用凭证。进入 [Cloudflare 控制台](https://dash.cloudflare.com/) → Workers & Pages → ticang-private-solver → Settings → Variables and Secrets → Add，类型选 Secret，名称仅用 `DEEPSEEK_API_KEY`。也可在可信终端使用下列交互命令，在隐藏输入提示中粘贴。禁止填进 VITE 变量、源码、聊天、命令参数或配置文件。[Workers Secrets](https://developers.cloudflare.com/workers/configuration/secrets/)

   ```sh
   pnpm dlx wrangler@4.76.0 secret put DEEPSEEK_API_KEY -c solver/wrangler.toml
   ```
6. 由额度负责人在 D1 Console 用核准值替换下面三个占位符。日界线为 UTC 零点（香港时间 08:00）。总上限为从启用起累计允许的请求数，包含已用次数。授权到期时间为 UTC。数据库只存预算及计数。

   ```sql
   UPDATE solve_budget SET daily_limit=<每日请求上限>, total_limit=<累计请求上限>,
     valid_until=unixepoch('<UTC 年月日 时分秒>') WHERE id=1;
   SELECT day, used_today, daily_limit, used_total, total_limit,
          datetime(valid_until,'unixepoch') AS expires_utc FROM solve_budget;
   ```

7. 确认上述授权、额度和访问控制均有效后，将私有配置 SOLVE_ENABLED 改为 "true" 并按已批准的发布流程更新私有 Worker。登录后先用合成题核验真实响应、取消、欠条件、来源与预算扣减，再决定是否开放。禁止拿真实学生资料做联调。紧急停用时先执行 `UPDATE solve_budget SET valid_until=0 WHERE id=1;`，再关闭服务开关并撤销凭证。已发出的推理可能继续计费。

## 逐题使用与边界

先在本机选库、OCR、检查题干并保存。进入目标库 → 查看错题。明确订正和已填答案优先。先遮挡个人信息，检查题干也没有姓名等文字，修改后保存。默认只显示题干预览。图形题可勾选附图，调整四边，核对压缩预览后点击同意并再确认。若无法裁掉个人信息，取消附图或放弃发送。每次重试重新授权。文字已包含的内容也会发出。

- 只接受 prompt（1–4000 UTF-16 单元）及可选 image。浏览器检查 JPEG/PNG/WebP 的 MIME 与文件头，原文件最大 20 MiB。只重绘选区，按长边 1280 像素和 512 KiB 压缩为单扫描 JPEG，删除 EXIF、注释等元数据，Worker 复查数据 URL、魔数、分段、尺寸和字节上限。格式不支持时可取消附图。完整原图、笔记、试答与库内其他题目留在本机。请求图只驻留内存。
- 请求最多 720000 字节。每个 Cloudflare 位置每分钟限 5 次，另由 D1 单条条件更新在调用前预扣全局日和总预算。无授权、配置不全、计数失败、过期或超额自动停止。失败或取消后不退已预扣名额，避免重复消耗。预算由管理员核实并录入，应用不会自动查询余额。
- 仅向 https://api.deepseek.com/chat/completions 发送 deepseek-flash 非流式请求。JSON 模式、关闭思考、最多 1024 输出 token、上游响应至多 32768 字节。只接受正常结束的单条助手消息，结果必须为 `{"status":"solved","answer":"简答","points":"要点"}` 或 `{"status":"uncertain"}`，答案和要点最多 800 和 1000 个 UTF-16 单元。[图文协议](https://api-docs.deepseek.com/guides/vision/) · [Chat Completions](https://api-docs.deepseek.com/api/create-chat-completion/)
- 上游超时 20 秒，网页超时 28 秒。请求中可取消，进入本机保存阶段即停止接受取消。断连传播依赖运行环境。拒答、欠条件、离线、格式错误或失败保持待生成，可在详情重试。数据库写入前再次核对原题、版本和答案。AI 结果标为待核对，可确认、存疑或手改保存。
