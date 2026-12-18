# GIDD 测试指南

在 Windows x64 上使用 Windows PowerShell 5.1。将项目复制到系统临时目录，在副本根目录运行以下命令。Git 测试需要从 `PATH` 找到 `git.exe`。部分 Bun 测试也需要共享工具目录或 `PATH` 中的 Node。

```powershell
.\dev.cmd .info                   #查看 Bun 和 Node 的路径与状态
.\dev.cmd .setup                  #准备两个运行时，缺少时联网下载
.\dev.cmd .test-node contract     #用 Node 运行合同测试
.\dev.cmd .test-bun issue-task    #用 Bun 运行任务测试
.\dev.cmd .test entry             #依次用 Bun 和 Node 运行入口测试
.\dev.cmd .test                   #依次用 Bun 和 Node 运行全部离线测试
.\dev.cmd .test-live              #依次用 Bun 和 Node 运行联网安装测试
```

如只需一个运行时，请使用 `.setup bun` 或 `.setup node`。`.setup` 可以复用已有运行时，下载的工具放在 `~/.agents/skills.tools/gidd/`。

## 测试范围

- `.test`、`.test-bun` 和 `.test-node` 每次可指定一个测试组。省略组名或指定 `all` 时运行全部离线测试。测试用真实 Git 操作临时仓库，用本地文件和预设响应模拟下载及 GitHub 请求。部分文件读写故障测试仅在 Node 下执行。
- `.test-live` 不接受组名，只运行 [live.test.mjs](live.test.mjs)。它从官方来源下载 Git、gh、Bun 和 Node，在临时用户目录验证安装、检查、重装和复用。提交、克隆和拉取使用本地仓库，无需登录 GitHub。

[任务测试夹具](support/issue-task.mjs) 会检查 Git for Windows 的安装目录、`git --exec-path` 和版本。确认匹配后，夹具直接调用同一安装中的 `bin/git.exe`，减少 `cmd/git.exe` 启动的子进程。其他安装方式仍使用 `PATH` 中的 Git。每个测试进程只缓存选定的程序路径。

## 离线测试组

[dev/dev.mjs](../dev/dev.mjs) 定义组名和执行顺序。表中省略文件名后缀 `.test.mjs`。用组名重跑时，该组的所有文件都会执行。

| 组名 | 测试文件 | 检查内容 |
| --- | --- | --- |
| `doctor` | doctor、task-doctor | 环境和任务诊断 |
| `setup` | setup | 工具安装、校验和中断恢复 |
| `process` | process | 子进程、管道和取消 |
| `dev` | dev | 开发命令和 PowerShell 脚本 |
| `skill` | skill | 技能元数据、文档链接和合同模板 |
| `config` | config、remotes | 语言、配置和 Git 远端 |
| `github` | github、execution | GitHub 请求和工具执行 |
| `entry` | entry、repository-entry | 命令入口和仓库定位 |
| `contract` | task-contract、contract-local、contract-handoff、contract-registration、contract-pull | 合同约束、本地任务、交接、登记和拉取 Issue |
| `worktree` | worktree | 工作树准备、复用和清理 |
| `gh` | gh | 任务账号登录 |
| `issue` | issues、issue、issue-publish | Issue 创建、登记和仅发布流程 |
| `issue-task` | issue-task、issue-task-create、issue-task-prepare、issue-task-delivery、issue-task-closure、issue-task-merge、issue-task-contribution | 任务命令、创建 Issue、准备工作区、交付、关闭 Issue、本地合并和社区 PR |
| `data` | data | 本地数据巡检 |
| `init` | init | 数据目录初始化 |

## 检查结果和排查超时

1. 查看每个运行时的 `Suite summary`。它按文件计数。每个文件使用独立进程。进程须正常退出、退出码为 0，且 [测试助手](support/helpers.mjs) 在清理夹具和子进程后写入完成标记。缺少标记时会显示 `Test worker did not complete`。
2. 查看 `Runtime summary` 和总退出码。任一运行时失败时，`dev.cmd` 返回 1。按 `Rerun (PowerShell)` 给出的命令重跑失败组。
3. 若进程提前退出，检查失败前的日志、临时目录权限和子进程清理错误。若超时，先区分文件和用例的时间限制。每个文件默认限时 15 分钟，联网测试文件限时 30 分钟。Bun 的用例默认限时分别为 120 秒和 300 秒。
4. 如需临时调整文件时限，将环境变量 `GIDD_TEST_SUITE_TIMEOUT_MS` 设为正整数，单位为毫秒。它不改变用例或子进程的时限。复测后恢复原值。

测试结束后清理临时项目副本。若夹具清理失败，先确认相关进程已停止，再清理报告中的临时目录。
