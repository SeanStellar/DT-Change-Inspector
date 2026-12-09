# YOLO 格式标注与标注质量检查 — 开发设计文档

> **适用项目**：双时相变化检查工具（`dual-temporal-change-inspector` v3.6.6+）  
> **文档状态**：待审核（Draft）  
> **技术栈约束**：Electron 43（CommonJS）+ HTML5 Canvas + `sharp` + `onnxruntime-node`（全离线运行）

---

## 1. 背景与建设目标

### 1.1 现状分析
当前工具已具备双时相 A/B 影像查看（闪烁、左右分屏、单图切换）、基于无损 RGB PNG 的多类别像素级语义分割标注（多边形 `Q`、MobileSAM `F`、连通域删除 `E`、替换颜色 `W`）、以及基础的 `review_state.json` 人工检查状态记录。

在实际遥感/视觉数据生产中，存在两类高频缺口：
1. **缺少 YOLO 格式标注能力**：无法直接创建、编辑或导出目标检测（YOLO Detect）及实例分割（YOLO Segment）所需的归一化 `.txt` 标签文件，也无法将已有分割 Mask 一键转为 YOLO 数据集。
2. **缺少标注准确性检查（QA 质检）能力**：目前只能依赖人工逐张肉眼翻看，缺少对格式越界、碎片噪点、重复标注、Mask 与框不一致、以及“双时相明明没变化却标了变化 / 变化明显却漏标”等问题的自动化检测与定位闭环。

### 1.2 核心目标
1. **原生 YOLO 标注**：支持 YOLO Detect（水平框）与 YOLO Segment（多边形）的加载、渲染、交互式绘制/微调、撤销及落盘保存。
2. **Mask ↔ YOLO 双向互通**：支持将已有 RGB Mask 转换为 YOLO 标签，支持 MobileSAM 圈选结果直接生成 YOLO 框/轮廓，也支持 YOLO 栅格化回写 Mask。
3. **分级标注质检系统**：提供“确定性几何/格式规则检查 + Mask/YOLO 对齐度检查 + 双时相 A/B 变化一致性辅助检查”，配套可定位、可一键修复、可导出报告的质检面板。

---

## 2. 功能需求与交互设计

### 2.1 YOLO 格式规范与目录约定

#### 支持的 YOLO 格式
1. **YOLO Detect（边界框）**：
   - 每行格式：`<class_id> <x_center> <y_center> <width> <height>`
   - 坐标均为相对图像宽高的归一化浮点数（`[0.0, 1.0]`，保留 6 位小数）。
2. **YOLO Segment（多边形实例）**：
   - 每行格式：`<class_id> <x1> <y1> <x2> <y2> ... <xn> <yn>`
   - 至少包含 3 个顶点（即至少 6 个坐标值），坐标归一化到 `[0.0, 1.0]`。
3. **混合/兼容策略**：
   - 单文件内默认统一模式（Detect 或 Seg），解析器需兼容识别每行字段数（`5` 个字段视为 BBox，`>= 7` 且为奇数个字段视为 Polygon），异常行标记为质检 `Error` 而非静默丢弃。

#### 数据集目录约定
沿用现有 `A/`、`B/`、`Mask/` 同级目录风格，新增 `labels/`（支持用户在路径面板手动指定或自动探测）：

```text
dataset/
├─ A/                  # 第一时相影像
├─ B/                  # 第二时相影像
├─ Mask/               # 语义分割 Mask（可选，无损 PNG）
├─ labels/             # YOLO 标注目录（<图像主干名>.txt）
├─ classes.txt         # YOLO 类别名称列表（按行对应 class_id 0, 1, 2...）
├─ yolo_meta.json      # （可选）记录标签映射模式、标注模式（detect/seg）
├─ review_state.json   # 已检查/无变化状态
└─ qa_report.json      # 最近一次质检扫描结果与忽略白名单（可选）
```

#### 类别映射机制（与 `mask_labels.json` 联动）
现有 `mask_labels.json` 支持 `0–255` 共 256 个标签，而 YOLO 训练通常要求 `class_id` 从 `0` 开始连续递增。设计两种映射策略（默认推荐模式一）：
- **模式一（推荐）：紧凑连续映射**：仅将“已自定义名称或已置顶/使用过”的标签按顺序映射为 YOLO `class_id = 0, 1, 2...`，并自动同步生成 `classes.txt` 与 `yolo_meta.json` 中的 `labelId ↔ yoloClassId` 双向映射表。
- **模式二：直接 ID 映射**：直接使用 `mask_labels.json` 的 `labelId` 作为 `class_id`（适合标签本来就是从 0 连续编号的团队）。

