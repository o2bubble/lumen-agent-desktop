const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "cfg-cust-"));
process.env.HOME = HOME;
process.env.USERPROFILE = HOME;
delete process.env.APPDATA;
process.env.CLAUDE_PLUGIN_WORKSPACE = "";

const m = require("./export-server.cjs");
const CLAUDE = path.join(HOME, ".claude");
const CUSTOM = path.join(HOME, "my-backup-scheme");

function w(p, c) { fs.mkdirSync(path.dirname(p), {recursive:true}); fs.writeFileSync(p,c,"utf8"); }

test.before(() => {
  w(path.join(CLAUDE, "CLAUDE.md"), "# 指令\n");
  w(path.join(CLAUDE, "skills/s1/SKILL.md"), "s1\n");
  // 自定义目录：自己的方案，其中 copies 了一份 CLAUDE.md（模拟重叠）
  w(path.join(CUSTOM, "00_迁移总览.md"), "# 我的方案\n步骤 1 2 3\n");
  w(path.join(CUSTOM, "run.bat"), "@echo off\n");
  w(path.join(CUSTOM, "copied/CLAUDE.md"), "# 指令\n"); // 内容同内置，但路径不同 → 不算重叠
});
test.after(() => fs.rmSync(HOME, {recursive:true, force:true}));

test("导出带自定义项：目录原样打包 + manifest 记录 + GUIDE 生成", async () => {
  const out = path.join(HOME, "o.tar.gz");
  const r = await m.doExport({
    categories: ["claude-md", "claude-skills"],
    outputPath: out,
    customItems: [{
      path: CUSTOM,
      includeData: true,
      label: "我的迁移方案",
      entryDoc: "00_迁移总览.md",
      notes: "自建",
      importPrompt: "按文档执行",
      verifyPrompt: "检查结果",
    }],
  });
  assert.strictEqual(r.ok, true);

  // ⚠️ 断言必须"解压后看真实文件名"，不能拿 `tar -tzf` 的输出 include 中文：
  // GNU tar 的**列表输出**会把非 ASCII 转义成八进制（`\350\277\201...`），
  // 但**解压出来是对的**。拿列表断言会得到假阴性 —— 我第一次就这么写错了。
  const EX = path.join(HOME, "ex1");
  fs.mkdirSync(EX, { recursive: true });
  execFileSync("tar", ["--force-local", "-xzf", out, "-C", EX]);
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true })
    .flatMap((e) => e.isDirectory() ? walk(path.join(d, e.name)) : [path.relative(EX, path.join(d, e.name))]);
  const files = walk(EX).map((p) => p.replace(/\\/g, "/"));

  assert.ok(files.some((f) => f.includes("custom/")), "应打包自定义目录");
  assert.ok(files.some((f) => f.endsWith("00_迁移总览.md")), "入口文档在包内（中文名解压后正确）");
  assert.ok(files.some((f) => f.endsWith("run.bat")), "脚本在包内");
  assert.ok(files.some((f) => f.endsWith("IMPORT_GUIDE.md")), "应生成恢复指南");

  const mf = JSON.parse(execFileSync("tar",["--force-local","-xzf",out,"-O","./manifest.json"],{encoding:"utf8"}));
  assert.strictEqual(mf.formatVersion, 2);
  assert.strictEqual(mf.customItems.length, 1);
  const c = mf.customItems[0];
  assert.strictEqual(c.label, "我的迁移方案");
  assert.strictEqual(c.entryDoc, "00_迁移总览.md");
  assert.ok(c.fileCount >= 3);
  assert.strictEqual(c.kind, "custom");
});

test("IMPORT_GUIDE 含自定义项说明与决策框架", async () => {
  const out = path.join(HOME, "g.tar.gz");
  await m.doExport({
    categories: ["claude-md"], outputPath: out,
    customItems: [{ path: CUSTOM, includeData: true, label: "我的迁移方案", entryDoc: "00_迁移总览.md" }],
  });
  const g = execFileSync("tar",["--force-local","-xzf",out,"-O","./IMPORT_GUIDE.md"],{encoding:"utf8"});

  assert.ok(g.includes("自定义项"), "应提到自定义项");
  assert.ok(g.includes("我的迁移方案"), "应列出该项");
  assert.ok(g.includes("00_迁移总览.md"), "应指出入口文档");
  assert.ok(g.includes("先问用户"), "应有『先问用户』的决策框架");
  assert.ok(g.includes("绝不静默覆盖"), "应禁止静默覆盖");
});

