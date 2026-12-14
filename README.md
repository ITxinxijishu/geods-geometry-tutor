# 几何 AI 助教 · GeoDSL

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Python](https://img.shields.io/badge/python-3.8%20%7C%203.10%2B-3776ab.svg)](https://www.python.org/)
[![Django](https://img.shields.io/badge/django-4.2-092e20.svg)](https://www.djangoproject.com/)
[![Dependencies](https://img.shields.io/badge/runtime%20deps-Django%20only-brightgreen.svg)](requirements.txt)

基于 **GeoDSL v2.0** 几何题结构化描述语法构建的 Web 应用，把「AI 自动出题 → 图形唯一渲染 → AI 分步讲解」串成一条闭环链路，覆盖小学一年级至初三（9 年级）的平面图形题。

前端为原生 HTML / CSS / JavaScript（无框架、无 CDN、无构建步骤），后端为 Django 4.2 + SQLite，AI 能力通过 DeepSeek API 提供。

> **GeoDSL v2.0** 是一种面向平面几何的文本描述语法：一段文本描述图形结构与已知条件，前端解析后由约束求解器解出唯一坐标，再渲染为 SVG。同一段代码永远渲染出同一张图。

---

## ✨ 功能一览

| 模块 | 说明 |
| --- | --- |
| AI 自动出题 | 按学段（小学 / 初中）、年级、知识点、难度、题型（计算 / 证明 / 填空）筛选，一键调用大模型生成严格符合 GeoDSL v2.0 语法的题目 |
| 图形渲染 | 前端解析器 + 唯一性约束求解器（Levenberg–Marquardt 数值求解 + 方位后处理）+ SVG 矢量渲染，同一份代码永远渲染出同一张图 |
| 手动编辑 | 代码编辑器带行号、语法高亮、实时校验、错误行标注与中文修正建议，输入即预览 |
| AI 讲解 | 思路分析 / 分步解答 / 最终结论三段式，SSE 流式逐字输出，关键步骤自动高亮图形元素，支持连续追问 |
| 辅助线 | 默认隐藏，一键显示 / 隐藏虚线层 |
| 历史与收藏 | 出题自动入库，可回看、复用、删除、收藏 |
| 主题 | 浅色 / 深色一键切换，SVG 图形配色自动联动 |
| 移动端 | 全响应式布局，双指缩放、拖动平移、点拖拽、测量工具 |

## 📸 界面预览

浅色主页（筛选 + 图形 + 题目）：

![主页](docs/screenshots/01-home.png)

深色主题：

![深色主题](docs/screenshots/02-dark.png)

AI 分步讲解（关键步骤自动高亮图形元素）：

![AI 讲解](docs/screenshots/04-explain.png)

移动端布局：

![移动端](docs/screenshots/09-mobile.png)

## 🚀 快速开始

要求：Python 3.8–3.12（推荐 3.10+）。

```bash
# 1. 创建虚拟环境并安装依赖（运行时仅依赖 Django）
python -m venv .venv
.venv\Scripts\activate            # Windows
# source .venv/bin/activate       # macOS / Linux
pip install -r requirements.txt

# 2. 配置环境变量（AI 功能需要 DeepSeek API Key，可不填）
copy .env.example .env            # Windows
# cp .env.example .env            # macOS / Linux
# 然后编辑 .env，填入 DEEPSEEK_API_KEY=sk-...

# 3. 初始化数据库
python manage.py migrate

# 4. 启动服务
python manage.py runserver 127.0.0.1:8000
```

打开 <http://127.0.0.1:8000> 即可使用。首页自带 3 道不同难度的示例题，**不配置 API Key 也能预览图形渲染、编辑器与交互**。

Windows 用户也可以直接双击 `run.bat`（默认端口 8010，可用 `run.bat 8020` 指定端口）：脚本会自动创建 / 修复虚拟环境并安装依赖；如果虚拟环境不可用，会回退到 `.deps` 模式（依赖解压到项目内，不写系统目录，见 `run-deps.bat`）。

### 配置项

所有配置都通过环境变量或项目根目录的 `.env` 文件读取，**仓库内不含任何密钥**。可参考 [`.env.example`](.env.example)：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `DEEPSEEK_API_KEY` | 空 | DeepSeek API 密钥；为空时 AI 功能会提示未配置，其余功能正常 |
| `DEEPSEEK_BASE_URL` | `https://api.deepseek.com` | 接口地址，可指向自建代理 |
| `DEEPSEEK_MODEL` | `deepseek-chat` | 模型名称（如 `deepseek-chat` / `deepseek-reasoner`） |
| `DEEPSEEK_TIMEOUT` | `120` | 单次请求超时（秒） |
| `DEEPSEEK_MAX_TOKENS` | `4096` | 讲解流式生成的最大 token 数 |
| `DJANGO_SECRET_KEY` | 开发占位值 | 生产环境必须替换 |
| `DJANGO_DEBUG` | `true` | 设为 `false` 关闭调试 |
| `DJANGO_ALLOWED_HOSTS` | `127.0.0.1,localhost` | 逗号分隔的允许主机名 |

> 部署到公网时：设置 `DJANGO_DEBUG=false`、提供随机 `DJANGO_SECRET_KEY`、配置 `DJANGO_ALLOWED_HOSTS`，并用 Nginx 等托管 `static/`（取决于 `STATIC_URL`）。

## 📁 目录结构

```text
geods-geometry-tutor/
├── manage.py                     # Django 入口
├── requirements.txt              # 运行时仅 Django==4.2.16（HTTP 用标准库）
├── run.bat                       # Windows 一键启动（venv，失败回退 .deps）
├── run-deps.bat                  # Windows 受限环境启动（依赖装到 .deps）
├── .env.example                  # 配置模板（复制为 .env）
├── shuxue_project/               # 项目配置（settings / urls / wsgi / asgi）
├── geo_app/                      # 核心业务 app
│   ├── models.py                 # QuestionRecord（题目 / 历史 / 收藏）+ ExplanationRecord
│   ├── views.py                  # 页面入口 + 6 个 JSON API（限流 / 校验 / SSE 流式）
│   ├── services/
│   │   ├── deepseek_client.py    # 大模型调用封装（urllib，重试，SSE 解析）
│   │   ├── prompts.py            # 内置完整 GeoDSL v2.0 语法 Prompt（出题 / 讲解）
│   │   ├── rate_limit.py         # 进程内滑动窗口限流器
│   │   └── topics.py             # 小学→初三知识点目录（前端下拉数据源）
│   ├── templates/geo_app/index.html
│   └── static/geo_app/
│       ├── css/main.css          # 响应式 + 双主题设计系统
│       └── js/
│           ├── geods/parser.js   # 解析器（词法 / 语法 / 语义 + 中文错误提示）
│           ├── geods/solver.js   # 唯一性约束求解器（LM + 软锚点 + 方位后处理）
│           ├── geods/renderer.js # SVG 渲染器（图层 / 标注 / 高亮 / 主题）
│           ├── geods/geods.js    # 门面：parse → solve → render + 题目中文化
│           ├── geods/examples.js # 3 道内置示例题
│           ├── geods/editor.js   # 代码编辑器（行号 / 高亮 / 错误标注）
│           └── app.js            # 应用主逻辑（出题 / 讲解流 / 历史 / 交互）
├── scripts/fetch_deps.py         # 受限环境下的离线依赖安装脚本
├── docs/screenshots/             # README 使用的界面截图
└── test/                         # 回归测试与端到端测试
```

## 🔌 API 文档

所有接口返回 `{"code": 0, "data": ...}`；错误返回 `{"code": 1, "message": "中文提示"}`。

| 接口 | 方法 | 说明 |
| --- | --- | --- |
| `/api/health` | GET | 健康检查 |
| `/api/topics` | GET | 知识点目录（学段 / 年级 / 知识点，前端下拉数据源） |
| `/api/generate` | POST | 出题。body：`{stage, grade, topic, difficulty, qtype}`；限流 6 次/分/IP |
| `/api/explain` | POST | 讲解。body：`{geodsl, question?, followup?, messages?, question_id?}`；**SSE 流式响应**；限流 10 次/分/IP |
| `/api/history` | GET | 历史列表，query：`favorite=1&limit=&offset=` |
| `/api/history` | POST | 手动保存题目（`source` 限 `manual/example`） |
| `/api/history/<id>` | DELETE | 删除记录 |
| `/api/history/<id>/favorite` | POST | 切换收藏 |

讲解接口的 SSE 事件流格式（`text/event-stream`）：

```text
data: {"status":"start"}
data: {"delta":"【思路分析】"}
data: {"delta":"..."}
data: {"done":true}
（出错时）data: {"error":"中文错误信息"}
```

## 📐 GeoDSL v2.0 语法速查

九个区块：`META / CANVAS / DEF / STYLE / MARK / GIVEN / AUX / INTERACTIVE / QUESTION`。
先定义图元 → 描述关系 → 给出问题；运算符同时支持符号与英文关键字（`//` = parallel、`⊥` = perpendicular、`=` = equal 等）。

```text
META:            id/grade/type(calc|proof|choice|fill)/score/source/title
CANVAS:          mode=auto（自动拓扑）| coordinate（坐标模式，GIVEN 中用 A = (x, y)）
DEF:             point/segment/line/ray/angle/vector
                 triangle · right_triangle ABC [B] · isosceles_triangle ABC [A] · equilateral_triangle
                 parallelogram · rectangle · rhombus · square · trapezoid ABCD [AB//CD]
                 right_trapezoid ABCD [A] · isosceles_trapezoid · regular_polygon ABCDE [n=5] · polygon
                 circle O [r=5|diameter=AB|passes=A] · arc AB [center=O] · sector OAB · chord AB of circle O
                 派生点：midpoint(AB) / foot(A,BC) / intersection(AB,CD) / circumcenter(△ABC)
                         incenter(△ABC) / centroid(△ABC) / reflect(A,BC) / divide(AB,2:3)
STYLE:           .aux: / .highlight: / #元素ID: / global:（stroke、stroke_dash、stroke_width…）
MARK:            right_angle at B of ∠ABC · equal_mark on AB, CD [level=2] · equal_angle_mark
                 parallel_mark · length_label AB = 5cm · angle_label ∠ABC = 30° · area_label △ABC = 12cm²
                 hide_label O · offset_label A [10, -5]
GIVEN:           AB // CD · AB ⊥ BC · AB intersects CD at E · A, B, C collinear
                 D lies_on segment|line BC · A lies_on circle O · AB is_tangent_to circle O at C
                 AB horizontal · A is_left_of B · C is_above line AB · ∠ACB is_acute · P is_on_minor_arc AB
                 AB = 5cm · AB = CD = EF · AB : BC = 2 : 3 · ∠ABC = 30° · ∠ABC = 2 * ∠ACB
                 AB + BC = 12 · area(△ABC) = 12cm² · perimeter(△ABC) = 24cm · radius(circle O) = 3cm
                 △ABC rotate around C by 60° to △A'B'C · reflect over BC · translate by vector AD
AUX:             connect A to E, E on BC · draw perpendicular from A to BC, foot H
                 draw BE ⊥ AC, E on AC · extend AB to D, BD = AB
                 draw parallel to AC through B, meets CD at E · draw tangent from A to circle O, touch point T
INTERACTIVE:     draggable = [A, B] · toggle_aux · realtime_calc · slider t: [0, 10, 0.1] = 0
                 show_answer · measure_tool
QUESTION:        1: find length of BC · 2: find measure of ∠BAC · 3: prove AB = CD · 4: find area of sector OAB
```

**唯一性强制规则**（自动拓扑模式必须满足，AI 出题与解析器共同遵守）：

1. 必须指定一条基准边为水平方向（如 `BC horizontal`）；
2. 必须指定关键点的左右 / 上下方位（`B is_left_of C`、`A is_above line BC`）；
3. 多解场景必须明确限定位置（线段上 / 延长线上、劣弧 / 优弧、锐角 / 钝角）；
4. 画布统一 `scale_fit = true` + 固定 `padding`。

> 坐标模式（`mode = coordinate`）下用 `A = (x, y)` 在 `GIVEN` 块声明坐标，配合 `x_range/y_range` 做像素级精确渲染。

## 🖥 前端使用说明

- **出题**：选择学段 / 年级 / 知识点 / 难度 / 题型 → 点「AI 出题」；生成后图形、题目、问题同步展示，可一键重新出题。
- **图形交互**：滚轮缩放、拖动平移、双指捏合（移动端）、拖动图中可拖点实时重算、测量工具（两点测距 / 三点测面积）、滑块参数实时联动。
- **编辑**：切到「编辑 GeoDSL」页签，代码实时校验并预览；点错误项可跳转到对应行；`Ctrl+Enter` 直接提交讲解。
- **讲解**：流式输出三段式讲解；点任一步骤卡片可高亮图形中对应元素；可控制辅助线虚线层；底部输入框可连续追问。
- **历史**：顶栏「历史记录」查看全部 / 收藏，可打开、收藏、删除。

## 🧪 测试

```bash
# 解析器 + 求解器回归测试（50+ 断言：等腰 / 矩形 / 圆切线 / 坐标 / 旋转平移 / 正多边形…）
node test/test_geods.js

# 渲染器冒烟（Node + 最小 DOM 桩）
node test/check_render.js

# 前端启动模拟（DOM 桩）：API 正常 + 接口失败本地兜底 两场景
node test/boot_test.js

# 真实浏览器端到端测试（需先启动服务，且本机装有 Edge 或 Chrome）
# 覆盖首屏 / 主题 / 示例 / Tab / AI 讲解 + 追问 / 编辑器 / 拖点 / 测量 / 历史 / 移动端布局 / 运行期错误
node test/e2e_full.js          # 默认 http://127.0.0.1:8010，可用 GEODSL_BASE 覆盖

# 后端自检 + 讲解 SSE 流实测
python manage.py check
python test/check_explain.py
```

> 端到端测试通过浏览器 DevTools 协议驱动无头浏览器，脚本零第三方依赖。浏览器路径按平台自动探测，也可用环境变量 `EDGE_PATH` 指定。
> 页面底部的全局错误提示会把任何未捕获的 JS 错误显示出来并记录到 `window.__geodsErrors`，便于自查。

## ⚠️ 常见问题

- **AI 出题 / 讲解失败**：先确认 `.env` 中的 `DEEPSEEK_API_KEY` 已填写并重启服务，再检查网络；接口自带一次重试，触发限流时稍后再试。
- **语法错误**：编辑器与错误列表会给出中文修正提示（如「未定义的点，请先在 DEF 块声明」）。
- **图形不收敛**：图形区会显示求解警告；请检查已知条件是否自相矛盾，或按唯一性规则补充方位条件。
- **pip 无法写入系统目录（受限环境）**：用 `python scripts/fetch_deps.py` 把依赖解压到 `.deps`，再以 `PYTHONPATH=.deps python manage.py runserver` 启动；Windows 可直接运行 `run-deps.bat`。

## 🧩 扩展指南

- **新增知识点**：修改 `geo_app/services/topics.py` 的目录即可，前端下拉自动同步。
- **扩展语法**：解析器按区块拆分了解析函数；求解器的约束系统以 `{f, w, desc}` 残差方程组织，新约束只需 push 一个残差函数；渲染器按图层分组，新增图元在对应层绘制并 `reg(name, node)` 注册即可参与讲解高亮。
- **换模型 / 接口**：只改 `.env` 中的 `DEEPSEEK_BASE_URL` / `DEEPSEEK_MODEL`，任何兼容 OpenAI Chat Completions 协议的服务都可接入。

## 📄 技术要点

- **唯一渲染**：所有点都是变量；欠定自由度由「确定性种子 + 软锚点」收敛到唯一解；`horizontal / is_left_of / is_above / is_acute / is_on_minor_arc` 在求解后做镜像 / 反射后处理并复查硬约束，消除多解。
- **讲解协议**：模型输出 `【思路分析】【分步解答】【步骤N】【高亮】元素列表【最终结论】`，前端流式解析并驱动 SVG 高亮。
- **限流**：进程内滑动窗口（单进程开发部署够用）；多进程生产部署可替换为 Redis 实现。

## 🤝 贡献

欢迎提交 Issue 与 Pull Request，请先阅读 [CONTRIBUTING.md](CONTRIBUTING.md)。**提交前请确认没有把 `.env`、密钥或本机路径带入仓库。**

## 📄 许可证

[MIT](LICENSE) © GeoDSL contributors