---

### 2.2 YOLO 标注交互设计

1. **标注模式与视图叠加（快捷键沿用分割体系）**：
   - 工具栏新增标注目标切换器（`Mask 分割` / `YOLO 框` / `YOLO 多边形` / `双叠加对比`），切换后**完全沿用现有分割标注的操作快捷键**，无需重新记忆：
     - `Q`：开始标注（Mask 模式为多边形；YOLO Detect 模式为矩形拉框；YOLO Seg 模式为归一化多边形）
     - `E`：删除标注（YOLO 模式下点击框/多边形即可删除，或 `Shift`+框选批量删除）
     - `W`：修改颜色/类别（YOLO 模式下点击已有框/多边形即可将其替换为当前选中标签类别）
     - `F`：AI 圈选（MobileSAM 圈选目标，`Enter` 确认后按当前模式写入 Mask 或 YOLO）
     - `S`：显示 / 隐藏标注层（同时控制当前激活的 Mask / YOLO 图层显隐）
     - `Ctrl+Z`：撤销当前图片最近一次标注修改（按当前模式回退 Mask 或 YOLO）
   - 若数据集 `A` 与 `B` 尺寸不一致，沿用现有规则：YOLO 归一化坐标以 `A` 时相尺寸为基准网格。
2. **YOLO Detect（矩形拉框）交互**：
   - **绘制**：按 `Q` 进入标注态后，鼠标左键按下拖拽生成矩形框，松开即按当前选中标签落盘；支持十字准星辅助线。
   - **选中与编辑**：非绘制态或点击已有框边缘/内部即可选中对象，显示 8 个缩放控制点（角点 + 边中点）及类别标签徽章；支持拖拽平移、控制点缩放、直接按标签快捷键切换选中框的类别。
   - **删除**：选中状态下按 `Delete` / `Backspace`，或按 `E` 进入删除态后点击目标框即可删除。
3. **YOLO Segment（多边形）交互**：
   - 复用现有 `Q` 多边形绘制体验（左键加点、边缘吸附、`Backspace` 退点、`Enter`/右键闭合），闭合后序列化为归一化多边形写入 `.txt`。
   - 选中已有 YOLO 多边形后，支持拖拽顶点微调位置。
4. **AI 辅助（MobileSAM）直出 YOLO**：
   - 在 YOLO 模式下按 `F` 使用 MobileSAM 圈选目标，`Enter` 确认时：
     - 若为 Detect 模式：自动计算 SAM 掩码最小外接矩形并写入 YOLO 框。
     - 若为 Segment 模式：使用轮廓追踪 + Douglas-Peucker 抽稀生成归一化多边形并写入 `.txt`。
5. **Mask ↔ YOLO 批量/单张转换**：
   - 提供工具菜单项：
     - **Mask → YOLO**：按颜色连通域提取外接框（Detect）或轮廓多边形（Seg），支持配置最小像素面积过滤噪点（如 `< 16 px` 忽略）及多边形抽稀容差（`epsilon`）。
     - **YOLO → Mask**：将 `.txt` 框或多边形按类别颜色栅格化写入 `Mask/<name>.png`。

---

### 2.3 标注准确性检查（QA 质检系统）

质检能力分为三个维度，由确定性规则到启发式辅助检查逐步递进：

