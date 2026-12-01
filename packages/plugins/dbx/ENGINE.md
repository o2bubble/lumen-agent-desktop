# 内嵌引擎：怎么来的、怎么重编

`vendor/win32-x64/dbx-mcp.exe` 不是上游发布的二进制，是从
[DBX](https://github.com/t8y2/dbx)（Apache-2.0）源码本地编译的，
**只改了一个常量**。

上游升级时照下面重编一遍即可。步骤都是踩过坑才定下来的，别跳。

## 唯一的源码改动

`crates/dbx-core/src/ai/agent_tools.rs`：

```rust
pub const MAX_EXECUTE_QUERY_ROWS: usize = 1_000;   // 上游
pub const MAX_EXECUTE_QUERY_ROWS: usize = 9_000;   // 本地
```

**为什么是 9000 而不是 10000**：同一文件里有一条编译期断言

```rust
const _: () = assert!(MAX_EXECUTE_QUERY_ROWS < dbx_drivers::execution::MAX_ROWS);
```

驱动层 `MAX_ROWS = 10000`。若取等号，大请求会被驱动静默截断，
工具描述就成了谎话。所以必须严格小于。

**AI 的预算不靠这个常量守**：插件的 `server.cjs` 把面向 AI 的 `dbx_query`
钉死在 1000 行（`clampAiRows`）。AI 看不到引擎的原始工具列表，只看到插件
声明的 9 个工具，所以预算是插件这层的事。

## 编译步骤

### 1. 取源码（sparse，只需要这些目录）

```bash
git clone --depth 1 --filter=blob:none --sparse https://github.com/t8y2/dbx.git
cd dbx
git sparse-checkout set crates plugins \
  vendor/ctor vendor/dirs-sys vendor/pageant vendor/rumqttc
```

`plugins/` 是 `dbx-types` 的 build script 要读的 `connection-types` 目录。
四个 vendor 目录是后面 patch 要用的。

### 2. 裁剪 workspace

仓库根的 `Cargo.toml`：

- `members` 只保留 `crates/*`（**删掉 `src-tauri`** —— 它依赖 Tauri 全家桶，
  而我们不需要 GUI）。保留的成员见下。
- `[patch.crates-io]` **整段替换**成下面 8 条。原文件里的 tauri 相关 patch
  全部丢弃，但**这几条不能丢**，否则编译必挂：

```toml
[patch.crates-io]
tokio-postgres   = { git = "https://github.com/t8y2/tokio-postgres-gaussdb.git", rev = "5f37ebd1ae8e2c81ac07b89a046c9319f7a1bc89" }
postgres-types   = { git = "https://github.com/t8y2/tokio-postgres-gaussdb.git", rev = "5f37ebd1ae8e2c81ac07b89a046c9319f7a1bc89" }
postgres-protocol = { git = "https://github.com/t8y2/tokio-postgres-gaussdb.git", rev = "5f37ebd1ae8e2c81ac07b89a046c9319f7a1bc89" }
mysql_async      = { git = "https://github.com/t8y2/mysql_async.git", rev = "4cd84d86bb86b060320ce3459561e8093e4422fa" }
rumqttc   = { path = "vendor/rumqttc" }
dirs-sys  = { path = "vendor/dirs-sys" }
pageant   = { path = "vendor/pageant" }
ctor      = { path = "vendor/ctor" }
```

保留的 crates 成员：

```
dbx-core dbx-driver-agent dbx-driver-support dbx-driver-elasticsearch
dbx-driver-mongodb dbx-driver-mysql dbx-driver-postgres dbx-driver-redis
dbx-driver-sqlserver dbx-drivers dbx-sql dbx-sql-core dbx-sql-data
dbx-sql-dialect dbx-sql-schema dbx-plugin-runtime dbx-formats dbx-types
dbx-platform dbx-ai-provider dbx-web dbx-mcp dbx-sqlite-worker
```

### 3. 依赖与工具链

- **Windows 原生 Perl**（Strawberry）必须在 PATH 上。
  vendored OpenSSL 的构建脚本要它；Git Bash 自带的 cygwin perl **不行**。
- **静态 CRT**：`RUSTFLAGS="-C target-feature=+crt-static"`。
  否则产物依赖 `VCRUNTIME140.dll`，用户机器没装 VC++ 运行库就跑不起来 ——
  而插件里的原生模块（koffi 等）全是静态的，标准要一致。

```bash
export PATH="/c/Strawberry/perl/bin:/c/Strawberry/c/bin:$PATH"
export RUSTFLAGS="-C target-feature=+crt-static"
cargo build -p dbx-mcp --release
```

约 20~40 分钟（首次要编 OpenSSL 与几百个 crate）。

### 4. 验收

```bash
target/release/dbx-mcp.exe --version        # → dbx-mcp 0.4.xxx
ls -lh target/release/dbx-mcp.exe           # → 约 35 MB
```

静态链接自检（应为"不需要"）：

```python
data = open("dbx-mcp.exe", "rb").read()
print("VCRUNTIME:", "需要" if b"VCRUNTIME140.dll" in data else "不需要")
```

### 5. 换进插件

```bash
cp target/release/dbx-mcp.exe \
   packages/plugins/dbx/vendor/win32-x64/dbx-mcp.exe
```

然后跑一遍 `node --test`（见下）确认引擎仍工作。

## 运行期约定（server.cjs 依赖这些）

| 变量 | 作用 |
|---|---|
| `DBX_DATA_DIR` | 引擎自己的数据目录。插件传 `<插件>/.data`，**与用户装的 DBX 完全隔离** |
| `DBX_SECRET_KEY` | 64 位 hex。Windows 上引擎默认要读系统 keyring，而我们的构建没编那个 feature，必须用它绕过 |

首次启动时 `server.cjs` 会往 `<dataDir>/dbx.db` 的 `app_settings` 写一条
`mcp_access_policy`（默认 `read` 会把 `CREATE TABLE` 都拦掉），写完重启一次引擎
让它生效。

## 验证

```bash
cd packages/plugins/dbx
DBX_DATA_DIR=$(mktemp -d) node --test --test-concurrency=1 *.test.cjs *.test.mjs lib/*.test.cjs lib/*.test.mjs
cd ui && node --test src/lib/*.test.mjs            # UI 侧纯逻辑
```

⚠️ **必须带 `--test-concurrency=1`**：多个契约测试文件（`server.*.test.cjs`）
共用同一个 `DBX_DATA_DIR`，并发跑会互相污染、出现假红
（实测 `server.history.test.cjs` 假红）。

⚠️ **glob 必须同时覆盖 `.test.cjs` 与 `.test.mjs`**。纯逻辑测试是 `.mjs`（ESM），
老的命令只写了 `lib/*.test.cjs server*.test.cjs` —— 照着它跑会**一条 .mjs 都不执行**，
看起来全绿实际漏掉一大半。这是本仓最容易踩的「假绿」。

`DBX_DATA_DIR` 必须指向临时目录 —— 否则会把开发者的真实连接配置搅进测试。
