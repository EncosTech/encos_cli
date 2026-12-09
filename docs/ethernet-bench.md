# TSN 门控与 PIN 八时间戳：改动摘要与 emcli 命令速查

## 一、改动摘要

CLI 和 Driver 的发布版本由各自主分支维护。网关应用沿用 1.1.0，默认 OTA 镜像编号为 12。

**CLI 安装说明。** 八时间戳 Bench 需要带有 `SetPinSampleCallback` 的 Driver。编译 CLI 和运行 Bench 都要使用配套 TSN 源码构建的 Driver。默认安装是否支持采样，取决于锁定的 Driver 制品是否包含这个接口。

个人仓库缺少读取公司私有构建镜像的凭据。正式发布时，由维护者在有权限的环境中生成配套 Driver 安装包，再用实际制品更新 CLI 的依赖锁和 Linux 包校验值，并验证全新安装。

**motor_cli · 分开查看查询时延和单帧传输耗时。** `emcli bench` 先显示位置查询时延，再显示有效次数、丢失率等查询结果。开启 PIN 采样后，可按每档控制周期查看同一条 CAN 命令及其反馈的七段耗时和端到端总耗时。命令行和 Motor Studio 使用相同的分位数算法。门控与采样可以单独使用。在 Motor Studio 进入带采样或门控设置的 Bench，以及退出后恢复会话时，每条 CAN 总线从第一条配置命令起就使用自己的位速率和采样点，包括本轮未选中的总线。

**motor_driver · 在主机网口设置门控并关联采样记录。** Linux Ethernet 驱动直接安装目标门表并回读核对。安装或回读失败时，驱动清理本次会话创建且仍由它管理的门表、过滤器和虚拟网口，保留原有配置和其他程序后续的修改。电机记录继续经 AF_XDP 发送，背景流量按门表发送。

一个 Ethernet 适配器会话独占一个物理网口，可管理多台网关。开启 PIN 采样时，驱动检查网卡的硬件收发时间戳和 PTP 硬件时钟（PHC），管理或复用 gPTP 对时，并按网关分别选择 CAN 记录。只有本次会话的所有网关都确认支持 EMR2，驱动才开始写入 CAN 配置。任意一台未能确认时，Bench 报错，各网关原有的 CAN 参数保留。

**Ethercat_8CAN · 记录被选中 CAN 单帧的发送完成时刻。** 网关从下行 EMR2 记录识别采样请求，记录 PIN 口收到以太网帧、指定 CAN 帧发至帧尾、取出 CAN 反馈和打包上行反馈的时间。时间戳随对应反馈返回。驱动补齐主机侧时刻后，向 Bench 提供完整的八时间戳样本。

## 二、emcli 命令与参数速查

以下以 `Ethernet:enp3s0:249:0:1` 为例。各段依次为适配器类型、主机网口、网关从站号、CAN 总线号和电机 ID。使用时替换为实际地址。Linux 主机门控要求命令涉及的目标均为 Ethernet。PIN 采样还要求当前网卡提供硬件收发时间戳和 PHC，网关支持 EMR2；驱动能力不足时，Bench 会报告网口、当前驱动及缺项。

### 命令入口

| 命令 | 用途 | 可用的门控与采样选项 |
|---|---|---|
| `emcli bench <目标> [参数]` | 在周期性 PVT 控制负载下，查询电机位置并统计时延 | 五项门控参数、`--pin-sample-every` |
| `emcli stress <目标> [参数]` | 周期发送控制命令，按适配器、总线、电机查看收发和丢失情况；Ctrl+C 输出最终报告 | 五项门控参数 |
| `emcli control <模式> <目标> <控制值...> [参数]` | 按指定模式控制电机；控制值顺序见 `emcli control --help` | 五项门控参数 |
| `emcli play <轨迹.csv> [参数]` | 在 CSV 指定的电机上播放轨迹 | 实际播放时可用五项门控参数；`--dry-run` 为离线预览 |
| `emcli tui Ethernet:<网口>` | 打开 Motor Studio。在 Batch 视图勾选一台电机后进入 Bench，也可从总线面板进入 | `PIN sampling` 默认未选，勾选后每 100 条采一条。`TSN gate` 的 `No gate request`、`On`、`Explicit off` 分别对应省略、`--tsn on`、`--tsn off`；选 On 后可编辑四个门表参数 |

