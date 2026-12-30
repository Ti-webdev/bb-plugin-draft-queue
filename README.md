# Draft Queue

Move an unsent message between the queue and [bb](https://getbb.app/)'s built-in Drafts without interrupting a running turn.

## Use

Open **Queue**, then **Edit** on your message. On a phone, open the message's **…** menu first.

**Move to queue** saves your edits and releases a draft for normal delivery. If the thread is idle, it may send immediately.

![A held draft with the Move to queue button](./screenshots/to-queue.jpg)

**Move to drafts** saves a queued message for manual delivery. Look for **Held by Drafts · Draft** on its card.

![A queued follow-up with the Move to drafts button](./screenshots/to-drafts.jpg)

Enter still saves edits without changing the destination. The move keeps the message's position, future send time, attachments, mentions and execution choices. Ungroup messages before moving them. The plugin skips retries, system notices, agent messages and holds owned by other plugins.

## Requirements and privacy

Requires bb 0.52 or later with plugin SDK 0.6.346 or later and the built-in Drafts plugin enabled. The plugin uses your bb server's queue and the signed-in user's permissions. It has no external services, separate accounts or fees. It does not keep a separate copy of your messages. Normal provider charges may apply when bb sends a message.

A move replaces the original message ID. The plugin stages a new message with delivery delayed, checks its destination and position, removes the original, then restores the intended schedule. These operations are not atomic. If the connection drops, inspect the queue before retrying. A copy scheduled for January 9999 is an interrupted transfer. Check its text and the original before deleting anything or removing the temporary schedule.

## Local development

Use `npm ci`, `npm run typecheck`, `npm test` and `npm run build`. Install the local directory with `bb plugin install .` on the machine running the bb server. See [the plugin skill](skills/draft-queue/SKILL.md) for CLI usage.

The bundled UI components and utility helpers are adapted from [bb](https://github.com/get-bb/bb) under the [MIT license](components/LICENSE).
