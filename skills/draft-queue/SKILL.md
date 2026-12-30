---
name: draft-queue
description: "Moves an unsent message between the bb queue and built-in Drafts. Use when the user asks to hold a queued message as a draft or release a draft into the queue without steering."
---

In the queue, edit the message and choose **Move to queue** or **Move to drafts**. The button includes edits, mentions, attachments and picker changes. Enter is still bb's normal save. Drafts must be enabled. A released draft can run immediately on an idle thread. Ungroup grouped messages first.

For an explicit request to move a saved message, read `sdk.threads.queuedMessages.list({ threadId })` and identify the user's row. Call `bb plugin rpc call draft-queue move --input-file <private-json-path> --json` or `sdk.plugins.callRpc` with plugin ID `draft-queue`, method `move` and input `{ threadId, queuedMessageId, expectedUpdatedAt, to }`. Use the row's exact `updatedAt` and `to` of `queue` or `draft`. Omit content and execution fields to keep them unchanged.

The replacement has a new ID. Never retry blindly after a connection error. Inspect the queue for both rows and verify the contents first. A copy scheduled for January 9999 is an interrupted transfer, not an instruction to send. Ask before removing either copy or changing its schedule.
