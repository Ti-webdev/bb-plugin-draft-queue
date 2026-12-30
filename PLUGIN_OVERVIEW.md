You’ve written the next prompt, but it needs a second look. Open **Queue**, choose **Edit** on the message, and select **Move to drafts**. The card now says **Held by Drafts · Draft**. It won’t go out when the current turn finishes.

## When you’re ready

Edit the draft and choose **Move to queue**. Your edits go with it. The message waits for the current turn to finish instead of interrupting the agent. If the thread is idle and there’s no future send time, it can send immediately.

**Enter** still saves without moving. Both actions keep the message’s place, attachments, mentions, execution choices and any future send time.

See the editor: [Move to queue](https://github.com/Ti-webdev/bb-plugin-draft-queue/blob/v0.1.0/screenshots/to-queue.jpg) · [Move to drafts](https://github.com/Ti-webdev/bb-plugin-draft-queue/blob/v0.1.0/screenshots/to-drafts.jpg).

## Requirements and limits

Use bb 0.52 or later with plugin SDK 0.6.346 or later and the built-in Drafts plugin enabled. Move your own unsent messages one at a time. Ungroup messages first. Retries, system notices, agent messages and other plugins’ holds aren’t eligible.

A move creates a replacement with a new ID. If interrupted, check the queue before retrying. A copy dated January 9999 is a temporary safeguard against duplicate sends.

The plugin works on your bb server. It doesn’t send content to external services, store separate message copies or require a paid account. Normal provider charges may apply when bb sends a message.
