# UAT Slack notifier

Posts to Slack when an item on the Oggvo project board
(github.com/orgs/Oggvo/projects/2) has its **Status** set to **Ready for UAT**.

A GitHub Action runs every 15 minutes. It reads the board, compares the
"Ready for UAT" items with the list from the previous run (`.uat-state.json`),
and posts any new ones to Slack in one message. An item that leaves the status
and later comes back is posted again.

The first run only records what's already in "Ready for UAT" and posts nothing.

## Setup

### 1. Create a repo for it
Create a new repository under **your own account**, for example `uat-notifier`.
Upload `README.md`, `scripts/uat-notify.mjs` and
`.github/workflows/uat-slack-notify.yml`, keeping those folder paths.

- **Public repo:** Action minutes are free. Nothing sensitive is in the repo: the
  state file holds only project item IDs, and the logs show only counts.
  GitHub turns scheduled workflows off after 60 days with no repo activity, and
  emails you first. Re-enable it from the Actions tab.
- **Private repo:** on GitHub Free you get 2,000 minutes a month, and every run
  bills at least 1 minute. Every 15 minutes is about 2,900 runs a month, so
  change the cron line in the workflow to `*/30 * * * *`.

### 2. Create the Slack incoming webhook
Go to api.slack.com/apps, then **Create New App**, then **From scratch**.
Open **Incoming Webhooks**, turn it on, then **Add New Webhook to Workspace**,
and pick the channel. Copy the URL.

### 3. Create a GitHub token that can read the board
Use a **classic** personal access token: github.com/settings/tokens, then
**Generate new token (classic)**. Give it these scopes:

- `read:project`
- `repo` (needed to read issue titles in Oggvo's private repos)

If Oggvo uses SAML single sign-on, click **Configure SSO**, then **Authorize**
for Oggvo next to the token afterwards.

A fine-grained token also works. Set Resource owner to **Oggvo**, then give it
Organization permissions **Projects: Read-only** and Repository permissions
**Issues: Read-only**. Oggvo may require an owner to approve fine-grained tokens.

Set a reminder for the token's expiry date. When it expires, the Action fails
and GitHub emails you.

### 4. Add the secrets
In the new repo, go to **Settings**, then **Secrets and variables**, then
**Actions**, then **New repository secret**:

| Name | Value |
| --- | --- |
| `GH_PROJECT_TOKEN` | the token from step 3 |
| `SLACK_WEBHOOK_URL` | the URL from step 2 |

### 5. Allow the Action to save its state
Go to **Settings**, then **Actions**, then **General**, then **Workflow
permissions**, and choose **Read and write permissions**.

### 6. Run it once by hand
Go to **Actions**, then **UAT Slack notify**, then **Run workflow**.

- The first run should log
  `First run: recorded N item(s) already in "Ready for UAT"` and commit
  `.uat-state.json`.
- Move an issue to Ready for UAT on the board, then run it again (or wait up to
  15 minutes). The issue should appear in Slack.
- To preview the message without posting, tick **dry_run** when you start a run.

## Changing what it watches
Edit the `env:` block in `.github/workflows/uat-slack-notify.yml`:
`PROJECT_ORG`, `PROJECT_NUMBER`, `STATUS_FIELD`, `TARGET_STATUS`.
Status names must match the board exactly, including capitals.

## Limits
- Notifications can arrive up to about 15 minutes late. GitHub sometimes delays
  scheduled runs further.
- An item that enters and leaves "Ready for UAT" between two runs is never
  reported.
- It runs with your personal token. If you leave Oggvo or the token expires, it
  stops working.
