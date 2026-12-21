```text
GIDD（Windows x64 / PowerShell 5.1）  by Swaw (https://swaw.com)
  gidd help en                                  #Show English help
  gidd help zh                                  #显示中文帮助
  gidd lang.set [zh|en]                         #设置全局语言，无参数时恢复系统语言
  gidd doctor [--offline]                       #检查本地环境、远端访问和 gh 默认账号

  gidd task.new [--replace <旧任务编号>]        #新建任务，或取得旧任务的待接替目录
  gidd task.flow.helper                         #查看任务流模板及用途
  gidd task.flow.recent [模板名]                #查看最近 3 份任务流，可按模板筛选
  gidd task [--issue <编号> | --pr <编号>]      #列出当前任务，可按已登记的 Issue 或 PR 编号筛选
  gidd <任务编号>.doctor [--offline]            #检查任务流、远端约定和 GitHub 账号
  gidd <任务编号>.note ["<text>"]               #查看笔记或追加一条笔记
  gidd <任务编号>.ref [include|exclude]         #查看或设置是否供新任务参考
  gidd <任务编号>                               #查看任务和工作区的本地状态
  gidd <任务编号>.steps                         #只读检查本地 issue.md，列出任务流步骤、授权和命令
  gidd <任务编号>.gh.auth                       #按任务流核验 GitHub 账号，缺少凭据时登录
  gidd <任务编号>.issue.helper [模板名]         #查看需求编写提示，可按模板筛选参考文件
  gidd <任务编号>.issue.check                   #离线检查本地 issue.md 和同步记录
  gidd <任务编号>.issue.compare [--sync]        #与 GitHub Issue 比较，用 --sync 安全更新本地副本
  gidd <任务编号>.workspace.prepare             #按任务流准备工作区
  gidd <任务编号>.issue.pull                    #将关联 Issue 的标题和正文拉到本地
  gidd <任务编号>.issue.push                    #首次发布 Issue，或更新已关联 Issue
  gidd <任务编号>.push                          #按交付模式推送工作分支或任务目标分支
  gidd <任务编号>.pr-create [--ready <PR编号>]  #创建草稿 PR，或将指定 PR 标记为可审查
  gidd <任务编号>.merge [--message <标题>]      #按任务流指定的方式合并
  gidd <任务编号>.target-sync                   #PR 合并后，同步任务目标分支
  gidd <任务编号>.close-issue [--reason <值>]   #核验交付后关闭 Issue，默认 completed，可选 not_planned
  gidd <任务编号>.cleanup                       #清理本地任务；已登记任务按交付情况清理工作区
  gidd <任务编号>.discard                       #放弃待接替任务
  gidd worktree [<目录>]                        #列出其他工作树，或查看指定工作区的任务和 Git 状态
  gidd worktree.remove <目录>                   #移除已释放的工作区及其登记信息

  gidd git [参数...]                            #运行已准备的 Git
  gidd gh [参数...]                             #运行已准备的 GitHub CLI
  gidd bun [参数...]                            #运行已准备的 Bun
  gidd node [参数...]                           #运行已准备的 Node.js
  gidd git remote add for.swaw.gidd <url>       #为 GIDD 添加专用远端

当前仓库的提交署名（在仓库目录执行）：
  gidd git config --local user.name "<姓名>"    #设置本仓库的提交姓名
  gidd git config --local user.email "<邮箱>"   #设置本仓库的提交邮箱
```