#### 维度一：几何与格式规范检查（确定性规则）
| 检查项 | 触发条件 | 级别 | 一键修复建议 |
|---|---|---|---|
| 语法损坏 | 行字段数不合法、非数字、`NaN` | `Error` | 删除非法行（需确认） |
| 坐标越界 | 坐标值 `< 0` 或 `> 1`，或中心点+半宽高越界 | `Error` | 裁剪（Clamp）到 `[0, 1]` 边界内 |
| 退化/碎片标注 | BBox 像素宽高 `< 4px`，或 Polygon 面积 `< 16px²` / 顶点数 `< 3` | `Warning` | 删除碎片标注 |
| 多边形自交 | YOLO Seg 边界线段发生交叉 | `Warning` | 跳转人工重绘/调整顶点 |
| 类别越界 | `class_id` 未在 `classes.txt` / 标签映射中定义 | `Error` | 批量重映射或指定默认类别 |
| 调色板外杂色 | Mask 中存在未在 `mask_labels.json` 定义的 RGB 值（复用 `mask-stats` 逻辑） | `Warning` | 吸附到最近标签色或清除 |
| 高度重叠/重复 | 同图同类别两个标注框 `IoU >= 0.85`（阈值可配） | `Warning` | 保留面积较大者 / 去重 |
| 文件配对异常 | 有图无 `.txt`（且未标 `unchanged`）、有 `.txt` 无图、A/B 尺寸不一致 | `Warning` | 一键生成空 `.txt` 或清理孤儿文件 |

#### 维度二：跨模态一致性检查（Mask 与 YOLO 并存时）
当同一张图同时存在 `Mask/<stem>.png` 与 `labels/<stem>.txt` 时：
1. **一对一匹配度检查**：提取 Mask 连通域外接框与 YOLO 框做匈牙利/贪心最大 IoU 匹配：
   - **YOLO 漏标**：Mask 存在明显连通域（面积大于阈值），但无任何 YOLO 框覆盖（`IoU < 0.3`）。
   - **Mask 漏标**：存在 YOLO 框，但对应区域 Mask 全为纯黑背景。
   - **贴合度偏差**：匹配对的 `IoU < 0.6`（例如框画歪了或过大/过小），标出具体 IoU 数值供复核。

#### 维度三：双时相变化一致性检查（核心特色：检查“变化标注准不准”）
利用本工具自带 A/B 两期配准影像的优势，辅助发现“标错位置”和“漏标变化”：
1. **疑似误标（有标注但 A/B 无明显变化）**：
   - 计算每个标注区域内部（及外扩一圈局部背景对比）的 A/B 影像差分强度（如亮度直方图对齐后的局部 MAD/MSE + 梯度边缘变化率）。
   - 若标注区域变化强度远低于整图变化分布（例如处于后 10% 且低于绝对阈值），标记为 `疑似误标/无变化`，提示标注员按 `B` 闪烁确认。
2. **疑似漏标（A/B 变化显著但未标注）**：
   - 将 A/B 下采样至工作分辨率（如最长边 `1024px`），做轻量级局部均值/方差归一化抑制全局光照差异后计算差分图，经阈值分割与形态学闭运算提取显著变化连通域。
   - 剔除已被当前 Mask 或 YOLO 覆盖的区域后，将剩余大面积高置信度变化区域标记为 `疑似漏标候选`，在画布上以虚线热区高亮提示。
3. **防误导设计**：
   - 遥感影像受季节、阴影、配准微偏影响，双时相差分仅作为 **`Warning` 级提示**，提供“灵敏度滑块（低/中/高）”和“一键忽略（加入该图白名单）”，绝不自动删改用户标注。

#### 质检工作流与 UI 闭环
- **入口**：工具栏新增 `质检` 按钮（可点击打开，或后续按需绑定快捷键），不新增侵入性的常用字母快捷键。
- **扫描范围**：支持 `检查当前图`（毫秒级响应）与 `扫描整个数据集`（主进程分批异步执行，支持进度展示与随时取消）。
- **质检面板**：
  - 顶部汇总：已扫描图片数、通过率、`Error` 数、`Warning` 数、支持按问题类型筛选。
  - 问题列表：点击任意条目 → 主画布自动切换至对应图片、居中缩放到问题区域、并用脉冲虚线框高亮目标。
  - 处置动作：`一键修复`（针对越界/碎片/重复）、`忽略此项`、`标记已检查 [M]`、`导出质检报告 (CSV/JSON)`。

---

## 3. 技术架构与模块设计

### 3.1 总体架构分层
遵循现有项目“渲染进程轻量化 + 主进程 `electron/core/` 纯逻辑模块 + IPC 显式桥接”的架构原则：

