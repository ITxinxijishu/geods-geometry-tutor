# Contributing

感谢你愿意参与改进本项目！以下是贡献流程与约定。

## 开发环境

```bash
python -m venv .venv
# Windows
.venv\Scripts\activate
# macOS / Linux
source .venv/bin/activate

pip install -r requirements.txt
cp .env.example .env        # Windows: copy .env.example .env
python manage.py migrate
python manage.py runserver 127.0.0.1:8000
```

`AI 出题 / AI 讲解` 需要在上一步创建的 `.env` 中填写 `DEEPSEEK_API_KEY`；
不填也可以正常浏览示例题、使用编辑器与图形渲染。

## 提交前自检

```bash
python manage.py check
node test/test_geods.js      # 解析器 + 求解器回归测试
node test/check_render.js    # 渲染器冒烟测试
node test/boot_test.js       # 前端启动模拟（含接口失败兜底）
```

若改动了前端交互，建议本地启动服务后再跑一次真实浏览器端到端测试：

```bash
node test/e2e_full.js        # 默认 http://127.0.0.1:8010，可用 GEODSL_BASE 覆盖
```

## 提交规范

- 分支：从 `main` 切出 `feat/xxx`、`fix/xxx`、`docs/xxx`。
- 提交信息建议使用 Conventional Commits：`feat: 支持圆弧面积标注`。
- 一次 PR 只做一件事，附带自检结果与（如涉及 UI 的）前后截图。
- 修改 GeoDSL 语法时，必须同步更新 `geo_app/services/prompts.py` 中的语法说明与 README 的语法速查表。

## 安全约定（重要）

- **不要提交任何真实密钥、令牌或个人信息**。项目通过 `.env` 注入配置，`.env` 已在 `.gitignore` 中。
- 若误提交了密钥：立刻在服务商后台吊销并重新生成，然后从提交历史中彻底清除（`git filter-repo`）。
- 不要在代码中硬编码本机绝对路径；需要路径时读取环境变量或使用相对路径。

## 代码风格

- Python：PEP 8，4 空格缩进，模块与函数保留中文 docstring。
- JavaScript：ES5 兼容写法，前端不引入框架、不使用 CDN。
- 注释说明「为什么」，而不是复述「是什么」。

## 行为准则

参与本项目即表示同意遵守 [Contributor Covenant 2.1](https://www.contributor-covenant.org/version/2/1/code_of_conduct/)。
