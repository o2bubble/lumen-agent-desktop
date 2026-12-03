# Tickets: GUI server 陈旧进程对账（spec: .scratch/server-stale-after-upgrade/PRD.md）

升级只换磁盘文件、不换内存进程 → 托盘/GUI 跑旧代码。让 GUI 在连接 server 时
对账「磁盘 exe 的 sha」与「server 自报的 exe sha」，不一致就优雅重启 daemon。

Work the **frontier**: any ticket whose blockers are all done. 本组近似线性，Ticket 3 可并行。

## 1. server 报告自身身份 + 可被要求优雅退出

**Status:** done

**What to build:** server 进程新增两个 WS RPC，让 GUI 能判断「对面是不是磁盘上那个 exe」并请它退出。

**Blocked by:** None — can start immediately

- [x] `server_identity` → `{ exeSha256: string, startedAt: string, pid: number }`；
      `exeSha256` 是**启动时**对 `std::env::current_exe()` 内容算一次的 sha256（十六进制小写），
      缓存在 `ServerCtx`（新增字段），每请求不重算
- [x] `server_shutdown` → 先回成功，再通过现有的 `ctx.shutdown_tx.send_replace(true)`
      触发既有的 lifecycle watcher 退出（**复用现有机制**，不要新写退出路径）；
      退出前给 100–200ms 让回复写回客户端
- [x] server crate 新增 `sha2 = "0.10"` 依赖（GUI crate 已有同版本，保持一致）
- [x] 测试（沿用 `ping_roundtrips_over_ws` 的先例，起真实 RPC server）：
      · `server_identity` 返回 64 位 hex，且等于测试进程 `current_exe()` 内容的 sha256
      · 连续两次调用结果相同（缓存语义）
      · `server_shutdown` 调用方收到成功回复，且该 server 实例随后 `stopped()`

## 2. GUI 连接时对账（纯函数 + 接线）

**Status:** done

**What to build:** GUI 每次（重新）连上 server 时，比对磁盘 exe 与 server 自报的 sha；
不一致（或对面不认识身份 RPC = 老版本）就让它退出、拉新的、再连上。

**Blocked by:** 1

- [x] 纯函数 `identity_verdict(local, remote)`（无 IO）返回三值：
      · 本地 sha 读取失败（exe 不存在/读不了）→ `SkipCheck`
      · 远端 sha == 本地 → `Attach`
      · 远端 sha != 本地 → `Replace`
      · 远端 RPC「方法不存在」→ `Replace`（老版本迁移路径）
      · 其他 RPC 错误 → `Replace`（保守）
- [x] `ensure_server` 接线：连接成功后取本地 `find_server_exe()` 的 sha256（`sha2`，GUI crate 已有），
      调 `server_identity` 拿远端值，按 verdict 分派；`Attach`/`SkipCheck` 走现状
- [x] `Replace` 路径：`server_shutdown` → 有界等待端口释放 → `spawn_daemon()` →
      复用现有 re-attach 轮询；shutdown 失败/超时 → **优先按 pid 强杀**
      （`server_identity` 自报的 pid）；拿不到 pid（老版本）才按镜像名 →
      再 spawn。**绝不按端口杀**（端口可能被第三方占用）
      〔2026-12-03 偏离：原写按镜像名，多环境会误伤，改为 pid 优先；详见文末记录〕
- [x] `server_state` 已有缓存 client 时直接返回，不做检查（对账只在（重新）连接时发生）
- [x] 日志各一条 info：`server identity: local=… remote=… → verdict` 与替换动作
- [x] 单测覆盖 verdict 五个分支（`#[cfg(test)]` 于 `server_client.rs`）
- [x] 既有降级阶梯（attach → spawn → re-attach → 本地 SQLite）语义不变；
      server 不存在时行为与今天一致

## 3. 安装器覆盖安装前结束 server

**Status:** done

**What to build:** `setup.exe` 覆盖安装时不再被 server 文件锁挡住（陈旧进程本身由 Ticket 2 兜底）。

**Blocked by:** None — can start immediately

- [x] `setup.iss` 的 `KillLockingProcesses` 增加 `taskkill /F /IM claude-gui-server.exe /T`，
      与现有两条并列，并写一句注释说明「只为文件锁；陈旧进程由运行时对账处理」
- [x] 用 ISCC 编译一次安装器（或 `build/installer/build.ps1 -Quick` 的前置步骤）确认语法通过；
      若本机无 ISCC，至少跑一次 Inno 语法层面的检查或说明未验证

## 4. 验证与收尾

**Status:** done

**What to build:** 两个 crate 的测试全绿、文档与人工验证清单就位、ticket 勾选。

**Blocked by:** 1, 2, 3

- [x] `cargo test`（GUI crate 与 server crate 各自）全绿；记录命令与结果
- [x] 前端不受影响，不跑 vitest 全量（无前端改动）；`tsc` 不需要
- [x] 人工验证清单写进交付说明：
      · 升级场景：手动替换 dist 下的 `claude-gui-server.exe` → 启动 GUI →
        日志出现 `→ replace` → 托盘为新版
      · 稳态场景：重启 GUI → 日志 `→ attach`，server pid 不变
      · 无 server 场景：临时改名 server exe → GUI 落本地 SQLite，不报错
- [x] 勾选 Ticket 1–3 的验收项，在文末追加 `## Comments` 记录实测结果

## Comments

### 2026-12-03 验证记录（Ticket 4）

**自动化**：
- `cargo test --manifest-path apps/gui/src-tauri/server/Cargo.toml` → **52 passed / 0 failed**
- `cargo test --manifest-path apps/gui/src-tauri/Cargo.toml --lib` → **398 passed / 0 failed / 5 ignored**
- 变异验证（两次）：① 把 `sha == local` 改成 `!=` → 3 条测试变红；
  ② 本工单新增的 addr_override 测试覆盖默认/合法/非法/0 五种输入

**人工三场景（隔离端口 8799，全程未触碰用户的 8766）**：
1. 稳态：启动 GUI → `server identity: local=f39d4ec6 remote=f39d4ec6 → attach`，server 复用
2. 升级：把运行中的 server.exe 改名、放入尾部追加 1 字节的新 exe（sha f39d4ec6 → add41407）
   → 启动第二个 GUI → `→ replace` → `server exited gracefully after server_shutdown`
   → `local=add41407 remote=add41407 → attach`，端口 pid 408 → 2568
3. 无 server：移走 server.exe 启动 → 无监听、无报错、落本地 SQLite，GUI 正常存活

**执行中批准的偏离（写入 spec 的「实现决策」）**：
- 新增 `CLAUDE_GUI_SERVER_PORT` 覆盖（缺省 8766）—— 用于隔离测试与多环境并存
- 强杀改为「有 pid 杀 pid（`server_identity` 自报），无 pid 才按镜像名」——
  镜像名会杀掉机器上所有同名 server，多环境时会误伤

**已知（非本工单引入）**：启动时 ensure_server 可能被并发调用两次，
两个 server 同时 spawn，先绑上端口的赢、另一个退码 2 —— 既有行为，本次未改。