test("重叠检测：自定义项包含内置分类的文件时能被识别", async () => {
  // 造一个自定义目录，里面直接是 ~/.claude 的一部分（模拟用户备份整个 .claude）
  const out = path.join(HOME, "ov.tar.gz");
  const r = await m.doExport({
    categories: ["claude-md"],
    outputPath: out,
    customItems: [{ path: CLAUDE, includeData: true, label: "整个 .claude" }], // 同一批文件
  });
  assert.strictEqual(r.ok, true);

  const mf = JSON.parse(execFileSync("tar",["--force-local","-xzf",out,"-O","./manifest.json"],{encoding:"utf8"}));
  const c = mf.customItems[0];
  assert.ok(c.overlaps.length > 0, "应检测到与 claude-md 的重叠");
  const hit = c.overlaps.find(o => o.category === "claude-md");
  assert.ok(hit, "应指出重叠的是 claude-md");
  assert.ok(hit.shared >= 1);

  const g = execFileSync("tar",["--force-local","-xzf",out,"-O","./IMPORT_GUIDE.md"],{encoding:"utf8"});
  assert.ok(g.includes("重叠"), "GUIDE 应提示重叠");
  assert.ok(g.includes("之前那套方案"), "GUIDE 应建议问用户之前做过没有");
});

test("自定义项不走黑名单（用户目录里的 profile.env 照样带走）", async () => {
  const custom2 = path.join(HOME, "scheme2");
  w(path.join(custom2, "README.md"), "my scheme\n");
  w(path.join(custom2, "profile.env"), "ANTHROPIC_AUTH_TOKEN=sk-user-own\n");
  const out = path.join(HOME, "bl.tar.gz");
  await m.doExport({ categories: [], outputPath: out, customItems: [{ path: custom2, includeData: true, label: "S2" }] });
  const list = execFileSync("tar",["--force-local","-tzf",out],{encoding:"utf8"});
  assert.ok(list.includes("profile.env"), "用户目录里的 profile.env 应原样带走（用户知情）");
});

test("只导自定义项、不选任何内置分类也能成功", async () => {
  const out = path.join(HOME, "only.tar.gz");
  const r = await m.doExport({ categories: [], outputPath: out, customItems: [{ path: CUSTOM, label: "Only" }] });
  assert.strictEqual(r.ok, true);
  assert.ok(r.size > 0);
});

test("默认不带数据：包里只有说明，没有自定义项的文件", async () => {
  const out = path.join(HOME, "nodata.tar.gz");
  const r = await m.doExport({
    categories: ["claude-md"],
    outputPath: out,
    customItems: [{ path: CUSTOM, label: "我的迁移方案", entryDoc: "00_迁移总览.md" }],
    // 不传 includeData → 默认 false
  });
  assert.strictEqual(r.ok, true);

  const EX = path.join(HOME, "ex-nodata");
  fs.mkdirSync(EX, { recursive: true });
  execFileSync("tar", ["--force-local", "-xzf", out, "-C", EX]);
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true })
    .flatMap((e) => e.isDirectory() ? walk(path.join(d, e.name)) : [path.relative(EX, path.join(d, e.name))]);
  const files = walk(EX).map((p) => p.split(path.sep).join("/"));

  // 自定义项的**数据**不该在包里
  assert.ok(!files.some((f) => f.includes("run.bat")), "未要求带数据时，方案的数据文件不该进包");

  // 🔴 但**入口文档必须进包**（2026-11-17 修的）：
  // 旧实现是 `includeData ? 拷全部 : 拷 0 个`，于是包里 `custom/<id>/` 是空目录，
  // 而指南又让 AI 去读旧机器的绝对路径 —— 到新机器上等于什么都没带。
  // 「只记说明」就该真的带上那份说明。
  assert.ok(
    files.some((f) => f.includes("custom/") && f.endsWith("00_迁移总览.md")),
    "入口文档应进包，实际：" + files.filter((f) => f.includes("custom/")).join(", "),
  );

  const mf = JSON.parse(execFileSync("tar", ["--force-local", "-xzf", out, "-O", "./manifest.json"], { encoding: "utf8" }));
  const c = mf.customItems[0];
  assert.strictEqual(c.dataIncluded, false);
  assert.ok(c.bundledPath && c.bundledPath.endsWith("00_迁移总览.md"),
    "bundledPath 应指向包内那份说明，实际：" + c.bundledPath);
  assert.strictEqual(c.entryDocInPackage, true);
  assert.ok(c.sourceAbsPath, "必须留下原路径作为唯一线索");
  assert.ok(c.fileCount > 0, "仍应统计规模（告诉用户多大）");
});

