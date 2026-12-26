# 寻境 · 智能旅行手账

输入城市和天数，用你自己的大模型生成上午 / 下午 / 晚上完整的多日行程。高德补全真实坐标、照片、评分和开放时间，并按真实道路算出每两站之间步行、公交或打车要多久、花多少钱。行程还会附上天气、每晚住宿建议和人均费用，最后能生成带路线地图的分享长图或短链接。

纯 Node.js 实现，**零第三方依赖**（用户数据存 Node 自带的 `node:sqlite`）。前端是原生 JS 和 Leaflet，后端是一个 `server.cjs`。用户注册登录后按次消耗积分，模型地址、API Key 和高德 Key 由管理员在后台页面统一配置。

![首页](docs/screenshots/home.jpg)

## 功能一览

| | |
|---|---|
| **AI 规划** | 任意 OpenAI 兼容 Chat Completions 接口（填完整地址、模型名、Key），支持“获取模型”列表。可选节奏、预算、主题、交通方式和出发日期。 |
| **附近微旅行** | 切到“📍 附近微旅行”通过浏览器定位（配合高德逆地理编码识别当前街道/城市，定位失败时可手动输入位置），按 5 / 15 / 50 公里半径规划 1～3 天就近路线。第 1 天首站从当前位置出发，地图标出“起”点和范围圈，并计算当前位置到首站的真实路线。 |
| **推荐去哪玩** | 没想好目的地时切到“推荐去哪玩”：填出发地、天数、范围和想要什么（如“看海、人少”），结合出发日期的季节和节假日推荐 5 个目的地，附这个时候去的理由、单程交通、建议天数、人均总花费和注意事项。有高德 Key 时补上离出发地的真实距离，出发日期在 4 天内还会显示目的地天气。点“就去这”直接生成行程，“换一批”不重复推荐过的。 |
| **初稿先出** | 模型返回后 1～2 秒先显示行程初稿。游玩参考、费用、高德信息、路线和住宿在后台并行补齐，完成后自动替换。 |
| **真实路线** | 同一天相邻两站调用高德路径规划：近的步行，远的按偏好查公交、打车或自驾，显示耗时、距离和费用。公交超过 45 分钟时附打车对比。地图沿真实道路画线。 |
| **天气** | 填了出发日期时，先查高德天气预报（今天起 4 天），让模型把下雨的日子多排室内景点。每天标题显示日期和天气。 |
| **住宿建议** | 多天行程按晚推荐住宿区域（靠近当晚最后一站或次日第一站），附理由、每人每晚参考价和高德“找酒店”链接。 |
| **人均费用** | 门票 / 体验 + 住宿 + 餐饮 + 市内交通，逐项列出。增删景点后自动重算。 |
| **景点信息** | 高德照片、评分、人均、开放时间、地址、电话。AI 整理的游玩参考（亮点、建议时长、适合人群、避坑），并明确标注“AI 整理，非真实用户评论”。 |
| **逐站编辑** | 一键“换成”推荐的替代景点（只查这一个景点，一次模型调用），也能手动改、加一站、删除、按时间排序、在地图上定位。 |
| **小红书 / 大众点评** | 每站有官方站内搜索链接。大众点评内置 2400+ 城市 ID 表，直接打开对应城市的搜索页。 |
| **分享** | 复制短链接 `/?s=ID`。也能生成长图（含路线地图、每天天气、两站交通和住宿），保存、复制或调用系统分享。 |
| **档案** | 行程自动存到浏览器本地档案，可载入、重命名、删除。支持 PWA 离线打开。 |

## 截图

**行程与地图**：按天切换，每天一种颜色。标题旁显示当天的站数、路上总耗时和天气。

![行程与地图](docs/screenshots/itinerary.jpg)

<table>
<tr>
<td width="50%" valign="top">

**两站之间的真实交通**：步行、公交线路、费用，以及打车对比。

<img src="docs/screenshots/legs.jpg" alt="两站之间的交通">
</td>
<td width="50%" valign="top">

**景点详情**：高德大图、开放时间、地址电话，以及 AI 游玩参考。

<img src="docs/screenshots/detail.jpg" alt="景点详情">
</td>
</tr>
</table>

<table>
<tr>
<td width="45%" valign="top">

**分享长图**：路线地图、每天的日期和天气、两站交通、每晚住宿和人均费用都在一张图里。

<img src="docs/screenshots/poster.jpg" alt="分享长图">
</td>
<td valign="top">

### 一次生成的流程

