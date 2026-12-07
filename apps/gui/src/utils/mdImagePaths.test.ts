// ── Markdown 预览里的图片路径解析 ──
//
// 为什么单独测：编辑器预览里的 `<img src="a.png">` 是相对 WebView 的 URL 去请求
// 的（dev 是 http://localhost:1420/），相对路径必然 404、绝对路径 Tauri 也不放行。
// 唯一出路是读盘转 data URL，而**读哪张图、读哪个路径**完全由这几个函数决定。

import { describe, it, expect } from "vitest";
import {
  isRemoteOrDataUrl,
  resolveLocalPath,
  collectLocalImages,
  imageMimeOf,
  replaceImageSrc,
} from "./mdImagePaths";

describe("isRemoteOrDataUrl — 哪些不该读盘", () => {
  it("远程 / data / blob / tauri 协议 → 跳过", () => {
    for (const s of [
      "https://x.com/a.png",
      "http://x.com/a.png",
      "data:image/png;base64,AAA",
      "blob:xyz",
      "file:///C:/a.png",
      "tauri://localhost/a.png",
      "asset://localhost/a.png",
    ]) {
      expect(isRemoteOrDataUrl(s), s).toBe(true);
    }
  });

  it("空串 / 锚点 → 跳过", () => {
    expect(isRemoteOrDataUrl("")).toBe(true);
    expect(isRemoteOrDataUrl("   ")).toBe(true);
    expect(isRemoteOrDataUrl("#section")).toBe(true);
  });

  it("相对/绝对本地路径 → 需要读盘", () => {
    for (const s of ["a.png", "./a.png", "../img/a.png", "C:\\a.png", "/img/a.png"]) {
      expect(isRemoteOrDataUrl(s), s).toBe(false);
    }
  });
});

describe("resolveLocalPath — 相对 md 文件所在目录", () => {
  const WIN_MD = "C:\\proj\\docs\\README.md";
  const POSIX_MD = "/home/u/proj/docs/README.md";

  it("同级图片", () => {
    expect(resolveLocalPath("a.png", WIN_MD)).toBe("C:\\proj\\docs\\a.png");
    expect(resolveLocalPath("a.png", POSIX_MD)).toBe("/home/u/proj/docs/a.png");
  });

  it("./ 与子目录", () => {
    expect(resolveLocalPath("./img/a.png", WIN_MD)).toBe("C:\\proj\\docs\\img\\a.png");
    expect(resolveLocalPath("img/sub/a.png", POSIX_MD)).toBe("/home/u/proj/docs/img/sub/a.png");
  });

  it(".. 回到上级", () => {
    expect(resolveLocalPath("../img/a.png", WIN_MD)).toBe("C:\\proj\\img\\a.png");
    expect(resolveLocalPath("../../a.png", POSIX_MD)).toBe("/home/u/a.png");
  });

  it(".. 超出根不崩（交给后端报 File not found）", () => {
    expect(() => resolveLocalPath("../../../../../../a.png", POSIX_MD)).not.toThrow();
  });

  it("已编码的路径要还原（中文/空格）", () => {
    expect(resolveLocalPath("img/%E5%9B%BE.png", WIN_MD)).toBe("C:\\proj\\docs\\img\\图.png");
    expect(resolveLocalPath("my%20image.png", WIN_MD)).toBe("C:\\proj\\docs\\my image.png");
  });

  it("查询串 / 锚点要丢掉（只取文件部分）", () => {
    expect(resolveLocalPath("a.png?v=1", WIN_MD)).toBe("C:\\proj\\docs\\a.png");
    expect(resolveLocalPath("a.png#frag", WIN_MD)).toBe("C:\\proj\\docs\\a.png");
  });

  it("绝对路径原样保留（只统一分隔符）", () => {
    expect(resolveLocalPath("D:/pics/a.png", WIN_MD)).toBe("D:\\pics\\a.png");
    expect(resolveLocalPath("D:\\pics\\a.png", WIN_MD)).toBe("D:\\pics\\a.png");
  });

  it("md 自身是相对路径时，结果也保持相对（后端按 work_dir 解析）", () => {
    // @ref chip / 搜索结果传给编辑器的是相对工作区的路径
    expect(resolveLocalPath("img/a.png", "docs/README.md")).toBe("docs/img/a.png");
    expect(resolveLocalPath("img/a.png", "README.md")).toBe("img/a.png");
    expect(resolveLocalPath("../img/a.png", "docs/README.md")).toBe("img/a.png");
    expect(resolveLocalPath("img/a.png", "./docs/README.md")).toBe("docs/img/a.png");
    // 绝不能补前导 / —— 那会变成磁盘根，后端再也解析不到工作区文件
    expect(resolveLocalPath("img/a.png", "docs/README.md").startsWith("/")).toBe(false);
  });

  it("Windows 下以 / 开头视为相对 md 目录（Markdown 没有磁盘根的通用约定）", () => {
    expect(resolveLocalPath("/img/a.png", WIN_MD)).toBe("C:\\proj\\docs\\img\\a.png");
    // POSIX 下 /img/a.png 是真正的绝对路径
    expect(resolveLocalPath("/img/a.png", POSIX_MD)).toBe("/img/a.png");
  });
});

