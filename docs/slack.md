# Slack plugin: setup

The Slack plugin posts a message to one Slack channel through an
[incoming webhook](https://docs.slack.dev/messaging/sending-messages-using-incoming-webhooks):
when a job is done, when a result waits for your approval, and (if you turn it on) when a job
fails. It is a one-way message: no Slack bot token, no OAuth, no buttons. It connects only to
`hooks.slack.com`.

## 1. Create the incoming webhook in Slack

You need permission to install apps in the workspace (or an admin who approves it).

1. Open [api.slack.com/apps](https://api.slack.com/apps) and choose **Create New App** →
   **From scratch**. Name it (for example "Transcoda"; messages are posted under this name and
   the app's icon) and pick the workspace.
2. In the app's settings, open **Incoming Webhooks** and switch **Activate Incoming Webhooks**
   on.
3. Choose **Add New Webhook** (in older Slack screens **Add New Webhook to Workspace**), pick
   the channel the messages should go to and choose **Allow**.
4. Copy the **Webhook URL**. It looks like
   `https://hooks.slack.com/services/T…/B…/…`.

**The whole URL is the secret**: anyone who has it can post to the channel. Don't paste it into
a chat, an issue or a screenshot. If it leaks, remove the webhook in the app's Incoming
Webhooks page and add a new one.

## 2. Set up the plugin in Transcoda

1. Open **Plugins**, find **Slack** in the catalog and install it.
2. In its settings, paste the webhook URL. Transcoda accepts only a
   `https://hooks.slack.com/services/…` URL; Slack's workflow webhooks (`/triggers/…`) and any
   other address are refused.
3. Optional: **Also notify when a job fails** posts a message for every failed job of any
   workflow (dry runs never post).
4. Press **Test connection**. Slack has no way to look a webhook up without posting, so the test
   sends an empty message, which Slack refuses without posting anything: "Slack knows this
   webhook" means the URL is right. "Slack does not know this webhook" means it was removed or
   mistyped; "the channel is archived" means you need a new webhook for another channel.

Slack ignores a name, icon or channel sent with a message from an app's webhook, so the plugin
has no such settings: the message shows the app's name and icon, in the webhook's channel. To
post to another channel, add another webhook in the same app.

## 3. Add the step to a workflow

Add **Notify (Slack)** (a finish step) to the workflow, usually after **Replace original**, and
optionally on the **Waiting** output of an **Approval** step. Its settings:

- **events**: `done` posts on every finished job; `problems-only` posts only when the job needs
  attention (an earlier step reported a problem). A result waiting for your approval is always
  posted, because someone has to answer.
- **Member or user group id** to mention when a job needs attention or a result waits for
  approval, never for a clean job. Mentions are off by default, and nothing a file or workflow
  name contains can ping anyone. A member id starts with `U` or `W` (in Slack, open the
  person's profile → **⋮** → **Copy member ID**); a user group id starts with `S` (user groups
  need a paid Slack plan).

## What a message holds

The workflow name, the file name (never its folders), the result, the size before and after,
the problems earlier steps reported (or why a job failed), and a link to the job page when
`TRANSCODA_PUBLIC_URL` is set. A result waiting for approval shows when it expires, in each
reader's time zone, and where to approve or reject it. Long names and problem lists are cut to
Slack's limits rather than refused.

## When posting fails

The step is optional: a failure is a warning on the job, which stays done.

- Slack's rate limit (about one message per second per webhook): Transcoda waits as long as
  Slack asks and retries once; a second refusal ends the step with
  `Slack rate limit; try again later`.
- `Slack does not know this webhook`: the webhook was removed or the app uninstalled.
- `The webhook's Slack channel is archived`: add a webhook for another channel.
- `Slack refused the message (<code>)` or `Slack answered <status>`: Slack's own error code, if
  it sent one.

The webhook URL never appears in a message, a warning or the log.
