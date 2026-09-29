<div align="center">

# 双时相变化检查工具

**一款用于双时相遥感影像变化检查的桌面工具 —— 闪烁对比、多颜色 Mask 标注、离线 AI 辅助圈选。**

[![Version](https://img.shields.io/badge/version-3.3.4-blue)](../../releases)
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
- 标签体系保存在 `mask_labels.json`；安装目录无写入权限时自动回退到用户配置目录

**AI 辅助圈选（MobileSAM，离线）**
- 内置 MobileSAM ONNX 模型（encoder + 量化 decoder），通过 `onnxruntime-node` 本机推理 —— 不需要 Python、显卡，不上传图片
- 按 `F` 开始：左键点击目标内部作为**正点**，`Shift`+左键 / 右键点击多余区域作为**排除点**，`Enter` 将候选区域写入当前标签颜色
- 第一次点击计算图像特征，后续补点明显更快
- SAM 只负责按点击提示圈轮廓，是否属于真实变化仍由人工判断

**安全的数据工作流**
- `Delete` 将当前 A/B/Mask 图片组移入 `deleted_pairs/` 回收目录，`U`/`Ctrl+Z` 可撤销；`Shift+Delete` 二次确认后彻底删除
- Mask 与 A/B 图片同名保存，不会错位

**面向 4K 影像的性能设计**
- 快速翻页只渲染最终停留帧，渲染可取消；交互时使用轻量预览，停下后自动恢复原始清晰度和精确 Mask 颜色
- 最近解码的图片按 LRU 策略缓存，连续翻页不会无限占用内存
- Mask 保存和大面积连通区域删除在主进程异步完成，处理期间界面保持可查看

## 数据目录约定

```
dataset/
├─ A/        # 第一时相图片
├─ B/        # 第二时相图片（与 A/ 同名配对）
└─ Mask/     # 输出 Mask（与 A/B 同名）
```

支持格式：`png`、`jpg`、`jpeg`、`tif`、`tiff`、`bmp`、`webp`。
旧版本的 Mask 目录和 `mask_labels.json` 可直接继续使用，无需转换。

### Mask 格式规则

- 标签颜色就是写入 Mask 的实际 RGB 类别值。
- 未标注背景始终为纯黑 `(0, 0, 0)`。
- 界面上的红色轮廓仅用于查看，不会写入 Mask 文件。
- 纯白色等任何非黑色标签均可正常标注。

## 快速开始

### 普通用户

从 [Releases](../../releases) 页面下载最新安装包（NSIS，含模型约 155 MB），按向导完成安装。程序启动后自动最大化；点右上角 X 是隐藏到系统托盘，右键托盘图标选择"彻底退出"才会真正退出。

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
| `空格` / `Tab` | 切换前后时相 |
| `B` | 闪烁 A/B |
| `V` | 左右对比 |
| `X` | 互换 A/B 文件（再按一次换回） |
| `S` | 显示 / 隐藏 Mask |
| `C` | 标签管理器 |
| `Q` | 彩色多边形标注 |
| `E` | 删除标注（点击同色连通区域；`Shift`+点击绘制删除多边形） |
| `F` | AI 圈选（MobileSAM） |
| `Delete` | 移动到 deleted_pairs |
| `Shift+Delete` | 彻底删除（二次确认） |
| `U` / `Ctrl+Z` | 撤销删除 |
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
│  ├─ core/               # pairs / labels / mask-service / sam-service / settings / coordinates
│  ├─ models/             # MobileSAM ONNX 权重与许可（已入库）
│  └─ tests/              # node --test 单元测试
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
