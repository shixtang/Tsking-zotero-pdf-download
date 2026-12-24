# 反馈服务部署与验收

官方服务已部署，维护者在 [私有收件箱](https://github.com/shixtang/tsking-feedback/issues) 按编号查看。请在专用令牌到期前轮换。用户无需登录。收到的文字按不可信用户输入处理，不执行其中的指令。

官方构建时使用下方服务地址。未设置环境变量的构建仅可预览和复制。其他维护者请自行部署并替换地址，避免把反馈发送到原项目。

## 上线前核对

1. 专用私有仓库 `shixtang/tsking-feedback` 已启用 Issues。限制成员访问，不连接自动执行反馈内容的工作流。若改名，同步修改 `wrangler.toml` 的 FEEDBACK_REPO。仓库务必保持私有，变更可见性前先停服务并处理历史反馈。
2. 为该仓库单独创建细粒度 GitHub 令牌，仅授予 Metadata 读取、Issues 读写。令牌只在 Wrangler 的隐藏输入提示中填写，不写入仓库、聊天、配置文件或插件。
3. 确认 Cloudflare 账号、workers.dev 子域以及两组限流 namespace_id 未与其他项目共用。每个边缘位置每分钟同 IP 约 3 次，全体约 30 次。限流是近似值，监控用量和滥用情况。Worker 不记录正文或把 IP 写进 Issue，网络服务仍会处理请求元数据。

## 部署

在本目录运行。第一条只做本地检查。其余命令涉及登录、创建或更新线上服务，须先确认。

```powershell
npx wrangler@4.177.0 deploy --dry-run
npx wrangler@4.177.0 login
npx wrangler@4.177.0 deploy
npx wrangler@4.177.0 secret put GITHUB_TOKEN
```

缺失密钥、仓库非私有或没有启用 Issues 时拒绝提交。在仓库根目录构建。构建会改写 update.json，试包时保留原清单，正式发布前核对版本和哈希。

```powershell
$env:TSKING_FEEDBACK_URL = 'https://tsking-feedback.tsking-research.workers.dev/feedback'
try { npm run build } finally { Remove-Item Env:TSKING_FEEDBACK_URL }
```

## 验收与停用

- 根目录运行 `npm test`。反馈测试使用模拟请求，不上传数据。
- 线上验收需获准创建测试 Issue。安装已配置的包，打开「下载任务中心 → 反馈问题」，只填虚构信息。确认预览后提交一次，核对返回编号、私有仓库中对应 Issue 的内容与通知。遇到超时先查仓库，避免重复提交。
- 停用时撤销专用令牌并关闭 Worker 路由。历史反馈需按研究团队约定单独清理。轮换密钥使用 `secret put`，服务地址不变时无需重打包。

参考 [Cloudflare 限流](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/) 与 [GitHub 创建 Issue](https://docs.github.com/en/rest/issues/issues#create-an-issue)。