### 门控和 PIN 采样

| 参数 | 取值与单位 | 默认值 | 作用 |
|---|---|---|---|
| `--tsn` | `on`、`off` | 省略时不请求门控 | `on` 安装并核验本机网口门表；`off` 要求确认门控处于关闭状态。已有门表被占用、存在外部门表或状态不可读时会报错，外部门表保留 |
| `--tsn-period-us` | 整数 1–1,000,000 µs | 1000 | 门表重复周期 |
| `--tsn-window-percent` | 0.01–99.99%，最多两位小数 | 55 | 电机保护窗口占周期的比例。填 `55` 表示 55% |
| `--tsn-guard-us` | 整数 0–1,000,000 µs | 50 | 背景流量的门在保护窗开始前提前关闭的时间 |
| `--tsn-phase-us` | `auto`，或 0 至周期减 1 的整数 µs | `auto` | 保护窗在周期内的起点。当前实现自动建表时取 0 µs；实际值见门表回读 |
| `--pin-sample-every` | 整数 0–4,294,967,295 | 0 | 仅用于 Bench。0 关闭；正整数 N 表示每个网关每 N 条成功进入发送队列的物理 CAN 记录选一条。一个 CAN FD 聚合帧计一条 |

四个门表数值参数须配合 `--tsn on`。保护窗时长与提前关闭时间之和须小于周期，以便背景流量有可发送的时段。应用的控制周期和门表周期可分别设定。适配器会话结束时会释放本次安装的门表。

| 参数 | 本版支持情况 | 替代用法 |
|---|---|---|
| `stress --measure-pin-latency` | 已移除。此开关原用于统计 PC 提交到网关 PIN 接收的时延 | 使用 `bench --pin-sample-every N`。其中 T2 → T3 从 PC 首次完成下行打包开始计时，起点与旧指标不同 |
| `--pin-rx` | 已移除。原取值 `on`、`off` 用于请求或关闭网关 PIN 接收报告 | 使用 `bench --pin-sample-every N` 开启记录级采样，填 `0` 或省略即可关闭 |

### 查询节拍、压测节拍与输出

| 参数 | 取值与默认值 | 作用 |
|---|---|---|
| `bench --periods` | 逗号分隔的正整数毫秒，默认 `10,5,3,2,1` | 依次施加各档控制周期，每档单独汇总 |
| `bench --attempts` | 正整数，默认 500 | 每档发起的位置查询次数 |
| `bench --warmup-ms` | 非负整数毫秒，默认 200 | 每档开始查询前的预热时间 |
| `bench --sample-jitter-us` | 非负整数微秒，默认 1000 | 在查询间隔的 5 ms 基础上附加 0 至指定上限的随机等待 |
| `bench --min-packet-threshold` | 查询次数，默认 50 | 本档实际尝试次数达到该值时，按丢失比例判定；低于该值时按丢失次数判定 |
| `bench --max-drop-count-before-threshold` | 丢失次数，默认 5 | 低于次数阈值时，丢失数超过此值触发 `loss limit` |
| `bench --max-drop-rate-after-threshold` | 比例，默认 0.1（10%） | 达到次数阈值后，丢失比例超过此值触发 `loss limit` |
| `stress --loop-period-ms` | 正整数毫秒，默认 1 | 每隔多久发送一轮控制命令 |
| `stress --warmup-delay-ms`、`--drain-delay-ms` | 非负整数毫秒，分别默认 100、200 | 开始发送前的等待、停止发送后等待在途反馈的时间 |
| `--bitrate`、`--dbitrate` | 正整数 bit/s，省略时沿用适配器配置 | 分别设置 CAN 仲裁段、CAN FD 数据段速率 |
| `--sample-point`、`--dsample-point` | (0, 1] 的比例，省略时沿用适配器配置 | 对应两段的采样点，例如 75% 填 `0.75` |
| `--plugin-path` | 插件目录，默认使用运行环境或安装配置 | 选择本次加载的适配器插件 |
| `--json` | 开关，默认文本 | 输出结构化结果。Bench 每档输出一条 sample，最后输出 result；诊断写入 stderr |
| `-h`、`--help`；`-v`、`--version` | 开关 | 查看命令帮助或当前 emcli 版本 |

