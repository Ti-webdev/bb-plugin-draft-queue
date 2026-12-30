import type { ComposerDraftSnapshot, PluginThreadEventPayloads } from "@get-bb/plugin-sdk";

export type Message = PluginThreadEventPayloads["message.queued"]["entry"];
export type Destination = "draft" | "queue";

export function destination(rows: Message[], id: string): Destination | null {
  const index = rows.findIndex((row) => row.id === id);
  const row = rows[index];
  if (
    !row?.editable ||
    row.initiator !== "user" ||
    row.payload.kind !== "inline" ||
    row.systemNotice ||
    row.groupWithNext ||
    rows[index - 1]?.groupWithNext ||
    row.waitingOn?.kind === "superseded" ||
    row.state === "claimed"
  )
    return null;
  if (row.waitingOn?.kind === "plugin") {
    return row.waitingOn.pluginId === "drafts" ? "queue" : null;
  }
  return "draft";
}

type EditorBlock = Exclude<Message["content"][number], { type: "image" }>;

export function editorInput(draft: ComposerDraftSnapshot): EditorBlock[] {
  const content: EditorBlock[] = [];
  const text = draft.text.trim();
  if (text) {
    const offset = draft.text.length - draft.text.trimStart().length;
    const mentions: Extract<Message["content"][number], { type: "text" }>["mentions"] = [];
    for (const { from, to, ...target } of draft.mentions) {
      const start = Math.max(0, from - offset);
      const end = Math.min(text.length, to - offset);
      if (end <= start) continue;
      if (
        target.kind === "attachment" &&
        !draft.attachments.some((file) => file.path === target.path)
      )
        continue;
      if (target.kind === "plugin") {
        const { provider, id, ...plugin } = target;
        mentions.push({ start, end, resource: { ...plugin, itemId: `${provider}:${id}` } });
      } else {
        mentions.push({ start, end, resource: target });
      }
    }
    content.push({ type: "text", text, mentions });
  }
  for (const file of draft.attachments) {
    const { type, path, hostId, sourceProjectId } = file;
    const owner = hostId ? { hostId } : sourceProjectId ? { sourceProjectId } : {};
    content.push(
      type === "localImage"
        ? { type, path, ...owner }
        : {
            type,
            path,
            ...owner,
            name: file.name,
            ...(file.sizeBytes ? { sizeBytes: file.sizeBytes } : {}),
            ...(file.mimeType ? { mimeType: file.mimeType } : {}),
          },
    );
  }
  return content;
}
