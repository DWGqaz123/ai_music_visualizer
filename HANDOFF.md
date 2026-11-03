# Soundscape — Coding Agent Handoff

> **历史文档**：这是项目开始时的交接说明，描述的是最初的方案（Demucs 分轨、粒子“洋葱”等）。之后的设计变化（MVSEP 分轨、悬浮花园、同页换歌等）和当前的代码结构以 [DESIGN.md](DESIGN.md) 和 [README.md](README.md) 为准。

> 写给接手开发的 coding agent。你没有看过之前的讨论，这份文档就是全部背景。
> 与用户交流请用**中文**；代码、标识符和提交信息用英文。

---

## 0. 一句话

做一个**只针对两首歌、效果超过 MineRadio** 的网页音乐可视化。具体做法：
- 离线用 AI 分轨，再做 DSP 特征提取；
- 网页上用 Three.js（WebGL2）把所有粒子组织成一个“洋葱分层”的粒子体；
- 每个声部驱动一层，并且可以进入“探索模式”，独奏或静音某个声部。

这是 CMU 15-322《Intro to Computer Music》（ICM）的期末项目，纯学术用途。

## 1. 必读文件

| 文件 | 内容 |
|---|---|
| `DESIGN.md` | **设计的唯一依据**。已确定的决定和待定项都在这里。改设计前先和用户确认，确认后同步更新这个文件。 |
| `ICM - Proposal - Final Project.md` | 提交给老师的 proposal，包含验收要求（Requirements 1–6）。 |
| `docs/research/stop-this-flame-mix-chroma.png` | 整首混音的 chroma 和 RMS 图（还没分轨）。 |
| `docs/research/mix_overview.py` | 生成上图的脚本，用 librosa。 |
| 课程草案（只读，在 Obsidian 库中） | `~/Library/Mobile Documents/iCloud~md~obsidian/Documents/Winston's Obsidian/Courses/Intro To Computer Music/Final/ICM - Final Project Draft.md`，详细写了 ICM 知识点与实现方式的对应（见第 7 节）。 |

## 2. 项目现状

- 项目根目录：`~/CMUCourses/Intro to Computer Music/AI Music Visualizer/`
  - 只有 proposal、`DESIGN.md`、`HANDOFF.md`、`docs/research/`，**还没有代码**。
  - 不是 git 仓库。建议执行 `git init`，但要先问用户。
  - 以前曾有 `analysis/`、`web/` 的空脚手架，已被用户删除，从零开始搭即可。
- 机器：macOS，Apple Silicon。已有 `uv`、`ffmpeg`/`ffprobe`、Node/npm。全局 Python 里**没有** librosa，请用 uv 管理环境。
- 歌曲 1：Celeste《Stop This Flame》
  - 位置：项目根目录的 `01 Stop This Flame.flac`（另有一份原件在 `~/Downloads/Celeste - Stop This Flame/`）
  - 格式：FLAC，24-bit，44.1 kHz，立体声，209.4 s
  - 用户自己提供的正版文件。建好目录结构后，移到 `songs/stop-this-flame/original.flac`。
  - **音频和分轨文件不要提交到任何公开仓库**，`songs/` 应加入 `.gitignore`。
- 歌曲 2：待定。
- Proposal 写的是三首歌，现在改为两首，需要用户和老师确认。代码要按“歌曲数量可配置”来写。

## 3. 关键时间点

- 今天：2026-10-28
- **中期检查：2026-11-09**。proposal 原本承诺这时完成 Stage 1–2：单曲可视化，播放、暂停、跳转，四个以上视觉层，以及多首歌切换。
- 现实目标：11/9 前至少让 Stop This Flame 达到 Requirement 1（见第 8 节）。第二首歌能接入更好。

## 4. 已确定的设计（详见 DESIGN.md）

1. **视觉方向 C：** 一个 GPGPU 粒子体，约 512² 个粒子。每个粒子属于一个声部，属性有 `stemId`、`seed`、`homeUV`、`size`。
2. **洋葱分层：**

   | 声部 | 粒子占比 | 形态 |
   |---|---|---|
   | bass | 20% | 中心致密核 |
   | piano | 20% | 水平圆盘，像土星环 |
   | vocals | 20% | 倾斜摆动的光带 |
   | drums | 12% | 壳面上的火花 |
   | other | 28% | 外层星尘晕 |

