#!/usr/bin/env python3
"""locate.py — 截图定位工具（模板匹配 / 裁剪 / 差分）

给 AI 的坐标链路补上**可测量**的一环。三个子命令：

  crop    从截图里裁一块存成模板
  match   在大图里找模板，返回中心坐标 + 匹配分数 + 歧义判断
  diff    两张同尺寸图的变化区域（操作有没有生效）

## 为什么需要它

AI 看截图估坐标是**主观读数**：没有误差条，估偏了也不知道。
模板匹配把这个环节变成**可复算的数**：分数多高、有几个候选峰、
换一张图还找不不找得到。

## 它治不了什么（很重要）

**它不能修正估读误差。** 裁模板时若估偏 20px，模板本身就偏 20px，
匹配回来会精确地找回到那个偏的位置 —— 自证循环。
它的价值从**第二次**开始：重新定位（窗口移动/滚动/换分辨率）、
动作校验、以及给出"我有多确定"。

## 算法

归一化互相关（等价 OpenCV 的 TM_CCOEFF_NORMED，[-1, 1]）：

    C(u,v) = (Σ I·T - N·μI·μT) / (σI · σT · N)

用 FFT 算相关项，用积分图算局部均值/方差，整体 O(HW log HW)，
不依赖 OpenCV / scipy（本环境两者都没有）。

## 用法

    python locate.py match shot.png --template btn.png
    python locate.py match shot.png --template btn.png --search 100,200,800,600
    python locate.py match shot.png --template btn.png --threshold 0.95 --json
    python locate.py crop shot.png --rect 740,300,120,40 --out btn.png
    python locate.py diff before.png after.png

退出码：0 找到（且不歧义）/ 1 没找到 / 2 歧义 / 3 参数或文件错误。
"""

import argparse
import json
import sys

# 依赖只有两个，但**必须真的存在**。缺了就给一条照着能跑的安装命令，
# 而不是让调用方对着 `ModuleNotFoundError: No module named 'numpy'` 猜。
#
# 用 Pillow 而不是 OpenCV：OpenCV 要装 ~40MB 的轮子，而这里只用到
# 「读图 + 存图 + 转灰度」，Pillow 够了。
try:
    import numpy as np
    from PIL import Image
except ImportError as _e:
    _missing = "numpy" if "numpy" in str(_e) else "Pillow"
    sys.stderr.write(
        f"缺少依赖: {_missing}\n"
        f"安装: {sys.executable} -m pip install {_missing}\n"
        f"两者一起装: {sys.executable} -m pip install numpy Pillow\n"
    )
    sys.exit(3)


# ── 图像载入 ──────────────────────────────────────────────────────

def load_gray(path):
    img = Image.open(path)
    if img.mode in ("RGBA", "LA", "P"):
        img = img.convert("RGBA")
        bg = Image.new("RGBA", img.size, (255, 255, 255, 255))
        img = Image.alpha_composite(bg, img)
    return np.asarray(img.convert("L"), dtype=np.float64)


# ── 归一化互相关（FFT）────────────────────────────────────────────

def _integral(a):
    """二维积分图（前缀和），pad 一圈 0 以便取值。"""
    s = np.zeros((a.shape[0] + 1, a.shape[1] + 1), dtype=np.float64)
    s[1:, 1:] = np.cumsum(np.cumsum(a, axis=0), axis=1)
    return s


def _box_sum(ii, h, w):
    """所有 h×w 窗口的和（滑窗，结果尺寸 = (H-h+1, W-w+1)）。"""
    return (ii[h:, w:] - ii[:-h, w:] - ii[h:, :-w] + ii[:-h, :-w])


