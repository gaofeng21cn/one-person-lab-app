# OPL Link Cloud Web 体验合同

Cloud Web 与原生 iOS 使用同一 OPL Gateway 账号和 Link Host。浏览器端现已支持基于 WebRTC DataChannel 的局域网直连 / P2P / TURN 与单 WSS 2.5 秒超时回退 Relay，页面按实际连接路径显示真实状态标签（`局域网直连` / `互联网直连` / `TURN 中继` / `加密中转`），不得伪造或写死未实测的路径。

## 连接和流量

主机名称旁显示当前真实连接路径。页面同时展示当前连接的加密传输字节、本次会话流式中转字节，以及跨电脑累加并保存在本浏览器的累计中转字节（与原生 iOS 一样按路径统计，不包含对话正文、地址、凭据或云端账单数据）。新的连接重置当前连接字节；切换/退出浏览器会话重置会话统计，用户也可一键清零累计中转流量记录。原生客户端继续使用实际 ICE candidate pair 和加密 DataChannel 证据显示局域网直连、互联网直连、TURN 中继或兼容中转。

## 对话目录

左侧顶部保留 Harness 切换和最近／归档切换。对话行只显示标题、运行状态和相对时间，不重复显示 Harness 或“只读”。AGY CLI 与 AGY Desktop 共享一个“AGY”筛选入口。项目对话按 canonical project identity 分组。无项目对话按 canonical Harness 分组到“临时对话”，不会再把临时会话的工作目录当成项目。

最近和归档使用 Host 返回的 `archived` 字段严格分离。DSH 原始 session 没有归档字段时，OPL Link Host 在私有 `0600` 元数据文件中保存 DSH thread ID 的归档投影。该投影只决定 OPL Link 的目录显示，不修改 DSH session 日志或历史权威。归档和恢复仍通过 `setArchived` 进入同一目录刷新路径。

## 跨端顺序

Cloud Web 先验证连接标签、流量统计、Harness 紧凑目录和归档分组。原生 iOS 使用同一合同显示真实 ICE 路径和累计统计。Android 先保持 wire 与合同兼容，按集中发布节奏更新。