3. **声部按歌曲的乐器来定，不固定四轨；钢琴轨必须有。** 分轨用 Demucs 的 `htdemucs_6s`（drums / bass / vocals / guitar / piano / other）。Stop This Flame 暂定用五轨：drums、bass、piano、vocals、other。guitar 轨听过后再决定合并到 other 还是丢弃。
4. **模拟模型：** `pos = home(stemId, t) + offset`
   - `home(t)` 在 shader 中由时间 t 确定性计算，暂停和跳转都正确。
   - `offset` 是弹簧-阻尼扰动：`offset'' = F(t) − k·offset − c·offset'`，k 和 c 按声部设置，跳转时清零。
5. **各声部的力**（公式见 DESIGN.md）：
   - **drums：** 低频事件产生球壳冲击波，高频事件产生火花闪光。事件包络快起约 8 ms，衰减 τ≈250 ms。每帧把最近 8 个事件作为 uniform 传入，按 t 计算效果，**不靠触发**。
   - **bass：** 卷曲噪声流场，加上 AM 呼吸 `A₀(1+m·env)`。音高（pyin）映射到核心高度或色相。
   - **vocals：** AS 轮廓 `r(θ)=R₀+Σaₖsin(kθ+φₖ)`，aₖ 来自人声频谱各频段。音高控制倾斜；门限带回差。
   - **other：** FM 公转 `φ(t)=∫2π(f₀+Δf·centroid)dt`，**相位在离线阶段累加好，存成数组**。
   - **piano（提议 v2，待验证）：** 12 扇区按五度圈排列；调性方向 = 五度圈 chroma 的 DFT k=1 系数（`arg` 驱动旋转，`|T|` 驱动清晰度）；按音区拆成 2–3 层同心环；起音时产生沿环的琴槌脉冲，τ≈600 ms。
6. **耦合矩阵** `W[力][粒子群]`（N×N）让各层成为一个整体。探索模式时 W 过渡到单位矩阵，粒子群散成 N 个星座。选中的声部亮度为 1，其余约 0.15，音频增益用 60 ms 交叉淡化。
7. **编排表（cue sheet）：** 每个段落指定主角声部、镜头和调色板。人工编排、自动特征、半自动结构三类数据分开保存，报告里要能区分。
8. **渲染器：** WebGL2 + Three.js 的 `GPUComputationRenderer`（npm 上 three 最新版是 0.186.1，请锁定一个确切版本）。粒子用点精灵、叠加混合，加 bloom。
9. **不进 V1：** 歌词成字，任意歌曲上传，实时分轨。
10. **要做：** 贝斯和人声的音高跟踪。

## 5. 已知的音乐事实（Stop This Flame，基于混音，未分轨）

- 速度约 117.5 BPM（librosa beat_track，拍间隔中位数 0.511 s），394 拍。可能存在倍速或半速误判，正式分析用 beat_this。
- 调中心在 E♭ 附近：B♭（1.00）> E♭（0.78）> A♭（0.60）> B（0.47）≈ C♯/A。大小调不明确，偏小调色彩。
- 和声大部分时间在 **B♭ ↔ E♭ 之间每隔几秒摆动**，这是钢琴层改用五度圈的原因。
- 逐拍 chroma 很不稳定（394 拍中 311 拍的最强三音级组合在变），**必须平滑或做节拍同步聚合**。
- 能量走向（RMS，粗略）：
  - 0:00–0:09 前奏，约 −21 dB
  - 0:09 乐队进入
  - 约 0:49 第一次副歌，约 −9 dB
  - 约 1:22 回落
  - 1:44 第二次副歌
  - 2:17–2:35 间奏或桥段
  - 2:52–3:25 最后一次副歌
  - 3:25 尾奏
- 风险：钢琴低音可能漏进 bass 轨。分轨后先检查 bass 轨，再决定 bass 音高跟踪的置信度阈值和频段限制。

## 6. 建议的架构

```
AI Music Visualizer/
  analysis/            # uv 项目，Python 3.11–3.12
    separate.py        # htdemucs_6s → songs/<id>/stems/*.wav（同时生成 residual 轨，见下）
    features.py        # 逐声部特征 → .f32 二进制文件 + manifest.json
    events.py          # 起音事件、节拍和强拍（beat_this）
    report.py          # 画出各声部特征曲线，用于检查和写报告
  songs/<id>/          # 不提交：original.flac、stems/、features/
  config/<id>.json     # 每首歌的声部列表、层角色、视觉参数、编排表（可以提交）
  web/                 # Vite + three（锁定版本）
    src/audio/         # Clock、StemPlayer
    src/data/          # FeatureSampler、EventTrack、CueTimeline
    src/sim/           # GPGPU 着色器：home(t)、各种力、弹簧-阻尼
    src/render/        # 粒子渲染、bloom、相机
    src/ui/            # 控制栏、调试 HUD
  docs/
```