def match_template(image, template):
    """返回 (score_map, ncc)。ncc[u,v] = 模板左上角放在 (u,v) 时的相关分数。"""
    H, W = image.shape
    th, tw = template.shape
    if th > H or tw > W:
        raise ValueError(f"模板 {tw}×{th} 比图 {W}×{H} 还大")

    n = th * tw

    # 模板去均值 —— 减掉常数不影响相关，但能让数值更稳
    t = template - template.mean()
    t_norm = np.sqrt(float((t * t).sum()))
    if t_norm < 1e-9:
        raise ValueError("模板是纯色（方差为 0），无法匹配 —— 请裁一块有内容的区域")

    # 相关项：Σ I·T，用 FFT 算（conj(T) 因为我们要的是相关不是卷积）
    fh, fw = H + th - 1, W + tw - 1
    # 转成 2 的幂能再快些，但 numpy 的 FFT 对任意尺寸也还行
    F = np.fft.rfft2(image, s=(fh, fw))
    G = np.fft.rfft2(t[::-1, ::-1], s=(fh, fw))
    corr_full = np.fft.irfft2(F * G, s=(fh, fw))
    # 'valid' 区域：模板左上角在 (u,v) 时，covered sum 在这个下标
    corr = corr_full[th - 1:H, tw - 1:W]

    # 局部均值与平方和（积分图）
    ii = _integral(image)
    ii2 = _integral(image * image)
    s1 = _box_sum(ii, th, tw)
    s2 = _box_sum(ii2, th, tw)
    mean_i = s1 / n
    # 方差 = E[x²] - E[x]²，夹到 0 以上防浮点噪声
    var_i = np.maximum(s2 / n - mean_i * mean_i, 0.0)

    # 分母 = sqrt(Σ(I-μI)²) · sqrt(Σ(T-μT)²)
    #
    # ⚠️ var_i 是**方差**（除以了 n），所以要先乘回 n 再开方。
    # 少了这个 √n，分数会按 √(th·tw) 倍放大（120 像素的模板 → 分数能到 11）。
    #
    # ⚠️ 分子也不能再减 n·μI·μT：`t` 已经去过均值，Σ I·t 本身就是
    # Σ(I-μI)(T-μT)。两处都减会让分数整体变负、永远匹配不上。
    denom = np.sqrt(var_i * n) * t_norm
    # 分母为 0 = 那块是纯色的，相关系数无定义 → 记 0（不会被当成好匹配）
    with np.errstate(divide="ignore", invalid="ignore"):
        ncc = np.where(denom > 1e-9, corr / denom, 0.0)

    return np.clip(ncc, -1.0, 1.0)


# ── 峰值检测 ──────────────────────────────────────────────────────

def find_peaks(score_map, template_shape, top_k=5, suppress_ratio=0.5):
    """找出明显的候选峰。

    suppress_ratio：两个峰的间距小于模板尺寸的这个比例时，认为它们是
    同一个目标的相邻像素（互相压制）。真正的"两处相似"会明显分开。
    """
    th, tw = template_shape
    ry = max(1, int(th * suppress_ratio))
    rx = max(1, int(tw * suppress_ratio))

    work = score_map.copy()
    peaks = []
    for _ in range(top_k):
        idx = int(np.argmax(work))
        u, v = np.unravel_index(idx, work.shape)
        score = float(work[u, v])
        if score <= 0:
            break
        peaks.append({"x": int(v), "y": int(u), "score": score})
        y0, y1 = max(0, u - ry), min(work.shape[0], u + ry + 1)
        x0, x1 = max(0, v - rx), min(work.shape[1], v + rx + 1)
        work[y0:y1, x0:x1] = -1.0
    return peaks


