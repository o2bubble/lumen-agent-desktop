// ── 图标说明符：内置键 / 插件自带 svg / 非法兜底 ────────────────────
//
// 为什么单独测：manifest.icon 是**插件提供的自由字符串**，它直接进 DOM。
// 两个方向都要钉住：
//   ① 合法的 svg 说明符能解析（插件自带图标，不必等宿主发版加新键）
//   ② 非法内容一律拒绝（`<`、引号、分号……不能借图标字段注入标记）

import { describe, it, expect } from "vitest";
import { parseSvgIcon, resolveManifestIcon, isIconKey, iconFor } from "./icons";

const VALID = "svg:0 0 24 24|M3 5v14a9 3 0 0 0 18 0V5M3 12a9 3 0 0 0 18 0";

describe("parseSvgIcon", () => {
  it("解析 viewBox 与 path", () => {
    expect(parseSvgIcon(VALID)).toEqual({
      viewBox: "0 0 24 24",
      path: "M3 5v14a9 3 0 0 0 18 0V5M3 12a9 3 0 0 0 18 0",
    });
  });

  it("允许 path 里的逗号、正负号、小数与指数", () => {
    expect(parseSvgIcon("svg:0 0 12 12|M1.5,-2.5e1L3,4")).not.toBeNull();
  });

  it("拒绝 HTML / 脚本 / 引号 / 分号", () => {
    for (const bad of [
      "svg:0 0 24 24|<script>alert(1)</script>",
      'svg:0 0 24 24|M0 0"onload="x',
      "svg:0 0 24 24|M0 0;DROP",
      "svg:0 0 24 24|M0 0/>",
    ]) {
      expect(parseSvgIcon(bad), bad).toBeNull();
    }
  });

  it("拒绝空 path、超长 path、非法 viewBox", () => {
    expect(parseSvgIcon("svg:0 0 24 24|")).toBeNull();
    expect(parseSvgIcon(`svg:0 0 24 24|${"M0 0".repeat(600)}`)).toBeNull();
    expect(parseSvgIcon("svg:abc|M0 0")).toBeNull();
  });

  it("非 svg: 前缀不解析（内置键不该被当成路径）", () => {
    expect(parseSvgIcon("gitBranch")).toBeNull();
    expect(parseSvgIcon("")).toBeNull();
  });
});

describe("resolveManifestIcon", () => {
  it("内置键原样通过", () => {
    expect(resolveManifestIcon("gitBranch")).toBe("gitBranch");
    expect(resolveManifestIcon("database")).toBe("database");
  });

  it("合法 svg 说明符原样通过", () => {
    expect(resolveManifestIcon(VALID)).toBe(VALID);
  });

  it("未知键 / 非法 svg / 缺失 → grid3x3（与改造前的兜底一致）", () => {
    for (const bad of ["fileText", "svg:0 0 24 24|<script>", "", undefined]) {
      expect(resolveManifestIcon(bad), String(bad)).toBe("grid3x3");
    }
  });
});

describe("isIconKey / iconFor", () => {
  it("白名单与 IconKey 联合类型同步：抽查新增键", () => {
    for (const k of ["database", "broom", "announcement", "gitBranch"]) {
      expect(isIconKey(k), k).toBe(true);
    }
    expect(isIconKey("fileText")).toBe(false);
  });

  it("合法 svg 渲染出 svg 节点；非法回退默认图标", () => {
    const ok = iconFor(VALID) as any;
    expect(ok.type).toBe("svg");
    expect(ok.props.viewBox).toBe("0 0 24 24");

    const fallback = iconFor("svg:bad|<script>" as any);
    expect(fallback).toBeTruthy();
    expect((fallback as any).type).not.toBe("svg");
  });
});
