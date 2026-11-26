# 任务：场景格式 v0，并用它重建花园的三个元素

> 给 coding agent。与用户交流用中文。界面文字按现有做法，英文为主，加中文翻译（`web/src/i18n/zh.js`）。
> **阶段 A、B 做完都必须停下，等用户看结果。** 门槛没有实测依据的已注明。

## 目标

- 定义一种场景文件，把“音乐参数 → 视觉组件”写成数据。以后播放器、网页编辑器和社区站共用它。
- 用它重建声乐环、鼓光柱、吉他弦环，画面与现在一致，以此检验格式够不够用。
- 播放器能导入、导出场景文件。

**本任务不做：** 编辑器、网站、账号、新的视觉元素、用户着色器、图片 / 字体 / 音频资源、歌词样式。

## 文件

- 格式的机器定义：[scene-v0.schema.json](../scene-format/scene-v0.schema.json)（JSON Schema 2020-12）
- 完整示例：[garden-trio.soundscape.json](../scene-format/examples/garden-trio.soundscape.json)

正文和 schema 不一致时，先停下来问，不要自己选一个。

已核对过的部分（一次性脚本，没有进仓库）：

- 示例符合 schema；8 种坏文件（错版本、未知字段、未知运算、坏颜色、负延迟等）都被拒绝。
- 示例的声乐环表达式，在 Stop This Flame 前 200 s（每 0.11 s 一次，亮度曲线 1 和 1.8）与 `vocalFrame` 比较，43,656 个值的差为 0。比较的是 CPU 上的数值，**没有渲染**。
- 示例的鼓光柱逐件参数、吉他弦环参数与现有常数相同。**它们的行为还没有实现或验证。**

## 原则

1. **只有数据，没有代码。** 不允许脚本、着色器、URL 或外部资源。解释器不用 `eval` / `new Function`。
2. **画面是歌曲时间的函数。** 表达式没有状态，拖动、暂停、重载后一致。两个例外由宿主管理：显隐的淡入淡出（现在的 `Presence` 用真实时间），以及带物理的内置件（山顶小球）。
3. **不绑定某一首歌。** 场景引用信号名，歌里没有就走后面的缺失规则。
4. **不含音频、歌词和分析数据。**
5. **只有响度影响亮度时才过亮度曲线**（`perceive`）；高度、半径、位移用原值。

## 信号

场景只能用下表的名字，不能直接写特征通道名。通道改名时只改映射表。

| 信号 | 现在的来源（分轨 / 通道） | 范围 | 快速分析 | 深度分析 |
|---|---|---|---|---|
| `<轨>.level` | `level` | 0–1 | 贝斯、鼓、人声 | 有该轨时 |
| `<轨>.envFast` | `env_fast` | 0–1 | 同上 | 同上 |
| `<轨>.envSlow` | `env_slow` | 0–1 | 只有贝斯 | 同上 |
| `vocals.pitch`、`vocals2.pitch` | `pitch_midi` | MIDI，未唱时保持 | 粗略，仅 vocals | 有 |
| `….confidence` | `pitch_conf` | 0–1 | 同上 | 有 |
| `….contour.b1` – `b6` | `as_a1` – `as_a6` | 0–1 | 同上 | 有 |
| `bass.spectrum.b0` … | `spec_0` … | 0–1 | 有 | 有 |
| `guitar.string.s0` – `s5` | `str_0` – `str_5` | 0–1 | 无 | 有吉他时 |
| `guitar.stringMax` | 派生：`str_0` – `str_5` 同一时刻的最大值 | 0–1 | 无 | 六条通道都有时 |
| `guitar.distortion` | `distortion` | 0–1 | 无 | 有吉他时 |
| `saxophone.pitch` | `wind_pitch` | MIDI，空隙插值 | 无 | 有该特征时 |
| `saxophone.bright` | `wind_bright` | 0–1 | 无 | 有该特征时 |
| `song.vocalPitchRef` | `vocalPitchMedian`（对唱为两人共同参考） | MIDI，整首常数 | 有 | 有 |
| `time.seconds` | 歌曲时间 | 秒 | 有 | 有 |
| `beat.position` | `BeatGrid.beatPos` | 拍，连续 | 有 | 有 |
| `bar.position` | `barPos` | 小节，连续 | 有 | 有 |

