# 实验：Mega 53-stem 能否加入管弦乐分轨，而且不让其他轨倒退

脚本：`mega53.py`。输出：`songs/<id>/diagnostics/mega53-eval/`（不进仓库）。

## 对照组
- **A 基线**：现在的 SW 六轨。
- **B 全换**：用 Mega 的轨代替 SW。
- **C 只拆 other**：人声、贝斯、鼓、吉他、钢琴照用 SW；Mega 的弦乐、铜管、木管只当软掩码，把 SW 的 `other` 拆开，剩下的仍是 `other`。
  前五轨逐样本不变，拆出的几轨加起来等于原来的 `other`。

## 第 0 步（已做，2026-11-23）：MVSEP 云端 Mega（mt_162）的旧输出
参考是 MVSEP 专用模型，**不是真值**，分数是“和专用模型有多一致”（SI-SDR，dB）。鼓和贝斯的专用模型里含 BS Roformer SW，所以偏向 A。

| | 歌 | A | B | C |
|---|---|---|---|---|
| 人声 | Love Never Felt So Good | 19.05 | 16.74 | 同 A |
| 贝斯 | 〃 | 21.69 | 17.56 | 同 A |
| 鼓 | 〃 | 25.95 | 14.31 | 同 A |
| 铜管 | 〃 | −1.17（整条 other） | 9.66 | 9.02 |
| 弦乐 | 〃 | −1.22（整条 other） | 1.89 | 0.69 |
| 人声 | Stop This Flame | 21.97 | 20.59 | 同 A |
| 贝斯 | 〃 | 20.49 | 17.18 | 同 A |
| 鼓 | 〃 | 19.41 | 11.36 | 同 A |

各轨之和与原曲的误差（相对原曲）：A 和 C 为 −33.0 / −31.9 dB；B 的核心轨为 −13.9 / −11.5 dB。
公开权重是第一版，和云端版本不同，要另测。

## 第 1 步：速度和内存（架构已测，随机权重）
`bench`：M5 Pro，MPS，20 s 一块约 5.7 s；4 分钟的歌估计 137 s；MPS 占用 17.9 GB。真权重跑完后以 `run.json` 为准。

## 第 2 步：公开权重跑两首歌
    cd analysis/separation
    uv run python ../experiments/mega53/mega53.py run --ckpt <ckpt> ../../songs/love-never-felt-so-good/original.flac <out>
    uv run python ../experiments/mega53/mega53.py eval love-never-felt-so-good --mega <out> --tag local-v1

## 第 3 步：有真值的注入测试（决定性）
把已知的独奏（萨克斯、弦乐、铜管，另加“没有独奏”的对照）按 −12 / −6 / 0 dB 混进 3 首没有该乐器的歌：
`inject` 造混音 → 分别跑 SW 和 Mega → `score` 比较。
- 独奏找回多少：Mega 轨、C 的轨、SW 的 other 各自的 SI-SDR。
- 萨克斯漏进 SW 人声多少：SW 人声（有独奏）减 SW 人声（无独奏）的能量。
- 误检：对照组里该轨的电平和出现时间（用 `routing.measure` 的门槛）。

## 第 4 步：盲听
每首取 15 s × 3 段（弱、强、与人声重叠），A / B / C 打乱，听漏音、断续、音色。

## 通过标准（起始值）
1. 前五轨与 SW 逐样本相同（C 的设计保证），总和误差不比 A 差。
2. 注入 −6 dB：SI-SDR ≥ 6 dB，且比整条 `other` 高 ≥ 6 dB；按乐器族分别判。
3. 对照组误检 0 次；真有的漏检 ≤ 1/10。
4. 4 分钟的歌 ≤ 4 分钟，峰值内存 ≤ 20 GB。
弦乐可以不过，铜管 / 萨克斯单独上线。