test("数据不在包里时，GUIDE 让 AI 读文档判断，而不是套固定结论", async () => {
  const out = path.join(HOME, "nodata2.tar.gz");
  await m.doExport({
    categories: ["claude-md"], outputPath: out,
    customItems: [{ path: CUSTOM, label: "我的迁移方案", entryDoc: "00_迁移总览.md" }],
  });
  const g = execFileSync("tar", ["--force-local", "-xzf", out, "-O", "./IMPORT_GUIDE.md"], { encoding: "utf8" });

  assert.ok(g.includes("数据不在本包内"), "应明确告知数据不在包里");
  assert.ok(g.includes("读它，别猜"), "应要求 AI 去读文档判断，而不是套模板");
});

// ── 三态 + 入口文档进包（2026-11-17）──
//
// 🔴 修的是两个真问题：
//   ① 用户选「不带数据」时，包里 `custom/<id>/` 是**空目录** ——
//      连入口文档都没打进去，指南却让他去旧机器的绝对路径读。
//   ② 「已备份在别处」和「还没备份」在包里长得一样，恢复端分不出来。
const tw = require("./tar-writer.cjs");
const W = String.raw; // 模板标签：反斜杠按字面保留，写 Windows 路径用

async function entriesOf(out) {
  return (await tw.listArchive(out));
}

test("不带数据时，入口文档仍然打进包", async () => {
  const out = path.join(HOME, "doc-only.tar.gz");
  await m.doExport({
    categories: ["__none__"],   // 只测自定义项
    outputPath: out,
    customItems: [{
      path: CUSTOM,
      label: "只有说明",
      entryDoc: "00_迁移总览.md",
    }],
  });

  const names = await entriesOf(out);
  assert.ok(
    names.some((n) => n.endsWith("00_迁移总览.md")),
    "入口文档必须进包，实际条目：" + names.join(", "),
  );
  // 数据本身不该进去
  assert.ok(
    !names.some((n) => n.endsWith("run.bat")),
    "不带数据时 run.bat 不该进包",
  );

  const mf = JSON.parse(await tw.readEntry(out, "manifest.json"));
  const c = mf.customItems[0];
  assert.strictEqual(c.dataIncluded, false);
  assert.strictEqual(c.entryDocInPackage, true);
  assert.ok(c.bundledPath && c.bundledPath.endsWith("00_迁移总览.md"),
    "bundledPath 要指向包内那份说明，实际：" + c.bundledPath);
});

test("GUIDE 禁止在**新机器**上重跑备份步骤（防误覆盖）", async () => {
  // 🔴 这条防的是：用户只写了「怎么备份」，恢复端 AI 若照着做一遍，
  // 会把新机器的空目录覆盖掉真正的备份 —— 亲手毁掉退路。
  //
  // 注意：备份步骤**应该在导出时（旧机器）执行**，那部分由面板交给 AI 做，
  // 见 panel.html 的 handOffToAi()。这里锁的是恢复侧别搞反。
  const out = path.join(HOME, "kind.tar.gz");
  await m.doExport({
    categories: ["__none__"],
    outputPath: out,
    customItems: [{
      path: CUSTOM,
      label: "只有备份步骤的文档",
      entryDoc: "00_迁移总览.md",
    }],
  });
  const g = await tw.readEntry(out, "IMPORT_GUIDE.md");

  assert.ok(g.includes("备份步骤"), "必须点出这类文档存在");
  assert.ok(g.includes("绝对不要在新机器上"), "必须明确禁止在新机器重跑");
  assert.ok(g.includes("覆盖掉真正的备份"), "要说明误执行的后果");
  assert.ok(g.includes("从来没备份过"), "要考虑根本没备份的情况");
});