- `<轨>`：`bass drums piano vocals vocals2 guitar saxophone brass strings other`。
- **一首歌里有没有某个信号，运行时以 `sampler.has` 为准**，不要按上表写死。旧分析可能缺新特征。
- 快速分析来自混音，同名信号的质量不同（`vocals.level` 其实是中频电平）。映射表要带上来源 `instant` / `deep`，留给以后的编辑器显示。
- 深度分析缺人声或钢琴时，**不要**用快速分析补（`withFallback` 现在的规则）。

**事件**（给事件类组件，不能当数值用）：`drums.onsets`、`drums.kick.onsets`（另有 `snare toms hh ride crash`）、`guitar.onsets`。每个事件有 `t`、`strength`；吉他的还有 `dir`。`strength` 没有归一化，可以大于 1。快速分析只有 kick、snare、hh。

## 值和表达式

任何可驱动的属性都是一个“值”：

| 写法 | 含义 |
|---|---|
| `0.5` | 常数 |
| `{"signal": "vocals.level", "delay": 0.2, "else": 0}` | 信号；`delay` 读过去（0–8 s），`else` 是缺失时的值 |
| `{"param": "vocalGain"}` | 场景开放给用户的滑块 |
| `{"op": "mul", "args": [...]}` | 运算 |
| `{"op": "smooth", "of": 值, "seconds": 0.2}` | 过去一段时间的平均 |

| 运算 | 参数个数 | 定义 |
|---|---|---|
| `add mul min max` | 1–8 | |
| `sub` | 2 | a − b |
| `abs sin cos` | 1 | 弧度 |
| `clamp` | 3 | x, 下限, 上限 |
| `map` | 5 | x, 入0, 入1, 出0, 出1；线性，并限制在出0 与出1 之间；入0 = 入1 时取出0 |
| `pow` | 2 | 底数先取 max(0, x) |
| `perceive` | 1 | `perceive(x, 场景曲线)` |

- `smooth` 在 `[t − seconds, t]` 上等间隔取 8 点平均（含两端），小于 0 的时间按 0 处理。`seconds` 不能嵌套超过一层。
- 结果不是有限数时，用该属性的默认值，并在控制台对每个属性只警告一次。
- 没有除法和随机数。伪随机由组件内部用固定种子的哈希生成。
- **上限**（起始值，未实测）：一个值 64 个节点、深 12 层；整个场景 2000 个节点；64 个元素；文件 256 KB。

schema 检查不了参数个数、引用的 `param` 是否存在、`id` 是否重复，也检查不了 `min ≤ value ≤ max` 和上面的上限。这些由代码校验。

## 元素

共同字段：`id`（唯一）、`color`（sRGB `#rrggbb`）、`gain`。除 `garden` 内置件外，也可以指定 `visibility`。

`visibility`：`while` 的信号超过 0.02，或在最近 `hold` 秒内超过过，就显示；`hold` 为非负秒数。淡入 0.25 s，淡出 0.8 s。不写就一直显示。

**静音**有两种，由 `visibility.onMute` 决定：

- `zero`（默认）：被静音轨的信号读成 0，事件读成空。
- `fade`：信号照读，整个元素淡出。用在显示过去的元素上，否则静音会把已经听到的历史也抹掉（萨克斯号角现在就是这样）。

**缺失**：

- 信号在这首歌里不存在时，取 `else`，没写就取 0。
- `visibility.while` 的信号不存在时，元素隐藏。
- 一个元素的事件轨全部不存在时，元素隐藏。
- 导入时列出“这首歌用不到的元素”，不算错误。

### `harmonic-ring`（声乐环）