```text
electron/
├─ core/
│  ├─ yolo-format.js       # [新增] 纯函数：YOLO Detect/Seg 解析、序列化、校验、几何计算、Douglas-Peucker 抽稀
│  ├─ yolo-service.js      # [新增] YOLO 文件读写、classes.txt 维护、会话级撤销栈、Mask↔YOLO 转换
│  ├─ qa-engine.js         # [新增] 质检引擎：规则校验、Mask-YOLO IoU、双时相 A/B 差分分析
│  ├─ qa-store.js          # [新增] qa_report.json 读写与忽略白名单持久化
│  ├─ pairs.js             # [扩展] scanPairs 增加 labelsDir 扫描与配对统计
│  ├─ settings.js          # [扩展] 记忆 yoloDir、标注模式、质检阈值配置
│  └─ shortcuts.js         # [复用] 沿用现有 Q/E/W/F/S/Ctrl+Z 等快捷键体系（不新增冲突键）
├─ main.js                 # [扩展] 注册 yolo:* 与 qa:* IPC handlers
├─ preload.js              # [扩展] 向 window.desktopAPI 暴露安全接口
└─ renderer/
   ├─ index.html           # [扩展] 路径栏增加 Labels 目录、工具栏增加 YOLO/质检入口、新增质检面板
   ├─ styles.css           # [扩展] 质检面板与矢量控制点样式
   └─ app.js               # [扩展] 矢量标注渲染/编辑状态机、质检跳转定位与高亮
```

### 3.2 核心模块接口草案

#### 1. `electron/core/yolo-format.js`（纯函数，易于单元测试）
- `parseYoloText(text, options)`：解析 `.txt` 为结构化对象数组 `[{ id, type: 'bbox'|'polygon', classId, coords, lineIndex, errors }]`。
- `serializeYoloItems(items)`：序列化为标准 6 位小数 YOLO 文本。
- `clampBBox(bbox)` / `computeIoU(boxA, boxB)` / `polygonArea(points)` / `isSelfIntersecting(points)`。
- `simplifyPolygon(points, epsilon)`：Douglas-Peucker 轮廓抽稀，控制 YOLO Seg 顶点数。
- `buildClassMapping(labelsConfig, mode)`：根据 `mask_labels.json` 生成 `labelId <-> yoloClassId` 映射及 `classes.txt` 内容。

#### 2. `electron/core/yolo-service.js`
- `loadPairYolo(labelPath)` / `savePairYolo(labelPath, items, historyContext)`：原子写入（复用 `json-store` 的临时文件替换思路），并记录撤销栈。
- `undoYolo(labelPath)`：回退当前图片最近一次 YOLO 编辑。
- `maskToYolo(maskPath, options)`：读取 `sharp` raw RGB buffer，按颜色连通域提取 BBox 或轮廓（支持 `mode: 'bbox' | 'polygon'`、`minArea`、`epsilon`）。
- `yoloToMask(labelPath, maskPath, imageSize, classColorMap)`：将 YOLO 框/多边形栅格化写入无损 PNG Mask。

#### 3. `electron/core/qa-engine.js`
- `inspectPair(pair, context)`：对单对数据执行规则检查 + 跨模态 IoU 检查 +（可选）双时相差分检查，返回 `{ status, issues: [...] }`。
- `scanDataset(pairs, options, onProgress, abortSignal)`：批量异步扫描，支持 `AbortSignal` 取消。
- **性能控制**：
  - 双时相差分计算前，使用 `sharp(path).resize({ width: 1024, height: 1024, fit: 'inside' }).greyscale().raw()` 下采样到小尺寸内存缓冲计算，单对 4K 图耗时控制在几十毫秒内，避免内存飙升或卡顿。

### 3.3 IPC 通道规划（`electron/main.js` & `preload.js`）
- `yolo:load`：读取当前图片对应的 `.txt` 标注及 `classes.txt` 映射
- `yolo:save`：保存当前图片 `.txt` 标注（推入撤销栈）
- `yolo:undo`：撤销当前图片最近一次 YOLO 修改
- `yolo:convert-from-mask`：单张或批量将 `Mask/` 转为 `labels/`
- `yolo:convert-to-mask`：单张或批量将 `labels/` 转为 `Mask/`
- `yolo:sam-to-yolo`：直接将 MobileSAM 预测的二值掩码提取为归一化 BBox 或 Polygon
- `qa:inspect-pair`：检查当前图片
- `qa:scan-dataset`：启动全数据集质检（通过事件 `qa:scan-progress` 推送进度）
- `qa:cancel-scan`：取消正在进行的扫描
- `qa:apply-fix`：执行自动修复（裁剪越界、删除碎片、去重）
- `qa:export-report`：导出 CSV / JSON 质检报告

