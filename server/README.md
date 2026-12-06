# 在家用电脑运行同步服务

家用电脑保存唯一一份账套。浏览器、桌面网页应用和远端电脑通过 HTTP 读写主机上的 `业务数据.json` 和 `blobs/`。家用电脑需要保持开机并联网。两台电脑同时修改清单时，后保存的窗口会提示“账套已更新”。先记下该窗口尚未保存的修改，重新载入，再核对并补录。

## 在主机上一键启动

1. 安装项目指定的 Node.js 24 和 pnpm。在 `source-stable` 目录运行一次 `pnpm install --frozen-lockfile`。已经安装项目依赖的主机可直接进入下一步。
2. 在桌面程序中保存业务，确认数据位置，退出所有使用该账套的桌面窗口。默认目录为 `D:\送货单发票识别助手\数据`，即项目目录的 `..\数据`。已有清单会直接打开。如果桌面程序尚未完成旧数据迁移，先用桌面程序打开一次并确认账目。
3. 在资源管理器中右键 `scripts\start-sync-server.ps1`，选择“使用 PowerShell 运行”。也可在项目目录执行下面的命令。首次构建可能需要几分钟。脚本会检查网页中的同步构建标记，缺少标记时自动构建。

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-sync-server.ps1
```

4. 在主机打开 `http://127.0.0.1:18765/`。控制台还会列出检测到的 Tailscale 地址、局域网地址和口令配置文件位置。访问 `/api/v1/health` 可查看服务版本和当前连接的鉴权状态。

更换数据目录或端口时使用 `-DataDir 'E:\票据\数据' -Port 18766`。更新前端后，在项目目录运行 `pnpm build:web`，刷新浏览器。手动启动可依次运行 `pnpm build:web` 和 `pnpm serve:sync`。后者读取 `SYNC_DATA_DIR` 和 `SYNC_PORT`，默认值与启动脚本相同。

**首次打开空目录时，请使用持有旧浏览器账套的浏览器和原有站点地址。** 浏览器存储按站点地址隔离。服务会接收该浏览器迁移的清单和附件，验证后在 `自动备份\首次迁移-*.sdbak` 创建完整备份，再发布清单。其他电脑随后打开同一份清单。迁移中断可以重试，闲置一小时的暂存资料会被回收。

## 通过 Tailscale 在外使用

1. 在家用电脑和远端电脑安装 Tailscale，登录同一个 tailnet，并确认访问规则允许连接家用电脑。可以先从远端打开控制台显示的 `http://100.x.y.z:18765/` 查看登录页。家庭宽带或光猫切换后，继续使用同一台 Tailscale 设备的地址。没有路由器端口映射步骤，切换网络期间的请求可能需要重试。
2. 在家用电脑运行以下命令，将本机服务发布到 tailnet 的 HTTPS 地址。按 Tailscale 提示启用 HTTPS，再复制其输出的完整 `https://…ts.net/` 地址。在远端使用这个地址，浏览器即可使用首次迁移、文件操作及安装桌面应用所需的安全上下文。[Tailscale Serve 使用说明](https://tailscale.com/docs/reference/tailscale-cli/serve)

```powershell
tailscale serve --bg http://127.0.0.1:18765
```

3. 在远端打开 HTTPS 地址，输入主机配置文件中的访问口令。保留登录的有效期为 30 天。可用 `tailscale serve status` 查看转发状态。直接使用局域网 HTTP 时，链路上会传输登录口令和账套数据，宜使用上述 Tailscale HTTPS 地址。

## 安装为桌面网页应用

家用电脑在 Edge 或 Chrome 打开 `http://127.0.0.1:18765/`，远端电脑打开上一步的 HTTPS 地址并登录。选择地址栏的“安装”图标，确认应用名“送货单发票识别助手”。Edge 也可以从“更多工具 → 应用 → 将此站点安装为应用”进入。分别在每台电脑安装后，即可从开始菜单启动；读写业务仍需连接主机。[Microsoft Edge 应用安装说明](https://support.microsoft.com/en-us/edge/install-manage-or-uninstall-apps-in-microsoft-edge)

## 口令和 API 访问

- 首次启动会在数据目录生成 `同步服务配置.json`。`password` 是可供远端输入的随机口令，`sessionSecret` 用于签名。请保管这份文件。停服后可以编辑 `password` 并重启，也可在启动前设置环境变量 `SYNC_PASSWORD` 覆盖文件中的口令。更换生效口令或 `sessionSecret` 后，所有设备需要重新登录。
- 默认仅允许通过本机地址直接访问时免密。Tailscale、局域网和带转发标记的请求均需登录。设置 `$env:ALLOW_LOCAL_NO_AUTH = 'false'` 后启动，可让本机也要求口令。自建反向代理如果会重写 Host 并移除来源头，请启用这一设置。
- API 客户端向 `POST /api/v1/auth/login` 提交 JSON `{"password":"你的口令"}`，用响应的 `token` 发送 `Authorization: Bearer <token>`。浏览器自动使用 `HttpOnly; SameSite=Lax` 会话 Cookie。`POST /api/v1/auth/logout` 清除当前浏览器 Cookie，单独保存的令牌在到期或口令轮换后失效。
- 网页的云识别设置使用 PaddleOCR 平台令牌。服务通过 `/vl-api/` 转发 OCR 请求和响应。同步会话和 OCR 令牌各有用途，平台收到的凭据仅为 OCR 令牌。

## 登录 Windows 时自动启动

在项目目录运行第一条命令，将当前目录和端口写入当前用户的“启动”文件夹快捷方式。下次登录 Windows 后服务窗口会以最小化方式启动。可在安装时追加 `-DataDir` 和 `-Port`。第二条命令移除该快捷方式，立即停服仍需在服务窗口按 Ctrl+C。

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-sync-server.ps1 -InstallStartup
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-sync-server.ps1 -UninstallStartup
```

## 切回桌面 .exe

让各电脑完成保存并关闭账套页面，在主机服务窗口按 Ctrl+C，等待服务退出，再启动原桌面程序。桌面程序会从同一目录读取最新清单和附件。以后长期使用桌面版时，移除同步服务的启动快捷方式。

两者共用 `使用锁`。如果提示目录被占用，请关闭占用它的程序后重试。锁由操作系统随进程退出释放，磁盘上的同名文件可以保留。如果提示清单损坏，先保留数据目录副本，再使用桌面程序的完整备份恢复功能。首次迁移生成的 `.sdbak` 含清单和附件，可用于该恢复流程。

Windows 使用系统独占文件句柄。若在 Linux 上运行定向测试或使用该服务，系统需要提供 util-linux 的 `flock` 命令，供 Node 在同一文件描述符上取得与 Rust 兼容的锁。