管状圆环，沿环叠加谐波。形变公式照 `GardenGPU.js` 的 `VocalRing`。

- `radius`、`wave` 是常数；`tube`、`light`、`phase`、`harmonics`（最多 8 个）是值。
- `transform`：`position` 三个值；`rotate` 从外到内依次嵌套；`tilt` 是最内层的固定欧拉角 xyz。
- 颜色 = `color` × `light` × `gain` × 显隐。`glow: "vocal"` 进入人声辉光通道。

### 图层排版

可选的 `layer.name` 是图层显示名称，`layer.hidden` 控制工作台与播放时的显隐，`layer.locked` 保护工作台中的图层编辑。三者随场景文件导出。

各类元素都可带一个 `layout`。`x`、`y`、`z` 是场景坐标偏移，其中正 Z 朝舞台正面的观察者。`rotationX`、`rotationY` 是按右手定则旋转的度数，`rotation` 是从正面看顺时针绕 Z 轴旋转的度数。`scale` 是等比缩放倍数，`flipX` 和 `flipY` 表示水平和垂直翻转。旋转、缩放和翻转以元素当前的动画原点为中心，音频驱动的位移和转动继续生效。

### `ribbon`（飘带）

`length` 和 `width` 是飘带的长度和宽度，`source` 指定驱动起伏与亮度的连续信号。工作台新建飘带使用 `vocals.envFast`。波形按歌曲时间采样，回到同一时间点会得到同一形状。

### `audio-shape`（音乐驱动形状）

`shape` 支持 `sparks`（环绕光点）、`crystals`（扇形晶簇）和 `waves`（推进波纹）。`source` 指定连续信号，形状还会读取歌曲时间与拍位置。节拍数据暂不可用时，动画按每秒两拍推进。工作台和播放器复用同一套 3D 几何，调色及位移使用 `color` 与 `layout`。

### `event-beams`（鼓光柱）

照 `BeamTrack`、`beamsAt` 和 `Beams.js`。

- 落点、成排、反射、密度变暗、冲击闪光和碎片由组件实现，**不展开成表达式**。文件只给参数。
- `seed` 是每件落点的种子，代替现在按顺序算的 `序号 × 3.3`，这样改变书写顺序不会改变画面。
- `refRate` 是密度变暗的参考击打率。首末时间跨度仍按所有件一起算。
- `throb: true` 打开底鼓的二阶振动。`anchor: "camera"` 跟着相机转。
- 冲击参数和 `kick` 的振动参数在 v0 用现有常数，不开放。

### `string-ring`（吉他弦环）

照 `guitarFrame` 和 `GuitarRing.js`。这是需要 6 弦 × 12 音级的向量信号的例子，v0 由组件内部读特征，**不引入向量表达式**。

- `stem` 只能是 `guitar`，必须正好 6 根弦。
- `lead: "auto"` 按歌曲的分析结果决定是否跟随主奏。
- 音级朝向与钢琴环共用 `sectorOffset`，不能各算各的。
- `visibility.while` 用 `guitar.stringMax`，与现在的显隐条件（6 根弦的最大值）相同。它是映射表里的派生信号，播放时计算，不改分析端，旧分析也能用。

### `garden`（内置件）

`part`：`mountain ball record piano saxophone lyrics`。可设置 `color`、`gain` 和 `layout`。每种最多一个。`ball` 必须与 `mountain` 同时出现。

### 场景级

- `stage`：背景、曝光、亮度曲线、辉光、初始相机，不写用现在的默认值。
- `params`：最多 32 个滑块。用户改的值存在播放器里，按场景和歌曲分开，不写回场景文件。
- **优先级**：用户对这首歌的设置 → 用户对所有歌的设置 → 场景文件 → 内置默认。现有的颜色面板和亮度面板继续有效。

## 版本

- `version` 是整数。不认识的版本直接拒绝，说明需要更新播放器，不要猜着读。
- 未知字段、未知元素、未知运算、未知信号名都拒绝，不要静默忽略。
- v0 只给内部用，可以不兼容地改。**公开发布时改名为 v1**，从那以后只能通过迁移函数升级。

