```text
GIDD (Windows x64 / PowerShell 5.1)  by Swaw (https://swaw.com)
  gidd help en                                              #Show English help
  gidd help zh                                              #Show Chinese help
  gidd lang.set [zh|en]                                     #Set the global language; omit to use the system language
  gidd doctor [--offline]                                   #Check local setup, remote access and the default gh account

  gidd task.new [--replace <old-task-id>]                   #Create a task or get the pending replacement directory
  gidd task.flow.helper                                     #List task flow templates and their uses
  gidd task.flow.recent [name]                              #Show up to three recent task flows, optionally by template
  gidd task [--issue <number> | --pr <number>]              #List active tasks or filter by registered Issue or PR
  gidd <task-id>.doctor [--offline]                         #Check the task flow, remote settings and GitHub account
  gidd <task-id>.note ["<text>"]                            #Show notes or append a note
  gidd <task-id>.ref [include|exclude]                      #Show or set eligibility as a reference
  gidd <task-id>                                            #Show local task and workspace state
  gidd <task-id>.steps                                      #Read local issue.md and list steps, permissions and commands
  gidd <task-id>.gh.auth                                    #Verify the task's GitHub account or sign in if needed
  gidd <task-id>.issue.helper [name]                        #Show writing guidance and recent issues by template
  gidd <task-id>.issue.check                                #Check local issue.md and saved sync information offline
  gidd <task-id>.issue.compare [--sync]                     #Compare with GitHub and use --sync for safe local updates
  gidd <task-id>.workspace.prepare                           #Prepare the workspace specified by the task flow
  gidd <task-id>.issue.pull                                 #Copy the linked Issue title and body to the task
  gidd <task-id>.issue.push                                 #Publish a new Issue or update the linked Issue
  gidd <task-id>.push                                       #Push the working branch or task target branch by delivery mode
  gidd <task-id>.pr-create [--ready <pr-number>]            #Create a draft PR or mark the specified PR ready for review
  gidd <task-id>.merge [--message <title>]                  #Merge using the method specified in the flow
  gidd <task-id>.target-sync                                #Sync the task target branch after the PR merges
  gidd <task-id>.close-issue [--reason <reason>]            #Verify delivery and close as completed (default) or not_planned
  gidd <task-id>.cleanup                                    #Clean up a local task or release a registered task’s workspace
  gidd <task-id>.discard                                    #Discard a pending replacement task
  gidd worktree [<path>]                                    #List other worktrees or show the task and Git state for a workspace
  gidd worktree.remove <path>                               #Remove a released workspace and its registration

  gidd git [args...]                                        #Run the prepared Git
  gidd gh [args...]                                         #Run the prepared GitHub CLI
  gidd bun [args...]                                        #Run the prepared Bun
  gidd node [args...]                                       #Run the prepared Node.js
  gidd git remote add for.swaw.gidd <url>                   #Add a dedicated GIDD remote

Commit identity for this repository (run in the repository directory):
  gidd git config --local user.name "<name>"                #Set this repository's commit author name
  gidd git config --local user.email "<email>"              #Set this repository's commit author email
```