1. （填了日期和高德 Key）查目的地天气预报，写进规划 Prompt
2. 模型生成行程，后端校验时段完整性、坐标和重复景点，缺了就补
3. **推送初稿**，页面立即显示
4. 以下几项并行进行：
   - 高德 POI：照片、评分和更准的坐标，然后用高德路径规划算两站之间的路线
   - 模型分批整理游玩参考和每站费用
   - 模型推荐每晚住宿区域和参考价
5. 合成完整行程，计算人均费用，存入浏览器档案

整个过程通过 SSE 实时显示进度。浏览器断开时，后端会同时取消模型和高德请求。

</td>
</tr>
</table>

## 快速开始

需要 Node.js 22.13 或更高版本（用到 `node:sqlite`），不用 `npm install`。

```powershell
npm start            # Windows 也可以双击 start.cmd
```

打开 <http://127.0.0.1:4174/>，点右上角 **登录** → 注册。**第一个注册的账号就是管理员**（全站只有一个），注册后自动进入后台 <http://127.0.0.1:4174/admin>：

1. **配置 → AI 模型**：填写完整的 Chat Completions 地址（如 `https://api.example.com/v1/chat/completions`）、模型名和 API Key。可以点“获取模型”从 `/models` 列表里选，再点“测试连接”验证，最后“保存”。之前在首页浏览器里存过的旧配置会自动预填。
2. **配置 → 高德 Key（可选，强烈建议）**：高德开放平台 → 控制台 → 应用管理 → 添加 Key，服务平台选 **Web服务**。不填也能用，但没有照片评分、真实路线和天气，两站之间只显示直线距离。
3. **配置 → 积分规则**：注册赠送多少，生成行程 / 推荐去哪玩 / 替换景点 / 游玩参考各扣多少（0 = 免费）。生成行程按天计费：每天单价 × 天数。默认赠送 10，生成行程每天 1（3 天行程扣 3）、推荐 1、替换景点 1、游玩参考免费。首页会按当前选的天数显示本次要扣多少。
4. **配置 → 注册**：可关闭注册。

卖积分（在线支付、兑换码、店铺链接）都在 Haowu 通行证里做，寻境本身不卖积分；不接通行证时只能由管理员在后台给用户加积分。

配置存在服务端数据库里，所有用户共用；后台只显示 Key 的尾号，接口不会把 Key 返回给浏览器。服务端**不会**从环境变量读取模型或高德 Key。

### 账号与积分

- 邮箱 + 密码注册登录，密码 scrypt 加盐哈希，会话是 30 天的 HttpOnly Cookie（数据库只存令牌哈希）。登录注册按 IP 限流（15 分钟 20 次）。
- 生成行程、推荐、替换景点等按次**先扣后用**，模型调用失败自动退回（用户自己取消的不退）；余额不够返回 402。查看分享链接不需要登录。
- 用户点右上角积分可以看积分记录、修改密码；接通行证时有「去 Haowu 通行证购买积分 / 兑换码」入口。
- 后台：**概览**（用户数、今日生成、今日消耗等）、**用户**（搜索、调积分、看流水、重置密码、停用）、**积分流水**、**配置**。
- 管理员忘记密码：在服务器上运行 `npm run admin:reset-password -- 新密码`（Docker 里是 `docker exec xunjing npm run admin:reset-password -- 新密码`）。

### Docker

```bash
docker build -t xunjing .
docker run --rm -p 4174:4174 -e TRUST_PROXY=1 -v xunjing-data:/app/data xunjing
```

数据都在 `data/`：`app.sqlite`（用户、积分、后台配置；旧版兑换码表只留作历史记录）和 `shares/`（分享短链接）。容器不挂卷的话，重启后数据会丢。

### 线上发布（Flow）

线上地址 <https://trip.haowu.fun>。Flow 流水线 `xunjing` 的配置就是仓库里的 `deploy/flow.yaml`：在腾讯云服务器（主机组 `outline-server`）的 `/opt/xunjing` 拉取 GitHub `main` 最新提交 → 跑测试 → 构建镜像 `xunjing:<运行号>` → 用 SQLite 在线备份数据库到 `backups/` → `docker compose` 发布（只绑 `127.0.0.1:14174`）→ 健康检查。1Panel 网站 `trip.haowu.fun` 反向代理到这个端口（需关闭代理缓冲，否则行程生成的流式进度会卡住）。改完代码推送到 GitHub 后，在 Flow 里手动运行 `xunjing` 即可。

### 环境变量（都可选，也可写在项目根目录的 `.env`）

