# 网站压力定时采样

独立的 Cloudflare Worker 使用一个 SQLite Durable Object 管理本站的闹钟。每小时的 00、10、20、30、40、50 分测量有效任务数和 D1 往返耗时。无需用户在线。定时采样、页面轮询与手动测量共用北京时间的每日汇总，同一 10 分钟时段只保留第一条真实测量，不回填历史缺口。

## 部署

1. 在本目录把 `wrangler.jsonc.example` 复制为 `wrangler.jsonc`，填写 Pages 生产项目所绑定的同一 D1 数据库名称和 ID。不要创建新库。
2. 用 Wrangler 4 执行 `wrangler deploy`。此 Worker 与 Pages 分开发布，共用仓库根目录下的压力统计代码。修改采样逻辑时须同步部署两者。
3. 仅首次初始化或确认闹钟丢失时，使用 `wrangler secret put BOOTSTRAP_TOKEN` 设置临时随机密钥。临时启用该 Worker 的 workers.dev 地址，携带该密钥作为 Bearer 凭据向 `/ensure` 发送 POST。返回的 `next` 是下一次闹钟的 Unix 毫秒时间。重复调用不会重置已有闹钟。
4. 初始化后立即关闭 workers.dev 和预览地址，并执行 `wrangler secret delete BOOTSTRAP_TOKEN`。后续更新保留同一 Worker、对象类和对象名，无需再次初始化。

## 核验

检查 D1 最近一小时的闹钟记录。正常情况下相邻时段间隔 10 分钟，每个完整自然日最多 144 条新样本。

```sql
SELECT run_key, datetime(recorded_at / 1000, 'unixepoch', '+8 hours') AS beijing
FROM chat_pressure_runs WHERE run_key LIKE 'clock:%'
ORDER BY recorded_at DESC LIMIT 6;
```

GitHub Actions 的 Sample site pressure 仅保留 main 分支的手动测量入口。手动测量不会调整闹钟时间。
