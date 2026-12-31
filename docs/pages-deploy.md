# 可乐站发布

Cloudflare Pages 跟踪 `release/flash-whale-1214`。当前版本从仓库根目录运行 `node scripts/build-pages.mjs`，只发布 `dist/`。脚本每次重新创建这个目录，请勿在里面改源码。没有构建脚本的旧分支沿用项目设置中的兼容命令，从 Git 归档提取网站文件。

## 本地检查

使用 Node.js 24，构建和下列测试只依赖 Node 内置模块。

```sh
node --test tests/*.test.mjs
node scripts/build-pages.mjs
```

- 首页脚本按 `index.html` 的加载顺序编排。消息、对话、账户和历史记录分别在 `client/` 下维护。构建时合成一个带内容版本号的 `chat-app.js`，共用原来的浏览器全局作用域。
- 新增静态资源时检查构建脚本中的文件清单和媒体目录。保留字体许可、语音清单、移动端视频及图集。测试、文档和独立运行的采样服务只留在仓库中。
- `_worker.js` 是服务端入口。`server/` 下维护共享函数、计价、在线客服和游戏接口。新增模块需同时加入构建脚本的模块清单。发布目录使用 Pages 高级模式的 `_worker.js/index.js` 入口。
- 发布前检查预览中的首页、后台、未登录余额接口和 `/api/pricing-period?rates=1`。节假日通过生产环境的 KV 配置，预览的下次切换时间可能不同。
