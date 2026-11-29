# ThoughtDAG · Harness 原生任务分发

上游：[chenxiachan/thoughtdag](https://github.com/chenxiachan/thoughtdag)，基线 `b1678487fa8f7029d27c217fad5e9ae773158f97`，保留 MIT 许可证。发布仓库是本仓库的 `harness/native-dispatch` 分支；`upstream` 指向原作者，`origin` 指向本 fork。公网 fork 是公开的；若需要控制可见性，则使用导入上游 Git 历史的私有独立仓库。

```powershell
git clone --branch harness/native-dispatch https://github.com/Traceonly/thoughtdag.git
```

## 在另一台机器构建

使用 Node.js 24、npm 和已安装的 DeepSeek Harness。克隆发布仓库后切换到发布分支或固定标签，从仓库根目录执行：

```powershell
npm ci
$env:VITE_TD_NATIVE_DISPATCH = '1'
node dsh/scripts/build.mjs .
node --test (Get-ChildItem scripts/test-native-dispatch*.mjs | Where-Object Name -ne test-native-dispatch-browser.mjs | ForEach-Object FullName)
```

构建输出为 `dsh/dist-app`，服务端为 `dsh/lib`。备份本机安装后，把构建产物和服务端模块同步到对应的 `dsh-thoughtdag` 插件目录，或在 `dsh` 目录打包为 npm tarball 并用宿主的插件安装方式安装。不要从旧电脑复制会话、凭据、画布数据或整个 Harness 配置。

在目标 Harness profile 的 Cordis 补丁中加入专用文本预设和插件配置（若已有同 ID 行，请合并）：

```yaml
- insert:
    - id: thoughtdag-dispatch-preset
      name: '@deepseek-ai/dsh-agent-preset'
      config:
        id: thoughtdag-text-only
        name: ThoughtDAG text-only dispatch
        plugins: []
- id: thoughtdag
  name: dsh-thoughtdag
  config:
    nativeDispatchPreset: thoughtdag-text-only
```

在目标机器独立登录模型供应商，并在 Harness 设置中选定可用的默认文本模型。规划调用使用该默认值；任务未指定型号时沿用同一默认型号，指定时只接受该宿主目录当前列出的文本型号。画布确认前可查看每张任务卡的型号；若执行前型号已从目录移除，受影响的任务会失败，不会静默改用其他模型。

更新服务端文件后必须完整退出并重新启动 Harness，刷新网页只会更新前端。重启后验证普通问答、画布确认、原生依赖边、结果回填和完成节点的缩放折叠。不要将此预设用于其他工作流。

安装包已装好、只想替换成本分支的构建时，可以用脚本完成构建、备份、复制和校验：

```powershell
node scripts/deploy-native-dispatch.mjs --check            # 只校验，不改文件
node scripts/deploy-native-dispatch.mjs                    # 构建 → 备份 → 安装 → 校验
node scripts/deploy-native-dispatch.mjs --profile <name>   # 非默认 profile
```

脚本要求 `~/.dsh/profiles/<profile>/node_modules/dsh-thoughtdag` 已存在。桌面端正在运行时，Windows 会锁住已加载的后端模块并报 `EIO`；先完全退出（含托盘）再执行。备份写在仓库上一级目录。

## 同步与发布

1. 从上游固定基线建分支，审计差异，只加入必要源码、测试和跨机部署文档。保留上游历史与许可证。
2. 排除 `.env`、令牌、个人 profile、会话日志、安装备份、`node_modules` 和本机构建缓存。
3. 改造通过回归后推送 fork 的发布分支，为可复刻版本打标签；如需二进制分发，只上传构建产物或插件 tarball 到 GitHub Releases。
4. 上游更新先在维护分支合并并验证，再发布新标签；不强制覆盖其他机器正在使用的版本。

## 验证状态

基线 `b1678487`（v0.5.29），发布分支含两个提交、45 个变更文件。

- 本地发布检出执行 `npm ci` 后：19 项 `test-native-dispatch*` 隔离测试通过；浏览器回归通过，覆盖普通问答、确认前展示任务型号、确认后并行分发、结果回填与长结果折叠。
- 计划中的任务会按宿主公布的上下文窗口校验：装不进所选模型时，改用能容纳它的最小模型；没有任何模型能容纳时在分发前报错。未公布窗口的模型不做容量断言。
- 从 GitHub 匿名浅克隆 `harness/native-dispatch`：远端 tree 与本地发布树相同；15 项不依赖第三方包的测试通过。`test-native-dispatch-graph.mjs` 需要 `esbuild`，在未安装依赖的克隆中跳过。
- 远端跟踪文件扫描：无 `node_modules`、`.env`、`dist-app`、令牌或私钥。
- 未验证：在真实模型中执行一次分发（默认模型规划、按目录选型、子会话输出回填）。请在重启 Harness 后自行确认。
- 用本机真实模型目录（28 条条目、14 个可路由模型、3 个 provider）验证了解析：规划默认值是 Harness 设置里的默认模型（本机为 `deepseek-official/deepseek-flash`），不再是固定写死的 provider。这是与上游实现的实质差异，升级后分发会跟随你当前选择的默认模型。
