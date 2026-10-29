# 任务：迁移到 WebGPU，并用 MLS-MPM 三维液体承载粒子团

> 给 coding agent。先读 `DESIGN.md` 中的“渲染架构：WebGPU + MLS-MPM 三维液体”一节，那里是设计依据。
> 与用户交流用中文。重要的视觉取舍先给选项和推荐，由用户决定。

## 背景

- 用户决定把整体架构从 WebGL2 换成 WebGPU，让粒子团成为一个真正的三维液体。
- 用户比较过两种流体后，**选定 MLS-MPM 液体粒子**，不选烟雾式网格流体。原因是更喜欢它有重量、会流淌的液体感。
- 起点是 three.js 官方例子 `examples/webgpu_compute_particles_fluid.html`，项目里装的 three 0.186.1 已包含它依赖的 TSL 和计算 API。
  - 64³ 网格，最多 131072 个粒子。
  - 在用户的 M5 Pro 上，3.3 万个粒子时约 180 fps。
  - 外力（重力、鼠标力）在 G2P 阶段按粒子加到速度上，我们的“回家弹簧”和音乐外力也加在这里。
- 中期检查是 **2026-11-09**。迁移期间必须保证 **WebGL2 版本随时可以演示**，作为中期检查的后备。

## 现有代码哪些要改、哪些不动

| 文件 | 处理 |
|---|---|
| `src/audio/StemPlayer.js` | 不动 |
| `src/data/*`（FeatureSampler、EventTrack、BeatGrid、PianoTrack） | 不动 |
| `src/sim/frameState.js` | 不动。它是由 t 计算所有 uniform 值的纯函数，WebGPU 版继续使用 |
| `src/sim/layout.js`、`src/sim/params.js` | 基本不动，必要时增加 MPM 参数 |
| `src/ui/*` | 不动，HUD 的数据来源不变 |
| `src/render/Scene.js` | 重写：`WebGLRenderer` + `EffectComposer` + `UnrealBloomPass` 换成 `WebGPURenderer` + TSL 后期处理（bloom 节点） |
| `src/sim/ParticleSim.js`、`src/sim/glsl.js` | 重写：GPUComputationRenderer + GLSL 换成 TSL 计算着色器和 MPM。`glsl.js` 里的 `home(t)`、事件包络、钢琴圆盘、卷曲噪声等函数要逐个移植成 TSL `Fn` |
| `src/render/ParticleView.js` | 重写：`ShaderMaterial` 换成节点材质（如 `SpriteNodeMaterial`），从 storage buffer 读取位置 |
| `src/render/DrumDots.js` | 只把材质改成节点材质，逻辑不变 |
| `test/*.test.js` | 单元测试应该不受影响，必须全部通过 |
| `test/e2e.mjs` | GPU 读回要改成 WebGPU 的方式（如 `renderer.getArrayBufferAsync`）。Playwright 的 Chromium 要确认能启用 WebGPU（可能需要有头模式或启动参数） |

注意：MPM 用到了计算着色器和存储缓冲上的原子操作，**WebGPURenderer 的 WebGL2 后备后端跑不了它**。所以没有自动降级，演示时必须用支持 WebGPU 的浏览器（Chrome、Edge，或 Safari 26 以上），并且照常准备录屏作为后备。

## 步骤

每一步完成后都向用户汇报，**第 1 步完成后必须停下，等用户看过效果再继续。**

### 第 0 步：保存 WebGL2 基线
- 仓库目前还没有任何提交。**先问用户**是否同意提交当前的 WebGL2 版本，并打上标签 `webgl2-baseline`。
- 迁移在新分支上做，例如 `webgpu-mpm`。

### 第 1 步：独立的 MPM 探索页面
- 新建 `web/sandbox/mpm.html`，不依赖主程序，先把官方例子移植过来，然后：
  - 去掉重力；
  - 加入回家弹簧 `F = k·(home − x) − c·v`，home 先用一个静态的洋葱布局（五个声部，每个声部一种颜色）；
  - 加几个按键手动触发：kick 球壳冲击、snare 局部冲击、绕中心轴旋转；
  - 用 lil-gui 或 three 的 inspector 调 k、c、黏度、刚度和冲击强度。
