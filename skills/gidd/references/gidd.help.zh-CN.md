GIDD（Windows x64 / PowerShell 5.1）
  gidd help en                                          #Show English help
  gidd help zh                                          #显示中文帮助
  gidd lang.set <zh|en>                                 #设置全局默认输出语言
  gidd lang.clear                                       #清除语言设置，恢复按系统语言选择
  gidd doctor                                           #检查工具、仓库、账号和远端访问
  gidd doctor --offline                                 #仅检查本地；可配合 --lang zh|en
  gidd gh.auth                                          #交互登录并选择本仓库的 GitHub 账号
  gidd gh.auth.git                                      #让本仓库 Git 的 HTTPS 操作使用 gh 授权
  gidd issue --file <contract.toml>                     #按合同新建或关联 Issue，登记任务并准备工作区
  gidd task                                             #列出当前仓库尚未清理的任务
  gidd <Issue编号>                                      #查看任务和工作区的本地状态
  gidd <任务编号>.commands                              #列出该任务适用的 GIDD 命令
  gidd <Issue编号>.push                                 #按交付模式推送工作分支或目标分支
  gidd <Issue编号>.pr-create [--ready <PR编号>]         #创建草稿 PR，或将指定 PR 标记为可审查
  gidd <Issue编号>.merge [--message <标题>]             #按合同约定的方式合并
  gidd <Issue编号>.target-sync                          #PR 合并后，同步本地目标分支
  gidd <Issue编号>.close-issue                          #按交付模式核验无误后关闭 Issue
  gidd <Issue编号>.cleanup                              #清理任务记录、工作分支（若有），释放工作区
  gidd worktree.list                                    #列出目标仓库的其他工作树及状态
  gidd worktree.show <目录>                             #查看工作区关联任务和 Git 状态
  gidd worktree.remove <目录>                           #移除已释放的工作区及其登记信息

  gidd git [参数...]                                    #运行已准备的 Git
  gidd gh [参数...]                                     #运行已准备的 GitHub CLI
  gidd bun [参数...]                                    #运行已准备的 Bun
  gidd node [参数...]                                   #运行已准备的 Node.js
  gidd git remote add for.swaw.gidd <url>               #为 GIDD 添加专用远端

当前仓库设置（在仓库目录执行）：
  HTTPS 授权与提交署名分别设置。以下清理命令以 github.com 为例。
  gidd git config --local user.name "<姓名>"            #设置本仓库的提交姓名
  gidd git config --local user.email "<邮箱>"           #设置本仓库的提交邮箱
  gidd git config --local --unset-all credential.https://github.com.helper  #清理本仓库的 GitHub 凭据助手
