# adcast 插件 skill（本地副本）

探索版直接读取这个目录下的 `*/SKILL.md`；`environment.json` 的 `plugins.adcast.root` 指向 `plugins/adcast`。

源：`D:/Work/bilibili/ad-casting-agent/skills`

重新同步：

```powershell
node scripts/sync-adcast-plugin.mjs
```

注意：导演没有 shell，skill 正文里的 CLI 命令只作说明；实际执行走 `tools/adcast.mjs` 的 MCP 工具（`adcast_*`）。