### 离线流程
1. **分轨：** `htdemucs_6s` 分出全曲各轨，输出 44.1 kHz WAV。
   - 再算一条 `residual = original − Σ stems`，作为隐藏轨。欣赏模式下所有轨加起来就和原曲**完全一致**，探索模式下 residual 跟随“全曲”状态。
   - 如果 6s 的人声不理想，可以用 `python-audio-separator` 的 RoFormer 模型单独替换人声轨。
2. **特征：** 统一用 44.1 kHz，hop = 512（约 11.61 ms）。每个声部至少输出：
   - RMS → dB → 按声部配置的 [floor, ceil] 映射到 0–1，再分别用快、慢一阶递归平滑（`a = exp(−Δt/τ)`，可以把上升和下降的 τ 分开设置）
   - STFT 低、中、高频段能量
   - 频谱重心（低电平时冻结）
   - 起音事件 `{t, strength, low, high}`：用频谱通量加局部阈值，并设最短间隔
   - bass 和 vocals：pyin 音高，加上置信度
   - piano：CQT → 按音区折叠成 chroma → 五度圈 DFT k=1，得到复数序列（角度和模长）
   - other：累加好的 FM 相位数组
   - 全曲：beat_this 得到节拍和强拍。段落先用人工编排表（all-in-one 可选，但它依赖较旧，可能装不上）
3. **输出：** `manifest.json` 记录采样率、hop、帧数、各通道名和归一化参数；数据存成连续的 Float32 二进制文件，前端用 `fetch` 加 `Float32Array` 读取。**所有参数都要写进 manifest**，以保证可复现（proposal 的 Requirement 6）。

### 前端要点
- **主时钟：** `t = ctx.currentTime − startCtxTime + startOffset`，并减去 `outputLatency`（拿不到时用 `baseLatency`）做补偿。所有视觉都只读取这个 t。
- **StemPlayer：** 每个声部一个 `AudioBufferSourceNode → GainNode`，同时 `start(when, offset)`。暂停或跳转就停掉全部，再从新 offset 重建。
  - 内存注意：五轨加 residual 的立体声 float 解码后约 450 MB。可以考虑只加载演示片段，或者把分轨转成单声道。先测一下再定。
- **FeatureSampler：** 按 t 在帧之间做线性插值。EventTrack 负责找出 t 之前最近的 K 个事件。
- **GPGPU：** 用一张 position/offset 纹理和一张 velocity 纹理。home(t) 写在模拟着色器里。跳转时把 offset 和 velocity 清零。
- **调试 HUD**（强烈建议第一天就做）：显示当前 t、各声部包络曲线和播放头、最近的事件、FPS。之后的检查和报告录屏都依赖它。

## 7. 课程知识（报告必须说明，代码里也要能对应上）

- **包络（4.3）：** 鼓和钢琴的事件包络；从音频测得的包络和为视觉设计的包络要区分开。
- **dB（7.4）：** `level_db = 20·log10(max(rms, ε))`，按声部设置映射范围，加静音门限。
- **采样和重采样（7.1、7.5）：** 时间戳约定、采样率转换，控制信号降采样前先抑制过快的变化。
- **FFT、加窗、STFT（8.5、10.2、10.4）：** 频段能量、频谱重心、频谱通量、chroma 和五度圈 DFT。
- **一阶递归滤波（9.6）：** `y[m] = a·y[m−1] + (1−a)·u[m]`，`a = exp(−Δt/τ)`。
- **AS、AM、FM 视觉振荡器**（proposal 第 5 步）：分别对应人声轮廓、贝斯呼吸、伴奏公转。
- **弹簧-阻尼**可以类比二阶共振系统和冲激响应。

## 8. 第一个里程碑：M1 = 贝斯核心 + 鼓冲击波

范围（用户已同意）：完整的离线流程（五轨都分出来，特征都算出来），但**网页上只渲染 bass 核心和 drums 冲击波两层**，用来验证弹簧-阻尼模型和跳转。