| 变量 | 默认 | 说明 |
|---|---|---|
| `PORT` | `4174` | 监听端口 |
| `DATA_DIR` | `./data` | 数据目录（`app.sqlite` 和分享短链接） |
| `DATABASE_PATH` | `$DATA_DIR/app.sqlite` | 单独指定数据库文件 |
| `TRUST_PROXY` | 空 | 部署在反向代理后面时设为 `1`：来自本机/内网的请求按 `X-Real-IP` / `X-Forwarded-For` 识别客户端 IP |
| `AI_TIMEOUT_MS` | `180000` | 单次模型请求超时（覆盖响应头和响应体读取） |
| `CACHE_TTL_MS` | `600000` | 同参数规划结果缓存时间 |
| `RATE_LIMIT_MAX` / `RATE_LIMIT_WINDOW_MS` | `30` / `60000` | 付费接口限流（登录用户按账号，其余按 IP） |
| `AMAP_WEB_URL` | `https://restapi.amap.com/v3/place/text` | 高德接口地址（测试时可指向模拟服务器，其他高德接口按同一前缀推出） |
| `SOURCE_TIMEOUT_MS` | `8000` | 高德等数据源请求超时 |
| `XHS_SEARCH_API_URL`、`DIANPING_SEARCH_API_URL` 等 | 空 | 接入第三方 JSON 搜索接口，替代站内搜索链接（见 `.env.example`） |

## 规则细节

**交通方式**：直线距离 1.5km 以内（选“步行少一点”时为 0.6km）按步行算。更远的路段：

- 选“公共交通优先”：查公交，超过 45 分钟时附打车对比。
- 选“打车优先”：查驾车，显示高德估算的打车费。
- 选“自驾”：查驾车。

只计算同一天内相邻两站，第一天最后一站和第二天第一站之间不算。增删或替换景点后，缺的路段由前端调用 `/api/legs` 补算。

**坐标**：高德找到的位置离 AI 给的坐标在 50km 以内时，改用高德坐标。

**费用**：`人均 = Σ 每站门票/体验 + 住宿 + (每日餐饮 + 每日市内交通) × 天数`。每晚都有住宿建议价时，住宿按建议价累加，否则按当地每日住宿参考价乘以晚数（天数减 1）计算。估算失败时显示“费用待核实”。

**天气**：高德只提供今天起 4 天的预报，更远的日子只显示日期。行程生成后，可以在结果区的“出发”处改日期。

**小红书 / 大众点评**：这两家没有面向个人开发者的公开搜索接口，所以只提供官方站内搜索链接。大众点评的城市 ID 来自 `dianping.com/citylist`，表里没有的城市退回用必应搜 `site:dianping.com`。

**分享短链接**：短链接 ID 是行程内容哈希的前 10 位，同一份行程总是得到同一个 ID。存储失败时退回把整份行程编码进链接（`?trip=`），旧链接仍能打开。注意：链接是你访问页面用的地址，如果是 `127.0.0.1`，别人打不开，需要把服务部署到公网或局域网地址。

## API

所有 POST 接口都接收 JSON。除登录注册和读取分享外都要登录（Cookie `xj_session`）；模型和高德 Key 一律用后台配置，请求体里带的会被忽略。跨站来源（`Origin` 与 `Host` 不一致）的写请求返回 403。

| 接口 | 说明 |
|---|---|
| `POST /api/plan/stream` | 生成行程，SSE 推送 `progress`（含 `step: 'draft'` 的初稿）、`result` 和 `error` 事件 |
| `POST /api/plan` | 同上，非流式 |
| `POST /api/spot` | 查单个景点（换成 / 手动改） |
| `POST /api/spot-tips` | 为旧行程补单个景点的游玩参考 |
| `POST /api/legs` | 计算若干对景点之间的路线（最多 40 对） |
| `POST /api/geocode/reverse` | 浏览器定位坐标（WGS-84 转 GCJ-02）高德逆地理编码 |
| `POST /api/weather` | 按目的地或 6 位行政区编码查天气 |
| `POST /api/share` / `GET /api/share/:id` | 保存 / 读取分享的行程 |
| `GET /api/config` | 站点状态：模型是否配置、是否有高德、各操作价格、是否开放注册 |
| `POST /api/auth/register` / `login` / `logout`，`GET /api/auth/me` | 注册（第一个账号是管理员）/ 登录 / 退出 / 当前用户 |
| `GET /api/me/ledger`，`POST /api/me/password` | 积分记录 / 改密码 |
| `/api/admin/*` | 后台（仅管理员）：`summary`、`users`（`/:id/points`、`/disable`、`/password`）、`ledger`、`settings`（`model`、`amap`、`pricing`、`site`、`test`、`models`） |
| `GET /health` | 健康检查 |

