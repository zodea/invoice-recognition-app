# 项目工作约定

- 当前使用的正式版以 `stable` 为固定开发分支，本地修改、commit 和 push 均在 `stable` / `origin/stable` 上进行，不为每次更新另开分支。
- `main` 保留此前开发跨度较大的版本。除非用户另行明确要求，保持其内容不变，不将两套代码互相合并。
- 每次完成代码或界面更新，先运行相应验证，再创建一版 commit 并 push 到 `origin/stable`。回复中提供 commit 编号和推送结果；推送失败时明确说明原因。
- 修改 TypeScript/JavaScript/Vue 后必须运行测试与门禁检查（`pnpm typecheck`、`pnpm lint`、`pnpm test`）；安装依赖优先使用 `pnpm`，新增生产依赖前先征求用户确认。
- 每次升级桌面端版本号（使用 `pnpm version:sync <version>` 统一同步 `package.json`、`tauri.conf.json`、`Cargo.toml`）并执行 `pnpm tauri:build` 产出新安装包（归档至 `../安装包/`）后，需同步执行 `pnpm release:sync` 在 GitHub 上基于 `stable` 分支创建或更新对应 `v<version>` Release，同时自动触发并回拉云端 macOS `.dmg` 安装包，确保每次版本更新同步发布并归档 Windows（`*-setup.exe`）与 macOS（`*.dmg`）双端版本（单个安装包体积均控制在 40 MB 以内）。
- 提交内容限于源码、测试和项目文档。真实票据、台账、凭证、密钥、安装包及临时文件保留在本地（安装包仅作为 GitHub Release 资产上传，不入 Git 仓库）。