def pixel_mae(image, template, x, y):
    """该位置与模板的像素差。返回 `(raw, demeaned, brightness_offset)`。

    ## 为什么 NCC 高分还不够（实测教训）

    NCC 对**亮度线性变换**不变：同形状但整体偏亮 34 的区域，
    NCC 给 0.9990，看着和真匹配（1.0000）几乎一样。
    实测微信「发送」按钮：真位置 MAE=0.00，两个假位置 MAE=33.9 / 24.9，
    NCC 全都是 0.99x —— 光看 NCC 分不出真假。

    ## 为什么主判据用 **去均值** MAE 而不是原始 MAE（2026-11-24 实测）

    原始 MAE 对**全局亮度变化**过敏 —— 用户换个主题（整屏变亮/变暗），
    所有匹配都会因 MAE 超标而失败，而那明明是同一个元素。

    扣除整体亮度差再比，四种情形的实测值：

    | 场景 | 原始 MAE | 去均值 MAE |
    |---|---|---|
    | 真位置 | 0.00 | 0.00 |
    | 主题变化（整体 +20 亮度） | 20.00（会误杀） | **0.00** |
    | 形状像的假位置 A | 33.93 | **47.78** |
    | 形状像的假位置 B | 24.91 | **35.08** |

    去均值在**两个方向上都更好**：主题切换不再误杀，
    形状相似的假位置反而被推得更高、更容易拒掉。

    原始 MAE 仍然输出（诊断用）：它和 `brightnessOffset` 一起能说明
    "分数低是因为变亮了，还是因为内容真的不同"。
    """
    th, tw = template.shape
    win = image[y:y + th, x:x + tw]
    raw = float(np.abs(win - template).mean())
    offset = float(win.mean() - template.mean())
    demeaned = float(np.abs((win - offset) - template).mean())
    return raw, demeaned, offset


# ── 子命令 ────────────────────────────────────────────────────────

def cmd_match(args):
    image = load_gray(args.image)
    template = load_gray(args.template)

    ox, oy = 0, 0
    if args.search:
        x, y, w, h = (int(v) for v in args.search.split(","))
        ih, iw = image.shape
        x0, y0 = max(0, x), max(0, y)
        x1, y1 = min(iw, x + w), min(ih, y + h)
        if x1 <= x0 or y1 <= y0:
            raise ValueError("--search 区域超出图片范围")
        image = image[y0:y1, x0:x1]
        ox, oy = x0, y0

    scores = match_template(image, template)
    peaks = find_peaks(scores, template.shape)

    if not peaks:
        out = {"found": False, "reason": "no_positive_match"}
        print(json.dumps(out, ensure_ascii=False) if args.json else "未找到")
        return 1

    th, tw = template.shape
    # 第二段：给每个候选算像素差。主判据是**去均值** MAE（对主题/亮度变化免疫），
    # 原始 MAE 与亮度差一并输出，用于诊断"到底是哪里不像"。
    for p in peaks:
        raw, demeaned, offset = pixel_mae(image, template, p["x"], p["y"])
        p["mae"] = demeaned          # 判据用去均值
        p["maeRaw"] = raw            # 诊断用
        p["brightnessOffset"] = offset

    best = peaks[0]
    result = {
        # found 要求两段都过：NCC 够高**并且**形状真的一致（去均值后）
        "found": best["score"] >= args.threshold and best["mae"] <= args.max_mae,
        "score": round(best["score"], 4),
        "mae": round(best["mae"], 2),
        "maeRaw": round(best["maeRaw"], 2),
        "brightnessOffset": round(best["brightnessOffset"], 2),
        "x": best["x"] + ox,
        "y": best["y"] + oy,
        "w": tw,
        "h": th,
        # 中心点（点击用这个）
        "cx": best["x"] + ox + tw // 2,
        "cy": best["y"] + oy + th // 2,
        "threshold": args.threshold,
        "maxMae": args.max_mae,
        "peaks": [
            {"x": p["x"] + ox, "y": p["y"] + oy,
             "score": round(p["score"], 4), "mae": round(p["mae"], 2),
             "maeRaw": round(p["maeRaw"], 2)}
            for p in peaks
        ],
    }

    # 歧义判定：**NCC 接近 且 像素也接近**才算真歧义。
    #
    # 只看 NCC 会误报（亮度差一点就 0.999），只看 MAE 会漏报
    # （两张一模一样的图标 MAE 都是 0）。两个都接近 = 画面里真有两处一样的东西。
    if best["score"] >= args.threshold and best["mae"] <= args.max_mae:
        rivals = [
            p for p in peaks[1:]
            if (best["score"] - p["score"]) < 0.02 and p["mae"] <= best["mae"] + 2.0
        ]
        if rivals:
            result["ambiguous"] = True
            result["ambiguousWith"] = [
                {"x": p["x"] + ox, "y": p["y"] + oy,
                 "score": round(p["score"], 4), "mae": round(p["mae"], 2),
                 "maeRaw": round(p["maeRaw"], 2)}
                for p in rivals
            ]
    elif best["score"] >= args.threshold:
        # NCC 高但像素不像 —— 大概率是"形状相似、内容不是"
        result["reason"] = "shape_only"

    if args.json:
        print(json.dumps(result, ensure_ascii=False))
    else:
        status = "找到" if result["found"] else ("形状像但内容不同" if result.get("reason") == "shape_only" else "没找到")
        diag = "" if abs(result["brightnessOffset"]) < 1 else f" 亮度差={result['brightnessOffset']:+.1f}"
        print(f"{status} NCC={result['score']} MAE={result['mae']}{diag} "
              f"中心=({result['cx']},{result['cy']}) 框=({result['x']},{result['y']},{tw},{th})")
        if result.get("ambiguous"):
            print(f"  ⚠ 有 {len(result['ambiguousWith'])} 处内容完全相同的位置，先确认再点")

    if not result["found"]:
        return 1
    return 2 if result.get("ambiguous") else 0