验收标准（对应 proposal 的 Requirement 1 和 5）：
1. 可以播放 Stop This Flame，至少覆盖一段 60 s 的片段；有播放、暂停和进度跳转。片段起止时间请和用户商量；能量图显示 0:40–1:40 包含第一次副歌。
2. 连续做 3 次暂停和恢复、3 次跳转，画面都回到正确状态：没有残留的冲击波，贝斯呼吸相位正确。
3. 片段内人工标出 5 个鼓点，屏幕录制（同时录下音频）中视觉响应在 **100 ms 以内**。跳转后也要做这个检查。
4. 用调试 HUD 截图或录屏，展示鼓轨的包络和事件与画面一一对应。
5. 分轨之后，向用户汇报每条轨的听感（特别是 bass 轨里有没有钢琴，guitar 轨有没有用），并在钢琴轨上重新画 chroma 图，验证或修正钢琴层 v2。

之后的顺序（每一步开始前都先和用户确认）：
- M2：钢琴层（五度圈圆盘）和人声光带
- M3：other 星尘、耦合矩阵、编排表和镜头
- M4：第二首歌
- M5：控制栏（配色、强度、密度，以及恢复默认）
- M6：探索模式（散成星座、独奏、静音）
- M7：录屏、README、报告素材

## 9. 和用户协作的方式

- 用户想**边开发边探索、不断尝试创新**，重要的视觉和设计取舍要先摆出选项，给出推荐，再让用户决定。纯工程细节可以直接做。
- 用户自己做设计决定，你负责实现并解释清楚。课程要求记录 AI 的贡献，请维护 `docs/ai-usage-log.md`，简要记录每个阶段 AI 写了什么、用户决定了什么。
- 确定的设计要同步写进 `DESIGN.md`。
- 用户 macOS 上的 Python 环境来自 miniforge；不要往全局装包，用 `uv`。

## 10. 参考资料

- **MineRadio**：https://github.com/XxHuberrr/Mineradio（Electron + Three.js）
  - 值得看的文件：
    - `public/js/modules/03-beat/01-audio-beat-analysis.js`：用 4 个带通滤波器（38–155、130–420、420–2600、1800–9000 Hz）近似声部，再用启发式规则找节拍
    - `public/js/modules/01-scene/02-beat-camera-runtime.js`：节拍驱动的镜头冲击和抖动
  - **它是 GPL-3.0 许可，只借鉴思路，不要复制代码。**
  - 我们的差异化在于：真实分轨、离线的精确事件、按段落编排、探索模式。
- **工具：**
  - [demucs](https://github.com/facebookresearch/demucs)（`htdemucs_6s`）
  - [python-audio-separator](https://github.com/nomadkaraoke/python-audio-separator)（RoFormer 人声）
  - [beat_this](https://github.com/CPJKU/beat_this)（节拍和强拍）
  - [all-in-one](https://github.com/mir-aidj/all-in-one)（段落分析，可选，依赖较旧）
  - librosa（STFT、CQT、chroma、pyin）
  - [whisperX](https://github.com/m-bain/whisperX) 或 [stable-ts](https://github.com/jianfch/stable-ts)（逐字歌词，V1 不需要）
- **视觉参考：**
  - [Codrops 音频响应粒子教程](https://tympanus.net/codrops/2023/12/19/creating-audio-reactive-visuals-with-dynamic-particles-in-three-js/)
  - Three.js 官方例子 `webgl_gpgpu_birds` 和 `webgl_gpgpu_protoplanet`（GPUComputationRenderer 的用法）
  - [butterchurn](https://github.com/jberg/butterchurn)（后期反馈效果）
- **调性质心：** Harte, Sandler & Gasser (2006), *Detecting Harmonic Change in Musical Audio*。五度圈 chroma 的 DFT 思路来自这里。
- **课程：** 作业说明 https://www.cs.cmu.edu/~15322/course/assignments/622-final.html ，教材 https://www.cs.cmu.edu/~15322/book/

## 11. 未决问题（遇到时问用户）

1. 第二首歌是哪首？
2. 60 s 演示片段的起止时间。
3. guitar 轨保留、合并还是丢弃？
4. 钢琴层 v2 在钢琴轨上是否成立？
5. 配色：每个声部的色相大类（两首歌共用），以及每首歌的调色板。
6. 是否 `git init`，代码托管在哪里（注意音频不能公开）。