## 三、日志输出的字段含义

### 普通 Bench 双表

两张表都以 `Period ms` 标识本档控制周期。第一张 `Position query latency (µs)` 统计成功的位置查询，从 PC 发起调用到调用返回。第二张 `Query results` 给出这批查询的结果。

| 字段 | 含义与读法 |
|---|---|
| `Mean`、`P1`、`P5`、`P50`、`P95`、`P99` | 成功查询的平均耗时与对应百分位数，单位 µs。P50 是中位数；P95、P99 反映较慢的查询。百分位数按排序后的相邻样本线性插值 |
| `Hz` | 配置的控制频率，等于 1000 ÷ Period ms。例如 2 ms 对应 500 Hz |
| `op/s` | 由典型查询耗时折算的速率，等于 1,000,000 ÷ P50（µs） |
| `MdAPE %` | 每次成功查询先计算 `100 × abs(耗时 − P50) ÷ 该次耗时`，再取中位数。数值越小，说明耗时相对中位数越集中 |
| `Valid` | 本档取得有效耗时的成功位置查询次数 |
| `Lost/Sent (rate)` | 失败的位置查询次数 / 实际尝试次数，以及失败百分比。例如 `0/140 (0.00%)`。PIN 表的采样数另由采样间隔和有效回调决定 |
| `Status` | `ok` 表示本档完成且丢失在阈值内；`no probes` 表示目标仅施加控制负载；`loss limit` 表示超过丢失阈值；`error` 表示运行错误 |

### PIN 分段和端到端耗时

`PIN · <周期> ms` 对应同一档 Bench 的采样记录。相邻两点相减得到一段耗时。T2 → T3 包括下行打包完成后的主机发送路径和传输；T4 → T5 包括电机响应及网关取走反馈前的等待。

| 点 | 记录的事件 | 原始时钟 |
|---|---|---|
| T1 | 被选中的物理 CAN 记录进入 PC 发送队列 | PC 单调时钟 |
| T2 | 含该记录的下行 UDP 包首次完成打包 | PC 单调时钟 |
| T3 | 网关 PIN 口硬件收到下行以太网帧 | 网关交换机时钟 |
| T4 | 该条 CAN 命令发送到帧尾（EOF），硬件捕获完成时刻 | 该 CAN 控制器的时间戳单元 |
| T5 | 网关软件从 CAN 接收 FIFO 取出匹配的反馈 | 网关交换机时钟 |
| T6 | 含该反馈的上行 UDP 包首次完成打包 | 网关交换机时钟 |
| T7 | PC 接收路径取得完整的上行 UDP 包 | PC 单调时钟 |
| T8 | 该条反馈完成 SDK 内部总线投递 | PC 单调时钟 |

前七行按 T1 → T2 至 T7 → T8 排列，末行 `T1 → T8` 直接用每条记录的两个 PC 时刻相减，再汇总总耗时。各行的列序均为 **P1、P5、Mean、P50、P95、P99**，单位为 µs。

同一周期有全校准样本时，整表使用这些样本。只有部分校准样本时，按段使用时钟可比的记录，缺项显示 `—`。只有原始时钟时仍可计算 T1 → T2、T5 → T6、T7 → T8 和端到端总耗时。JSON 中，每档结果位于 sample 的 `data` 和最终 result 的 `data.reports[]`。`pinSegments` 对应七段，缺段为 `null`。`pinTotal` 对应端到端。

