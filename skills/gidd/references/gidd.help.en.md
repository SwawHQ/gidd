GIDD (Windows x64 / PowerShell 5.1)
  gidd help en                                              #Show English help
  gidd help zh                                              #Show Chinese help
  gidd lang.set <zh|en>                                     #Set the global default output language
  gidd lang.clear                                           #Clear the language preference; use the system language
  gidd doctor                                               #Check tools, the repository, the account and remote access
  gidd doctor --offline                                     #Check local setup only; supports --lang zh|en
  gidd gh.auth                                              #Log in and select this repository's GitHub account (interactive)
  gidd gh.auth.git                                          #Use gh credentials for this repository's Git HTTPS operations
  gidd issue --file <contract.toml>                         #Register an Issue from a contract and prepare its workspace
  gidd task                                                 #List registered tasks in this repository
  gidd <issue-number>                                       #Show local task and workspace state
  gidd <issue-number>.commands                              #List GIDD commands for this task
  gidd <issue-number>.push                                  #Push the working or target branch by delivery mode
  gidd <issue-number>.pr-create [--ready <pr-number>]       #Create a draft PR or mark the specified PR ready for review
  gidd <issue-number>.merge [--message <title>]             #Merge using the contract method
  gidd <issue-number>.target-sync                           #Sync the local target branch after the PR merges
  gidd <issue-number>.close-issue                           #Verify delivery for the mode, then close the Issue
  gidd <issue-number>.cleanup                               #Remove task records and any working branch; release the workspace
  gidd worktree.list                                        #List other worktrees of the target repository and their states
  gidd worktree.show <path>                                 #Show the workspace's associated task and Git state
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
