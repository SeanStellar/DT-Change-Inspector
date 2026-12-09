<div align="center">

# 双时相变化检查工具

**一款用于双时相遥感影像变化检查的桌面工具 —— 闪烁对比、多颜色 Mask 标注、离线 AI 辅助圈选。**

[![Version](https://img.shields.io/badge/version-3.6.7-blue)](../../releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%2010%20%2F%2011%20x64-lightgrey)](../../releases)
[![Built with](https://img.shields.io/badge/Electron-43%20%2B%20MobileSAM%20ONNX-9cf)](https://github.com/ChaoningZhang/MobileSAM)

[English](README.md) | 简体中文

</div>

双时相变化检测的数据生产，需要标注员在两期大尺寸正射影像之间反复切换找差异，再按类别涂 Mask。通用图像编辑器做不好这件事：没有前后时相的联动对比，也无法把 Mask 像素和标签颜色体系绑定。**本工具就是为这个环节而生**，已在日常标注生产中使用。

<div align="center">
  <img src="docs/screenshot-main.png" width="960" alt="主界面：A/B 两期左右分屏、标注轮廓与完整工具栏" />
  <p><sub>主界面 —— A/B 两期左右分屏、标注轮廓与完整工具栏</sub></p>
</div>

全部功能**完全离线运行**，图片不上传。

## 功能

**双时相对比查看**
- A/B 两期左右分屏对比，或以 5 档速度**闪烁**对比（150 / 250 / 350 / 600 / 1000 ms）
- 单张图片内切换前后时相（`空格`/`Tab`）；按 `X` 可直接互换磁盘上 A/B 目录中的同名文件，"消失"瞬间变"新增"
- 中键拖动平移、滚轮缩放，`R` 重置视图

**彩色 Mask 标注**
- **256 个标签**，每个标签可自定义名称、颜色和**快捷键**（单键或 F1、Ctrl+Alt+1 这类组合键）
- 多边形标注（`Q`），带辅助虚线和边缘吸附；Enter 或右键保存，`Backspace` 撤回上一个点
- 按颜色删除同色连通区域（`E`），`Shift`+点击可绘制删除多边形
- 标签体系保存在当前用户配置目录的 `mask_labels.json`；安装包内的文件仅作首次种子，升级不会覆盖自定义标签

**AI 辅助圈选（MobileSAM，离线）**
- 内置 MobileSAM ONNX 模型（encoder + 量化 decoder），通过 `onnxruntime-node` 本机推理 —— 不需要 Python、显卡，不上传图片
- 按 `F` 开始：左键点击目标内部作为**正点**，`Shift`+左键 / 右键点击多余区域作为**排除点**，`Enter` 将候选区域写入当前标签颜色
- 第一次点击计算图像特征，后续补点明显更快
- SAM 只负责按点击提示圈轮廓，是否属于真实变化仍由人工判断

**YOLO 标注（Detect / Segment）**
- 标注格式可在 Mask 分割、YOLO 框、YOLO 多边形、Mask+YOLO 叠加之间切换，`Q` / `E` / `W` / `F` / `S` / `Ctrl+Z` 在各模式下操作一致
- 标签以归一化 `.txt` 写入 `labels/`，文件名与 A/B 图片主干一致；框可绘制、选中、平移、缩放和改类别，多边形沿用现有多边形绘制流程
- `F`（MobileSAM）可直接产出 YOLO：Detect 模式取最小外接矩形，Segment 模式取 Douglas-Peucker 抽稀后的轮廓
- `classes.txt` 由标签调色板自动生成，默认使用紧凑的 `0, 1, 2 …` 类别编号，也可直接使用标签原始 ID
- “更多”菜单提供 **Mask → YOLO**、**YOLO → Mask** 全量批量转换

**标注质检（QA）**
- 质检面板可检查当前图片或扫描全量数据，按级别列出问题，并导出 CSV / JSON
- 格式与几何规则：标签行语法损坏、类别编号越界、坐标超出 `[0, 1]`、过小的框与多边形、多边形自交、同类别重复框、缺少标签文件、Mask 调色板外杂色、A/B 尺寸不一致
- 跨模态检查：Mask 有标注区域但无对应 YOLO 框、Mask 与 YOLO 贴合度偏低、YOLO 目标缺少对应 Mask
- 可选的双时相变化检查（灵敏度可调）：标了但 A/B 几乎没有差异的区域（疑似误标），以及变化明显却未标注的区域（疑似漏标）
- 一键修复处理机械性问题 —— 裁剪越界坐标、移除碎片与重复标注、补建缺失的标签文件；忽略的问题记录在 `qa_report.json`

**安全的数据工作流**
- `Delete` 将当前 A/B/Mask 图片组移入 `deleted_pairs/` 回收目录；`U` 可撤销删除，应用重启后仍可恢复
- `Ctrl+Z` 撤销当前图片在当前会话内最近一次 Mask 修改；没有 Mask 记录时回退为撤销删除
- `Shift+Delete` 二次确认后彻底删除
- Mask 使用与 A/B 相同的主干名，并以无损 PNG 保存；旧 JPG/BMP Mask 在首次编辑时自动转存为 PNG

**生产进度与辅助工具**
- 数据集根目录保存 `review_state.json`；状态栏显示已标注/已检查数量；`N` 跳到下一张未处理图片，`M` 标记或取消“已检查/无变化”
- 载入摘要显示 A/B/Mask 文件数和未配对数量；自动识别同级 Mask 目录；支持最近数据集和拖拽数据集根目录载入
- 标签配置可导入/导出；修改标签颜色会提示已有 Mask 不会自动改色
- 当前 Mask 可按标签统计像素数并导出 CSV，调色板外颜色会单独列出
- 记住窗口大小/位置；托盘菜单可直接打开本地日志目录

**面向 4K 影像的性能设计**
- 快速翻页只渲染最终停留帧，渲染可取消；交互时使用轻量预览，停下后自动恢复原始清晰度和精确 Mask 颜色
- Mask 填充层和红色边界层按视图缓存，闪烁、透明度调整和 Mask 开关直接复用，不再逐像素重算
- 最近解码的图片按 384MB 字节预算 LRU 缓存（包含预览 bitmap），大数据集下内存保持有界
- Mask 编辑使用主进程 raw Mask 缓存和包围盒局部合成；大面积连通区域删除异步执行
- canvas 按 devicePixelRatio 渲染，Windows 125%/150%/200% 缩放下影像和标注更清晰
- SAM 预览和 IPC 使用模型分辨率 Mask，不再展开到原始大图尺寸

## 数据目录约定

```
dataset/
├─ A/                 # 第一时相图片
├─ B/                 # 第二时相图片（与 A/ 同名配对）
├─ Mask/              # 输出 Mask（与 A/B 同主干，无损 PNG）
├─ labels/            # YOLO 标签（与 A/B 同主干，.txt）
├─ classes.txt        # YOLO 类别名称，由标签调色板生成
├─ review_state.json  # 已检查/无变化状态（可选，自动生成）
├─ qa_report.json     # 质检忽略列表与最近一次扫描摘要（可选，自动生成）
└─ deleted_pairs/     # 回收目录与 manifest.json（删除后生成）
```

支持格式：`png`、`jpg`、`jpeg`、`tif`、`tiff`、`bmp`、`webp`。
旧版本的 Mask 目录和 `mask_labels.json` 可直接继续使用，无需转换。
A、B 尺寸不一致时，标注限制在 A 时相，避免 Mask 网格被静默拉伸。

### Mask 格式规则

- 标签颜色就是写入 Mask 的实际 RGB 类别值。
- 新建 Mask 始终写无损 PNG，即使原图是 `.jpg`（`tile.jpg` → `Mask/tile.png`）。
- 旧 `.jpg`/`.jpeg`/`.bmp` Mask 会在首次编辑时转存为无损 PNG，原文件保留。
- 已有 Mask 与 A 图像尺寸不一致时，程序会先询问，确认后才按 A 的网格最近邻缩放。
- 未标注背景始终为纯黑 `(0, 0, 0)`。
- 界面上的红色轮廓仅用于查看，不会写入 Mask 文件。
- 纯白色等任何非黑色标签均可正常标注。
- 旧 JPEG Mask 可能存在历史有损写入造成的颜色偏差；可先运行 `pnpm mask:convert <Mask目录> --dry-run` 审计，再去掉 `--dry-run` 重写为精确颜色 PNG。

## 快速开始

### 普通用户

从 [Releases](../../releases) 页面下载最新安装包（NSIS，含模型约 141 MB），按向导完成安装。首次启动自动最大化，之后记住上次窗口大小和位置；点右上角 X 是隐藏到系统托盘，右键托盘图标选择“彻底退出”才会真正退出。

### 开发者

```bash
# Electron 客户端
pnpm install

# Python 侧（遗留 tkinter 查看器 / mask_core.py）
pip install -r requirements.txt

# 启动
pnpm start
```

```bash
pnpm test         # Node 单元测试
pnpm test:smoke   # 应用内自检
pnpm mask:convert <Mask目录> --dry-run  # 审计调色板
pnpm mask:convert <Mask目录>            # 旧 JPG/BMP Mask 批量转 PNG
pnpm build        # 构建 Windows NSIS 安装包 -> release/
```

### 基本工作流

1. 启动后依次选择 **A**、**B**、**Mask** 三个目录。
2. 闪烁（`B`）或左右对比（`V`）定位变化。
3. 切到目标可见的时相（`空格`/`Tab`）—— 新增目标切 B，拆除目标切 A —— 按 `F`。
4. 左键点目标内部，需要时用排除点修剪，`Enter` 以当前标签颜色写入。
5. `A`/`D` 翻页继续；随时按 `S` 检查 Mask。

## 快捷键

| 按键 | 功能 |
|------|------|
| `A` / `←` | 上一张 |
| `D` / `→` | 下一张（快速翻页只渲染最终停留帧） |
| `N` | 跳到下一张未标注/未检查图片 |
| `M` | 标记或取消当前图片的检查状态 |
| `空格` / `Tab` | 切换前后时相 |
| `B` | 闪烁 A/B |
| `V` | 左右对比 |
| `X` | 互换 A/B 文件（再按一次换回） |
| `S` | 显示 / 隐藏 Mask |
| `C` | 标签管理器 |
| `Q` | 彩色多边形标注 |
| `E` | 删除标注（点击同色连通区域；`Shift`+点击绘制删除多边形） |
| `W` | 替换已有标注的颜色 / 类别 |
| `F` | AI 圈选（MobileSAM） |
| `Delete` | 移动到 deleted_pairs |
| `Shift+Delete` | 彻底删除（二次确认） |
| `U` | 撤销最近一次删除 |
| `Ctrl+Z` | 撤销当前会话内最近一次 Mask 修改；没有时回退为撤销删除 |
| `R` / `0` | 重置视图 |
| `+` / `-` / 滚轮 | 缩放 |
| 中键拖动 | 平移 |
| `Enter` | 确认标注 |
| `Backspace` | 撤回上一个点 |
| `Esc` | 取消当前操作 |

标签快捷键在标签管理器（`C`）中录入，**标注过程中**切换标签不会丢失已画的多边形点。

## 项目结构

```
├─ electron/              # Electron 应用
│  ├─ main.js             # 主进程：窗口、托盘、对话框、Mask 读写
│  ├─ core/               # pairs / labels / shortcuts / mask-service / yolo-format / yolo-service / qa-engine / review / logger / window-state
│  ├─ models/             # MobileSAM ONNX 权重与许可（已入库）
│  └─ tests/              # node --test 单元测试
├─ .github/workflows/     # CI：单元测试 + Electron 自检
├─ docs/                  # 截图与较大功能的设计文档
├─ scripts/convert-masks.js # Mask 调色板审计 / 旧格式批量转换
├─ pair_change_viewer.py  # 遗留 tkinter 版本（v2.x），保留备查
├─ mask_core.py           # Python 侧共享 Mask 逻辑（pytest）
├─ mask_labels.json       # 默认 256 标签调色板
├─ .requirements/         # 每个功能一份需求文档，一改一目录
└─ release/               # 构建输出（不入库）
```

## 技术栈

Electron 43 · onnxruntime-node 1.29 · sharp 0.35 · Node 单测 + pytest · electron-builder / NSIS

## 许可证

代码以 [MIT License](LICENSE) 发布。内置 MobileSAM 权重遵循其自身许可，见 `electron/models/LICENSE-MobileSAM-in-the-Browser.txt`。MobileSAM 项目：[ChaoningZhang/MobileSAM](https://github.com/ChaoningZhang/MobileSAM)。
