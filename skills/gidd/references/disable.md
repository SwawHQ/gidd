## 停用与卸载技能

不再为某仓库使用 GIDD 时，停止调用 GIDD 命令即可。

1. 先处理仍需继续的任务及专用 worktree。按[安装与更新说明](install.md)核对技能路径并另存本地修改。
2. 用原安装工具卸载。例如，使用 skills CLI 时，运行 `npx skills remove gidd` 并核对范围。若安装工具没有卸载命令，只移除已确认的技能安装目录。
3. 保留 `~/.agents/skills.tools/gidd/` 和 `<目标仓库>.gidd/`。仓库关联资源的检查和维护见[本地数据目录](data.md)。

## 单独清理共享工具

所有仓库都不再使用共享工具时，可单独备份并清除共享工具目录。该目录也保存用户级语言偏好。

若执行过 `gidd gh.auth.git`，清除共享工具前需检查该仓库的凭据助手。运行 `git config --local --get-all credential.https://github.com.helper` 查看配置。其他 GitHub 主机需替换命令中的 `github.com`。仅在确认需要移除该主机的全部仓库级凭据助手时，执行 `git config --local --unset-all credential.https://github.com.helper`。此操作保留 gh 登录和提交署名，无法恢复此前被替换的仓库配置。
