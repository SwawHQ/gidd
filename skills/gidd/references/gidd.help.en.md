GIDD (Windows x64 / PowerShell 5.1)
  gidd help en                                              #Show English help
  gidd help zh                                              #Show Chinese help
  gidd lang.set [zh|en]                                     #Set the global language; omit to use the system language
  gidd doctor [--offline] [--lang zh|en]                    #Check local setup and remote access; --offline skips remote checks
  gidd gh.auth                                              #Log in and select this repository's GitHub account (interactive)
  gidd gh.auth.git                                          #Use gh credentials for this repository's Git HTTPS operations
  gidd task.new [--replace <old-task-id>]                   #Create a task or get the pending replacement directory
  gidd task.new.helper                                      #Show recent contracts and the template directory
  gidd task [--issue <number> | --pr <number>]              #List active tasks or filter by registered Issue or PR
  gidd <task-id>.note ["<text>"]                            #Show notes or append a note
  gidd <task-id>.ref [include|exclude]                      #Show or set eligibility as a reference
  gidd <task-id>                                            #Show local task and workspace state
  gidd <task-id>.steps                                      #Check issue.md format and list contract steps, permissions and commands
  gidd <task-id>.issue.check [--sync]                       #Compare Issue copies; --sync applies safe local updates
  gidd <task-id>.workspace.prepare                           #Prepare the workspace specified by the task contract
  gidd <task-id>.issue.pull                                 #Copy the linked Issue title and body to the task
  gidd <task-id>.issue.push                                 #Publish a new Issue or update the linked Issue
  gidd <task-id>.push                                       #Push the working branch or task target branch by delivery mode
  gidd <task-id>.pr-create [--ready <pr-number>]            #Create a draft PR or mark the specified PR ready for review
  gidd <task-id>.merge [--message <title>]                  #Merge using the contract method
  gidd <task-id>.target-sync                                #Sync the task target branch after the PR merges
  gidd <task-id>.close-issue                                #Verify delivery for the mode, then close the Issue
  gidd <task-id>.cleanup                                    #Clean up a local task or release a registered task’s workspace
  gidd <task-id>.discard                                    #Discard a pending replacement task
  gidd worktree [<path>]                                    #List other worktrees or show the task and Git state for a workspace
  gidd worktree.remove <path>                               #Remove a released workspace and its registration

  gidd git [args...]                                        #Run the prepared Git
  gidd gh [args...]                                         #Run the prepared GitHub CLI
  gidd bun [args...]                                        #Run the prepared Bun
  gidd node [args...]                                       #Run the prepared Node.js
  gidd git remote add for.swaw.gidd <url>                   #Add a dedicated GIDD remote

Current repository setup (run in the repository directory):
  Set HTTPS credentials and commit identity separately. The cleanup example uses github.com.
  gidd git config --local user.name "<name>"                #Set this repository's commit author name
  gidd git config --local user.email "<email>"              #Set this repository's commit author email
  gidd git config --local --unset-all credential.https://github.com.helper  #Remove this repository's GitHub credential helpers