test("GUIDE 优先读 backupResult，没有才去读用户文档", async () => {
  const withResult = path.join(HOME, "withresult.tar.gz");
  await m.doExport({
    categories: ["__none__"],
    outputPath: withResult,
    customItems: [{
      path: CUSTOM,
      label: "AI 执行过备份的",
      entryDoc: "00_迁移总览.md",
      backupResult: "数据已备份到 X:\\backup\\claude（2.1 GB，2026-11-17）",
    }],
  });
  const g1 = await tw.readEntry(withResult, "IMPORT_GUIDE.md");
  assert.ok(g1.includes("备份结果说明"), "要标出这是结果说明");
  assert.ok(g1.includes("以这段为准"), "要明确告诉 AI 以此为准");
  assert.ok(g1.includes("不要去重跑备份步骤"), "禁止重跑");

  // 没有结果说明的老包 → 走"数据在哪未知"的判断路径
  const noResult = path.join(HOME, "noresult.tar.gz");
  await m.doExport({
    categories: ["__none__"],
    outputPath: noResult,
    customItems: [{ path: CUSTOM, label: "老包", entryDoc: "00_迁移总览.md" }],
  });
  const g2 = await tw.readEntry(noResult, "IMPORT_GUIDE.md");
  assert.ok(g2.includes("从来没备份过"), "要考虑根本没备份");
  assert.ok(g2.includes("第一件事就告诉用户"), "这种情况必须优先告知");
});

// ── 纯说明项端到端（2026-11-17）──
test("只给一句话的项：导出成功、manifest 记录、指南里能看到原话", async () => {
  const out = path.join(HOME, "prompt-only.tar.gz");
  const r = await m.doExport({
    categories: ["claude-md"],   // 其它内容照常
    outputPath: out,
    customItems: [{
      label: "桌面报销单",
      prompt: "把桌面上的 .xlsx 报销表都放进包里",
      backupResult: "已打包：桌面 3 个 .xlsx（共 42 KB）",
    }],
  });
  assert.strictEqual(r.ok, true, "不能因为没 path 就失败");

  const mf = JSON.parse(await tw.readEntry(out, "manifest.json"));
  const c = mf.customItems[0];
  assert.strictEqual(c.kind, "prompt");
  assert.strictEqual(c.prompt, "把桌面上的 .xlsx 报销表都放进包里");
  assert.strictEqual(c.sourceAbsPath, null, "纯说明项没有源路径");
  assert.strictEqual(c.fileCount, 0);
  assert.strictEqual(c.backupResult, "已打包：桌面 3 个 .xlsx（共 42 KB）");

  const g = await tw.readEntry(out, "IMPORT_GUIDE.md");
  assert.ok(g.includes("桌面报销单"), "指南要列出该项");
  assert.ok(g.includes("用户直接写的说明"), "要标明这是用户口头说明");
  assert.ok(g.includes("把桌面上的 .xlsx 报销表都放进包里"), "原话要保留");
  assert.ok(g.includes("已打包：桌面 3 个 .xlsx"), "backupResult 也要出现");
});

test("纯说明项不会在包里创建空目录", async () => {
  const out = path.join(HOME, "prompt-no-dir.tar.gz");
  await m.doExport({
    categories: ["__none__"],
    outputPath: out,
    customItems: [{ label: "一句话", prompt: "备份 D:\old 目录" }],
  });
  const names = await entriesOf(out);
  // 没有路径 → 不该有 custom/<id>/ 这种目录
  assert.ok(
    !names.some((n) => n.startsWith("./custom/")),
    "纯说明项不该产生 custom/ 目录，实际：" + names.join(", "),
  );
});