- 测试粒子数 32k、64k、131k、262k，以及每帧 1、2、4 个子步时的帧率，整理成表格汇报。
- **验收：**
  - 选定的粒子数下稳定 ≥ 60 fps；
  - 强冲击下不发散；
  - 交给用户一段录屏或截图。
- **停下，让用户决定：** 液体感是否满意、粒子数、每个声部的“液态程度”。

### 第 2 步：渲染器迁移，效果与 WebGL2 版一致
- 主程序换成 `WebGPURenderer`，暂时保留原来的 `offset` 弹簧-阻尼模拟（用 TSL 计算着色器重写），只是换个平台。
- **验收：**
  - 同一时间点，新旧版本的截图在视觉上一致；
  - 单元测试全部通过；
  - e2e 的暂停和跳转检查通过。

### 第 3 步：用 MPM 替换 offset 模拟
- `home(t)` 用 TSL 计算，所有 uniform 仍由 `frameState.js` 提供。
- 每个声部有自己的 k 和 c。音乐外力（kick、snare、钢琴音符、贝斯旋转、人声切向流、镲片扰动）都做成**持续数帧的平滑力**，并且限幅。映射关系见 DESIGN.md 中的表。
- 黏度跟随钢琴延音踏板（数据在 `piano_notes.json` 和转写特征里）。
- **验收：** Stop This Flame 的 0:00–1:00 片段完整播放无发散、≥ 60 fps，并把录屏交给用户。

### 第 4 步：暂停、跳转和同步
- 暂停时停止推进。跳转时把粒子重置到 `home(t − 3 s)`，快速补算约 180 步，配合淡入淡出。如果补算太慢，再加每 5 秒一份的快照。
- **验收（对应 proposal 的 Requirement 1 和 5）：**
  - 3 次暂停和恢复、3 次跳转，画面都正确；
  - 鼓点视觉响应仍 ≤ 100 ms（鼓点圆点由 t 直接计算，不受 MPM 影响），用 `analysis/sync_check.py` 复查。

### 之后（每次开始前先问用户）
- 调制矩阵：所有“音乐特征 → 液体参数”的映射都放进配置，并配滑块实时调整。
- 屏幕空间液体渲染，作为第二种画面风格，参考 WebGPU-Ocean。
- 编排表控制段落：主歌、副歌的刚度和黏度，以及短暂打开重力等编排手段。

## 风险和注意事项

- **数值稳定：** MPM 在时间步过长或外力过大时会发散。开发时一直显示最大速度和发散检测，一旦出问题就自动重置。
- **TSL：** 循环、原子操作和结构体的写法都以官方例子为准。遇到报错先缩小到最小例子再排查。
- **性能：** P2G 阶段的原子操作是瓶颈，粒子数翻倍，开销大约也翻倍。目标帧率以 Retina 全屏为准，必要时降低内部渲染分辨率。
- **许可：** three.js 和 WebGPU-Ocean 都是 MIT 许可，可以参考和改写，在代码注释里注明来源。MineRadio 是 GPL，仍然不要复制它的代码。
- **记录：** 每一步都在 `docs/ai-usage-log.md` 里简要记录：AI 做了什么，用户决定了什么。

## 参考

- three.js 官方 MLS-MPM 例子：https://threejs.org/examples/webgpu_compute_particles_fluid.html
  - 源码：`examples/webgpu_compute_particles_fluid.html`，三个内核 `p2g1Kernel`、`p2g2Kernel`、`updateGridKernel`，以及 G2P 阶段
- WebGPU-Ocean（MIT，MLS-MPM 加屏幕空间液体渲染）：https://github.com/matsuoka-601/WebGPU-Ocean
- three.js 其他 WebGPU 例子：`webgpu_compute_texture_3d`、`webgpu_compute_particles`，以及后期处理的 bloom 节点
