# Tsking Research Assistant 项目协作规范

适用于仓库根目录及子目录。用户操作见 [操作手册](操作手册.md)，版本记录见 [CHANGELOG.md](CHANGELOG.md)。

## 工作方式

- 用中文，先结论，短段落。交付说明改了什么、如何验收、哪些未验证。区分本地打包、实际安装和公开发布。
- 用户只问原因、思路或评估时先只读分析。明确要求实现或确认方案后，直接完成可逆操作。涉及发布、推送、删除或改写真实文库，先给可审阅结果并确认授权。
- 常规缺口按现有实现处理，只追问会改变结果的选择。若用户明确要求与项目惯例冲突，指出文件和原句，按当前明确要求执行。
- 写作、分析、评审和一两个文件的小改直接做。用户明确说「自己执行」或「不要 OpenCode」时全程自行完成。其他多文件实现和补测按用户的委派规则执行。独立检查可并行，最后统一验收。
- 非简单任务先用 Memorix 的 `memorix_project_context` 按实际任务取简报。不可用时只运行一次 `memorix context "<任务>" --fallback --brief-json`，续接工作把 `context` 换为 `resume`。简报足够就不重复检索。
- 先看 `git status --short`，同时检查未跟踪文件。保留已有改动，不用整库回滚。经验证的重要里程碑用稳定 topicKey 写项目检查点，纯只读评估不写。结束时简述成果和待办。

## 从哪里改

插件根目录是 `zotero-pdf-downloader/`。下表路径相对该目录，核心脚本位于 `chrome/content/scripts/core/`。

| 改动 | 先看 |
| --- | --- |
| 生命周期、菜单、双语文案 | `bootstrap.js`、核心脚本 `menu.js`、`locale/{zh-CN,en-US}/instpdf.ftl` |
| 设置、默认值、保存 | `prefs.js`、`chrome/content/prefs.xhtml`、`chrome/content/prefs-ui.js`、核心脚本 `prefs-manager.js` |
| 批量调度、全文、补充材料 | 核心脚本 `institutional-pdf.js`、`supplementary.js`、`utils.js`、`xml-to-md.js` |
| 任务状态、取消、恢复 | 核心脚本 `job-manager.js` 和 `chrome/content/download-center.{js,xhtml,css}` |
| AI、集合选择、MCP | 核心脚本 `ai-agent.js`、`library-ops.js`、`local-api.js`，以及 `chrome/content/ai-panel.js` 和仓库根目录的 `mcp-server/index.js` |

## 不要破坏的行为

- 保持 `manifest.json` 的插件 ID、更新地址、`instpdf.` 偏好分支、任务快照兼容。新装用公开默认值，升级优先保留用户设置。
- `startup()` 内不等待 `Zotero.initializationPromise`。保持脚本加载顺序，尤其是 SI 模块先于下载核心。菜单注册与卸载须幂等，原生菜单和旧版回退不能重复显示。
- 条目用 `libraryID + itemKey` 区分。区分右键目标、当前选中条目、集合与整个库，不能把空选择自动扩大为全库写入。
- 正文默认 5、SI 4、公开全文 3、验证 1，均为异步并发上限。切换队列先释放旧通道。限流时切换来源，迟到的下载不得重复导入。
- 关闭验证窗只结束本次验证，本批同站不重复弹窗。暂停、取消、跳过和重试分别测试，保留已成功的附件。
- SI 只跟随 PDF 任务，按单文件严格小于上限判断。校验响应和文件内容，拒绝登录页，按来源去重。SI 失败不改变正文成功状态。
- API Key、令牌、私有地址、个人目录、真实任务记录不得进入源码、日志、文档示例、测试夹具或 XPI。测试使用模拟文库，访问真实服务时不要暴露凭据或改写用户文库。

## 验收与打包

从仓库根目录使用 Node.js 18+ 和 npm。首次缺依赖时运行 `npm install`。按改动范围选检查，尽量合并为一两次命令。

| 范围 | 命令 |
| --- | --- |
| 基础流程、偏好、AI、MCP | `node tests/run-tests.js` |
| 任务中心、队列和菜单 | `node tests/download-center.js` |
| 集合和条目选择 | `node tests/selection.js` |
| SI、验证、公开全文和超时 | `node tests/si.js` |
| 全量回归与构建 | `npm test` 通过后执行 `npm run build` |

- 前端默认用脚本验证 DOM、交互、控制台错误和布局数值。只有用户要求截图或视觉核对时才看图，最多一张关键视图。
- 纯文档修改核对链接、实际界面、命令和版本即可，不重打包。模拟测试不能声称已在真实 Zotero 或所有出版商上验证。
- 发布前同步 `package.json`、本地存在的 `package-lock.json` 根版本、插件 `manifest.json` 和 `CHANGELOG.md`。新增资源时检查 `build.js` 允许列表。
- `npm run build` 生成 `releases/tsking-research-assistant-v<版本>.xpi` 并改写 `update.json`。只做本地试包时保留原更新清单内容。核验 ZIP、版本、文件集合和凭据隔离，不自动发布。