## 导入和导出

- 扩展名 `.soundscape.json`。导入：选文件 → 先看大小 → `JSON.parse` → 校验 → 显示名称、作者、许可和用不到的元素 → 用户确认。
- 错误要写出位置，例如 `elements[2].light.args[0]: unknown signal "vocal.level"`。
- `name`、`author`、`license`、`description` 一律按纯文本显示（`textContent`）。
- 解析失败或运行出错时，保留原来的场景。
- 导出的是场景文件本身，不包含歌曲、路径、账号、歌单、密钥或用户的逐曲设置。
- 桌面端的文件读写走现有 preload / IPC，不给网页新开任意路径读取。

## 步骤

### 阶段 A：解释器和声乐环

1. 先看 `git status`，不要覆盖或顺手提交不是自己的改动。先读 `docs/architecture.md`。
2. 新建 `web/src/scene/`：`validate.js`、`signals.js`、`evaluate.js`。**不依赖 Electron、DOM 界面或网易云代码**，以后网站要直接用。三个文件都是纯函数，先写测试。
3. `evaluate` 在加载时把 JSON 树编译成闭包树，每帧不分配新对象。
4. 实现 `harmonic-ring`，用开关 `?scene=trio` 打开。**旧代码保留，默认仍走旧代码。**
5. 停下，给用户看对比截图和下面的验收结果。

### 阶段 B：光柱、弦环、导入导出

1. `event-beams`，再 `string-ring`。优先把现有类改成接收参数，不要复制一份。
2. `createGarden.js` 从示例文件建立三个元素；其余用 `garden` 内置件。
3. 导入 / 导出界面和中文翻译。
4. 停下，等用户决定是否把默认改成新路径。**得到同意后才删旧代码。**

## 验收

| 项 | 门槛 |
|---|---|
| 声乐环的值 | 与 `vocalFrame` 相差 ≤ 1e-6；两首精修歌全曲，亮度曲线 1 和 1.8 |
| 光柱 | `beamsAt` 的输出逐字段相差 ≤ 1e-6 |
| 弦环 | `guitarFrame` 的输出逐字段相差 ≤ 1e-6；要用有吉他轨的歌，至少一首 lead 为真 |
| 画面 | 同一时间、同一相机的新旧截图，每首 5 个时间点；先用旧对旧测出本底差异，新对旧不超过本底 |
| 拖动 | 现有 `garden-seek` 检查在新路径下通过 |
| 静音 / 独奏 | 三个元素与旧路径一致 |
| 缺失 | 快速分析、无吉他、无人声、旧分析各一首，不报错，元素按规则隐藏 |
| 性能 | 新路径每帧 CPU 增加 ≤ 0.5 ms（起始值，未实测），无每帧分配造成的持续 GC |
| 坏文件 | 每条校验规则至少一个坏例子；另有超大文件、深层嵌套、`__proto__` 键、HTML 名称 |
| 回归 | `npm run check` 和 `npm run test:e2e` 通过 |

颜色要注意：现在的常数是线性 RGB，文件是 8 位 sRGB，往返有舍入。画面比较时旧路径也用往返后的颜色，否则本底会混进舍入误差。

**停止条件：** 任何一个元素要靠“只为它加的运算”才能过，就停下来报告，不要加。这说明格式的分层不对，应该先改格式。

## 报告

写进 `DESIGN.md` 一节：格式与现状的差异、每项验收的实测数、没测的项、遇到的格式问题。没做到的直接写没做到。

## 待用户决定

1. **教授的 framework 步骤**：目前只记录到“开放成用户可以组装和调节的工具”。有具体步骤的话，编辑器流程按它来；本格式可能要补字段。署名先问教授。
2. **模板的默认许可**：建议 CC BY 4.0。代码许可另定。
3. **v1 的扩展名和格式名**：`soundscape` 若要改项目名，公开前一起改。
