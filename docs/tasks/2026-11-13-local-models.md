# 任务：本机模型可选安装，装了就优先用

> 给 coding agent。设计依据见 `DESIGN.md` 中“本机模型：可选安装，装了就优先用”一节。
> 与用户交流用中文。界面文字用英文。下面的数值都是起始值。

## 背景

- 深度层现在所有分轨和转谱都走 MVSEP（`config/default-song.json` 的 `deep.tiers`，`desktop/deep/pipeline.js`）。
  - 精简档约 12 积分：SW → DrumSep → Transkun，对唱时加男女声分离。
  - 高质量档约 24 积分：多了人声、鼓、贝斯的专用模型。
- 用户决定：本机模型做成**可选安装**；装了以后，每个能在本机跑的任务都优先用本机。
- 已有基础：`analysis/separation/separate_extra.py` 用 audio-separator 在本机跑过 SW 和 DrumSep。权重在 `~/.cache/audio-separator-models`。这台 Mac 上 SW 一首 85–100 s。

## 要做的事

### 1. 本机运行器（Python，放在 `analysis/` 下，独立的 uv 环境，不污染现有的 `analysis/.venv`）
- 一个命令行入口，例如 `local_sep.py <job> <input> <outdir>`：
  - job 是 `sw`、`drumsep` 或 `transkun`；
  - 输出的文件名和格式要和 MVSEP 下载、整理后的结果完全一致（`pipeline.js` 现在读 `mvsep/<job>/original._<tag>_...`），后面的 `detect`、`compute`、拼接检查都不用改。
- **设备：** Apple 芯片用 MPS；有 NVIDIA 显卡用 CUDA；否则用 CPU。把用的设备写进结果。
- **内存：** 长歌按段处理（复用 `analysis/chunks.py` 的分段和拼接）。分段之间顺序跑，不并行，避免内存爆掉。
- 像 `deep.py` 一样，每个阶段输出一行 JSON 进度，最后一行是 `{"done": ...}`。

### 2. 安装和卸载（主进程 + Deep 面板）
- 安装目录放在应用数据里，例如 `<应用数据>/local-models/`，包括 uv 环境和权重。
- **安装步骤：**
  1. 用 uv 建环境，装 audio-separator、torch（按平台选 MPS / CUDA / CPU 版）、transkun；
  2. 从原作者发布的地方下载 SW、DrumSep 的权重（audio-separator 自己的下载地址），Transkun 用 pip 包里自带的权重；
  3. 用一段几秒的合成音频试跑一次，确认能用。
- **Deep 面板加 “Local models” 一节：**
  - 未安装时：显示要下载的大小（按平台估算），以及每个模型的来源和许可链接；“Install” 按钮。
  - 安装中：进度、取消。
  - 已安装时：设备（MPS / CUDA / CPU）、占用空间、“Uninstall”。
  - 用 CPU 时提示 “Local separation will be slow on this computer”，并显示试跑测出的预计时间。
- **不要把权重或 torch 打进 app 安装包。**
- **开发时：** 测试可以用已有的 `~/.cache/audio-separator-models` 里的权重，不要反复下载。真实的安装流程只测一次，并告诉用户下载了多少。

### 3. 任务调度（`desktop/deep/pipeline.js`）
- 每个任务单独决定在哪跑：本机已安装、而且这个任务在本机能跑的列表里（`sw`、`drumsep`、`transkun`），就用本机；否则用 MVSEP。
- 这个列表写进配置，例如 `deep.local.jobs`；每个任务对应的本机 job 名也写在配置里。
- **没有 MVSEP 密钥时：**
  - 装了本机模型，精简档照常能跑，但不做对唱的男女声分离；“Split two singers” 按钮提示需要 MVSEP 密钥。
  - 高质量档需要密钥。
- **本机任务出错时，不自动改走 MVSEP。** 显示错误，并给按钮 “Use MVSEP for this song”：只把出错的这个任务改走 MVSEP，已经完成的结果保留。
- 本机任务和 MVSEP 任务可以同时进行。本机任务一次只跑一个。
- **积分估计：** 只算走 MVSEP 的任务。面板写清楚，例如 “Local: SW, DrumSep, Transkun · MVSEP: none · 0 credits”。

### 4. 记录
- `deep.json` 的 `mvsep` 记录里，每个任务加 `runner: "local" | "mvsep"`；本机任务另记设备和用时（分段数、每段耗时）。
- 面板的“用时 · 积分”里，本机任务显示 “local”。

## 不变的部分

- 没装本机模型时，行为和现在完全一样。
- `detect`、`compute`、自适应拆分、对唱、吉他弦环的逻辑都不变；本机结果和 MVSEP 结果对后面的流程来说一样。
- 两首精修歌曲不变。
- 密钥和边界规则不变。**不要用用户的 MVSEP 密钥做测试**，MVSEP 部分继续用模拟服务。
- 所有现有测试通过。

## 验收

1. **单元测试：**
   - 调度：没装 / 装了 × 精简 / 高质量 × 有密钥 / 无密钥 × 对唱 / 非对唱，每种组合下每个任务走哪边、积分估计是否正确；
   - 本机出错后，“Use MVSEP for this song” 只重跑出错的任务；
   - 本机输出的文件名、格式和 MVSEP 整理后的一致。
2. **本机实测（这台 Mac，不花积分）：** 用两首精修歌曲的原曲，本机跑完整的精简档（SW → detect → DrumSep → Transkun → compute）。记录：
   - 每个任务的耗时、设备、内存峰值；
   - 总时间，和现在 MVSEP 精简档的总时间对比。
3. **质量对比：** 两首精修歌曲都有 MVSEP 的结果。把本机 SW 和 MVSEP SW 的各轨对比（相对音量、`detect` 的判断是否一致）；本机 Transkun 和 MVSEP Transkun 的音符对比（F1）。列成表格给用户。
4. **安装流程：** 在一个新的应用数据目录里完整走一遍安装、试跑、卸载。记录下载量和最终占用空间。
5. 更新 `DESIGN.md` 的实际数值，包括 Transkun 权重的实际大小。在 `docs/ai-usage-log.md` 里记录：用户决定本机模型可选安装、装了优先用；AI 负责实现和测试。

做完后**停下来，等用户看结果**。