describe("collectLocalImages — 从渲染后的 HTML 里挑", () => {
  const MD = "C:\\proj\\docs\\README.md";

  it("抓相对路径，跳过远程与 data URL", () => {
    const html =
      '<p><img src="a.png"></p>' +
      '<p><img src="https://x.com/b.png"></p>' +
      '<p><img src="data:image/png;base64,AAA"></p>' +
      "<p><img src='img/c.png'></p>";
    const got = collectLocalImages(html, MD);
    expect(got.map((x) => x.absPath)).toEqual([
      "C:\\proj\\docs\\a.png",
      "C:\\proj\\docs\\img\\c.png",
    ]);
    // src 保留原值 —— 替换时要用它做锚点
    expect(got[0].src).toBe("a.png");
  });

  it("同一路径出现多次只读一次", () => {
    const html = '<img src="a.png"><img src="./a.png">';
    expect(collectLocalImages(html, MD)).toHaveLength(1);
  });

  it("带其它属性的 img 也能抓到", () => {
    const html = '<img alt="x" width="100" src="a.png" title="t">';
    expect(collectLocalImages(html, MD)[0]?.src).toBe("a.png");
  });

  it("不是 img 的 src（如 script/img 无关标签）不误抓", () => {
    const html = '<video src="v.mp4"></video><img src="a.png">';
    expect(collectLocalImages(html, MD)).toHaveLength(1);
  });
});

describe("imageMimeOf", () => {
  it("常见图片扩展名", () => {
    expect(imageMimeOf("a.png")).toBe("image/png");
    expect(imageMimeOf("a.JPG")).toBe("image/jpeg");
    expect(imageMimeOf("a.jpeg")).toBe("image/jpeg");
    expect(imageMimeOf("a.svg")).toBe("image/svg+xml");
    expect(imageMimeOf("a.webp")).toBe("image/webp");
  });

  it("未知扩展名回退 png（不抛错）", () => {
    expect(imageMimeOf("a.unknown")).toBe("image/png");
    expect(imageMimeOf("noext")).toBe("image/png");
  });
});

describe("replaceImageSrc — 只换 img 标签里的 src", () => {
  it("替换命中", () => {
    const html = '<img src="a.png">';
    expect(replaceImageSrc(html, "a.png", "data:image/png;base64,AAA"))
      .toBe('<img src="data:image/png;base64,AAA">');
  });

  it("单引号也认", () => {
    expect(replaceImageSrc("<img src='a.png'>", "a.png", "data:x"))
      .toBe('<img src="data:x">');
  });

  it("不误伤正文里同样的字符串", () => {
    const html = '<p>路径是 a.png</p><img src="a.png">';
    const out = replaceImageSrc(html, "a.png", "data:x");
    expect(out).toBe('<p>路径是 a.png</p><img src="data:x">');
  });

  it("src 里含正则元字符时不炸", () => {
    const src = "img/a+b (1).png";
    const html = `<img src="${src}">`;
    expect(replaceImageSrc(html, src, "data:x")).toBe('<img src="data:x">');
  });

  it("有多张同 src 的图全部替换", () => {
    const html = '<img src="a.png"><img src="a.png">';
    expect(replaceImageSrc(html, "a.png", "data:x")).toBe('<img src="data:x"><img src="data:x">');
  });
});