def cmd_crop(args):
    x, y, w, h = (int(v) for v in args.rect.split(","))
    img = Image.open(args.image)
    iw, ih = img.size
    x0, y0 = max(0, x), max(0, y)
    x1, y1 = min(iw, x + w), min(ih, y + h)
    if x1 <= x0 or y1 <= y0:
        raise ValueError("--rect 超出图片范围")
    img.crop((x0, y0, x1, y1)).save(args.out)
    print(f"已裁 {x1 - x0}×{y1 - y0} → {args.out}（左上 {x0},{y0}）")
    return 0


def cmd_diff(args):
    a = load_gray(args.before)
    b = load_gray(args.after)
    if a.shape != b.shape:
        raise ValueError(f"尺寸不一致：{a.shape[::-1]} vs {b.shape[::-1]}")
    d = np.abs(a - b)
    changed = d > args.threshold
    n = int(changed.sum())
    if n == 0:
        print(json.dumps({"changed": False, "pixels": 0}) if args.json else "无变化")
        return 0
    ys, xs = np.nonzero(changed)
    out = {
        "changed": True,
        "pixels": n,
        "ratio": round(n / d.size, 5),
        "bbox": {"x": int(xs.min()), "y": int(ys.min()),
                 "w": int(xs.max() - xs.min() + 1), "h": int(ys.max() - ys.min() + 1)},
        "maxDelta": int(d.max()),
    }
    print(json.dumps(out, ensure_ascii=False) if args.json
          else f"有变化：{n} 像素，区域 {out['bbox']}，最大差值 {out['maxDelta']}")
    return 0


def main():
    p = argparse.ArgumentParser(description="截图定位工具")
    sub = p.add_subparsers(dest="cmd", required=True)

    m = sub.add_parser("match", help="在截图里找模板")
    m.add_argument("image")
    m.add_argument("--template", required=True)
    m.add_argument("--search", help="限定搜索区域 x,y,w,h（大图上能快很多）")
    m.add_argument("--threshold", type=float, default=0.85, help="NCC 分数下限")
    m.add_argument("--max-mae", type=float, default=20.0,
                   help="原始像素平均绝对差上限（区分'同一个像素'与'形状像'）")
    m.add_argument("--json", action="store_true")
    m.set_defaults(func=cmd_match)

    c = sub.add_parser("crop", help="裁一块存成模板")
    c.add_argument("image")
    c.add_argument("--rect", required=True, help="x,y,w,h")
    c.add_argument("--out", required=True)
    c.set_defaults(func=cmd_crop)

    d = sub.add_parser("diff", help="比较两张图")
    d.add_argument("before")
    d.add_argument("after")
    d.add_argument("--threshold", type=int, default=12, help="单像素差值阈值")
    d.add_argument("--json", action="store_true")
    d.set_defaults(func=cmd_diff)

    args = p.parse_args()
    try:
        sys.exit(args.func(args))
    except (ValueError, FileNotFoundError, OSError) as e:
        print(f"错误: {e}", file=sys.stderr)
        sys.exit(3)


if __name__ == "__main__":
    main()