---

## 4. 性能与兼容性保障

1. **4K 大图交互流畅性**：
   - YOLO 标注为纯矢量归一化坐标，画布渲染层 `annotation-canvas` 仅需根据当前缩放和平移矩阵绘制矩形/多边形，缩放/平移零像素重算。
   - 当单图包含大量密集小目标（如 > 500 个框）时，仅渲染当前视口可见区域内的目标，并简化远景下的标签文字渲染。
2. **向后兼容**：
   - 纯分割用户无需创建 `labels/` 目录，原有 `A/B/Mask` 工作流、快捷键、打包结构与 `mask_labels.json` 保持 100% 兼容。
3. **单元测试覆盖（`electron/tests/`）**：
   - `yolo-format.test.js`：解析异常行、坐标越界裁剪、IoU 计算、自交检测、Douglas-Peucker 抽稀、类别映射。
   - `yolo-service.test.js`：文件原子读写、撤销栈、Mask ↔ YOLO 双向转换精度验证。
   - `qa-engine.test.js`：各类 `Error`/`Warning` 检出率、Mask-YOLO 对齐匹配、人工构造的 A/B 无变化误标与显著变化漏标合成测试。

---

## 5. 分阶段实施路线图

| 阶段 | 核心交付内容 | 预期验收标准 |
|---|---|---|
| **Phase 1：YOLO 基础标注** | `yolo-format.js`、`yolo-service.js`、`labels/` 目录接入、矩形拉框/拖拽/缩放/改类/删除/撤销、Mask+YOLO 叠加显示 | 能打开现有数据集，流畅绘制、编辑、保存标准 YOLO Detect `.txt` 并生成 `classes.txt` |
| **Phase 2：YOLO Seg 与 Mask 互通** | YOLO 多边形绘制与顶点编辑、SAM 圈选直出 YOLO、Mask ↔ YOLO 单张/批量转换 | 现有分割 Mask 可一键导出为 YOLO 数据集；SAM 圈选可直接保存为 YOLO 框或轮廓 |
| **Phase 3：规则与跨模态质检** | `qa-engine.js`（规则+IoU）、`qa-store.js`、质检面板、点击问题定位高亮、一键修复、报告导出 | 能扫描全量数据集，准确揪出越界/碎片/重复/杂色/Mask-框不一致，并一键跳转修复 |
| **Phase 4：双时相变化一致性质检** | A/B 影像归一化差分分析（疑似误标/漏标）、灵敏度调节、质检白名单 | 能在质检面板识别出“标了但 A/B 没变”和“A/B 变了但没标”的候选区域供人工复核 |

---

## 6. 待审核确认的决策点

在正式进入编码前，请确认以下 5 个关键设计选择：

1. **YOLO 支持范围**：Phase 1 是否先聚焦 **YOLO Detect（矩形框）**，Phase 2 再跟进 **YOLO Segment（多边形）**？（还是旋转框 OBB 也需要列入后续计划？）
2. **类别 ID 映射方式**：`mask_labels.json` 有 0–255 个槽位，导出 YOLO `.txt` 时，你是希望**自动压缩为连续的 `0, 1, 2...` 并生成 `classes.txt`**（推荐，适配 YOLOv8/v11 训练），还是**直接把标签编号作为 `class_id`**？
3. **默认目录命名**：YOLO 标注目录默认命名为 `labels/`（与 `A/`、`B/`、`Mask/` 同级），并在路径面板新增第 4 行路径（支持自动探测和折叠），是否符合你的使用习惯？
4. **快捷键分配（已确认）**：✅ 沿用现有分割快捷键体系（`Q` 标注、`E` 删除、`W` 改类、`F` AI 圈选、`S` 显隐、`Ctrl+Z` 撤销），根据当前标注模式自动映射对应行为；质检面板通过工具栏按钮触发。
5. **“检查标注准不准”的侧重点**：在规则检查、Mask-YOLO 对齐检查、双时相变化一致性检查（疑似误标/漏标）这三类中，你当前最急需优先落地的场景是哪一种？