## 项目结构

```text
server.cjs                 入口：读配置、创建 app、监听端口
planner-core.js            前后端共用：Prompt、行程解析校验、排序、距离、预算、路段 key
src/server/
  app.cjs                  路由、静态文件、参数校验、限流、按次扣积分
  db.cjs                   node:sqlite 建表（users / sessions / point_ledger / settings / redeem_codes）
  accounts.cjs             注册登录、会话、积分扣减退回
  account-routes.cjs       /api/auth/* 与 /api/me/*
  admin-routes.cjs         /api/admin/* 后台接口
  settings-store.cjs       后台配置：模型、高德 Key、积分规则、注册开关
  session.cjs              Cookie、客户端 IP、同源校验
  plan-service.cjs         生成流程编排（天气 → 初稿 → 高德 + 路线 + 参考 + 住宿并行 → 合成）
  plan-stream.cjs          SSE 进度和中途错误事件
  provider.cjs             OpenAI 兼容模型调用、超时、JSON 修复
  model-list.cjs / model-settings.cjs   模型列表与模型配置校验
  amap-client.cjs          高德请求队列（限流自动重试），POI、路线、天气共用
  review-sources.cjs       高德 POI 补全；小红书 / 大众点评链接
  travel-legs.cjs          高德步行 / 公交 / 驾车路径规划
  weather.cjs              高德地理编码 + 天气预报（带缓存）
  spot-tips.cjs            批量游玩参考、每站费用、当地日均价、住宿推荐
  spot-lookup.cjs          单景点查询
  share-store.cjs          分享短链接存储
public/
  index.html  app.js       页面与主交互
  api-client.js            前端调用后端（401 时弹登录，扣积分后刷新余额）
  account.js               顶栏登录 / 积分、注册登录弹窗
  admin.html  admin.js     后台管理页
  trip-model.js            不可变行程更新，编辑后重算
  map-view.js              Leaflet 地图，按路段画真实道路
  source-view.js           高德信息、详情弹窗、来源链接
  share-image.js           canvas 分享长图
  trip-tools.js            档案、分享链接（导出代码保留，按钮暂时隐藏）
  dianping-cities.js       大众点评城市 ID 表
  sw.js                    PWA 离线缓存（网络优先）
scripts/reset-admin-password.cjs   管理员忘记密码时重置
deploy/flow.yaml           Flow 发布流水线
*.test.mjs                 node:test 回归测试（test-session.mjs 是登录辅助）
docs/screenshots/          README 截图
```

## 开发

```powershell
npm run check   # 语法检查全部脚本
npm test        # node:test，目前 106 个用例
```

测试使用假的模型和高德接口，在本机 HTTP 服务上验证流式传输、断连取消、超时、限流、路线规划、天气缓存和短链接，不依赖任何外部服务。

## 可靠性

- 校验上午 / 下午 / 晚上是否完整，缺的时段自动补全。审计坐标范围、重复景点和过长的跳转。
- 同参数的并发请求共用一个上游任务，所有等待者都取消时才真正取消。
- 同参数结果有缓存。按账号 / 连接地址限流；只有开了 `TRUST_PROXY` 且请求来自本机或内网代理时才认 `X-Forwarded-For`。
- 高德请求全局排队，间隔 350ms 发送，遇到 QPS 限流自动重试。单个路段失败只会跳过这一段。
- 来源链接只接受 HTTP/HTTPS。分享 ID 严格校验，防止路径穿越。
- 静态资源离线可用，地图瓦片仍需联网。

## 许可

仅供个人学习使用。景点信息、路线和费用由 AI 与高德数据生成，仅供参考，出行前请自行核实。

## 接入 Haowu 通行证

配齐 `PASS_URL`、`PASS_CLIENT_ID`、`PASS_CLIENT_SECRET`（和 `PUBLIC_URL`）后改用 [Haowu 通行证](https://github.com/haowu8888/haowu-pass) 登录和积分：

- 登录：`/auth/login` 跳通行证，`/auth/callback` 换用户后建本站会话；本地注册、登录、改密码关闭。
- 积分：扣费、退回、后台调整都调通行证接口（idemKey 幂等），本地 `users.points` 和 `point_ledger` 只做缓存和本站统计。
- 老账号：启动时自动迁移（`migrate:xunjing:<id>`），用原邮箱和原密码登录通行证，积分一并转过去；没迁成功的在用户登录时再迁。
- 充值：账号窗口里「去 Haowu 通行证购买积分 / 兑换码」。寻境自己的 XJ 兑换码已下线（下线时没有未用的码）。