网关按 CAN ID 将反馈配给最早等待的同 ID 样本，最多同时等待 5 个样本，队满时跳过新采样。若采样反馈已排到队首而 T4 尚未就绪，该 CAN 通道暂停反馈出队。T4 到达后，反馈随时间戳一起发送。若从样本入队起满 1 ms 仍未提交上行，网关释放样本，已收到的反馈按普通 CAN 记录发送。

支持 EMR2 的网关在未锁定对时或未提供采样扩展时仍可返回普通反馈。整档没有有效采样时，Bench 显示普通双表，JSON 省略两个 PIN 字段。

### 门控、网卡与 Stress 诊断

| 日志或字段 | 含义与读法 |
|---|---|
| `ENCOS_ETHERNET_TSN_CONTROL_V1 gate=1/0` | 本轮显式请求开启或确认关闭门控。开启后的实际门表参数看 `TSN_GATE verified` |
| `TSN_GATE verified` | 已核对内核门表。`period_us`、`guard_us`、`phase_us` 单位为 µs；`motor_window_bp` 单位为基点，5500 表示 55%；`mode` 的 `multi-tx` 和 `single-tx-software` 分别表示多发送队列和单队列软件门控 |
| `ENCOS_ETHERNET_PIN_SAMPLE_V1 sample_every=N` | 本轮驱动采用的 CAN 记录采样间隔。`EMR negotiation` 中的 `selected=EMR2` 表示协商选中了 EMR2 |
| `PIN sampling requires confirmed EMR2 gateway support` | 本次会话至少有一台网关未能确认支持 EMR2。可根据各网关的 `EMR negotiation` 日志核对从站号和 IP。此时驱动尚未写入 CAN 配置 |
| `PIN sampling unavailable on … (driver: …)` | 指出网口、当前驱动和缺少的硬件时间戳能力或 PHC；如果能力查询失败，会显示查询原因。Bench 使用当前驱动 |
| `baseline(since boot)` | 网关自启动以来的诊断计数基线。例如 `queue_or_session_rejected` 统计队列或会话拒绝；本轮查询丢失看 `Lost/Sent (rate)` |
| Stress 的 `drop`、`drop_rate`、`actual_fps` | 依次为缺失反馈数 / 发送数、缺失比例（%）、每秒收到的反馈数。按 Overview、适配器、总线和电机分层显示 |

## 四、关键操作示例

以下命令会向指定电机发送控制帧。示例使用网口 `enp3s0`、从站 249、CAN0、电机 1。

**查看普通位置查询。** 控制周期为 2 ms，本档尝试 140 次位置查询。

```bash
emcli bench "Ethernet:enp3s0:249:0:1" --periods 2 --attempts 140
```

**只开启门控。** 每 1000 µs 重复一个门表周期，电机保护窗占 55%，背景门提前 50 µs 关闭，相位固定为 0。启动后查看 `TSN_GATE verified`。

```bash
emcli bench "Ethernet:enp3s0:249:0:1" --periods 2 --attempts 140 \
  --tsn on --tsn-period-us 1000 --tsn-window-percent 55 --tsn-guard-us 50 --tsn-phase-us 0
```

**只采样或同时开启门控。** 第一条直接查看七段和端到端耗时；第二条使用相同采样间隔开启门控，并将结构化结果与驱动诊断分别保存。

```bash
emcli bench "Ethernet:enp3s0:249:0:1" --periods 2 --attempts 1500 --pin-sample-every 100
emcli bench "Ethernet:enp3s0:249:0:1" --periods 2 --attempts 1500 --pin-sample-every 100 \
  --tsn on --tsn-phase-us 0 --json > bench.jsonl 2> bench-driver.log
```

**在持续负载下看收发情况。** 每 1 ms 发送一轮，按 Ctrl+C 查看最终的 Stress 报告。

```bash
emcli stress "Ethernet:enp3s0:249:0:1" --loop-period-ms 1 --tsn on
```
