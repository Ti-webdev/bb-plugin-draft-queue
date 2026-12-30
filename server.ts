import { isDeepStrictEqual } from "node:util";
import {
  defineRpcContract,
  experimental_PluginRpcRefusal as Refusal,
  type BbPluginApi,
  type PluginBbSdk,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import { destination, type Message } from "./queue";

const id = z.string().min(1);
const place = z.object({ threadId: id, queuedMessageId: id });
const to = z.enum(["draft", "queue"]);
const resource = z
  .discriminatedUnion("kind", [
    z.object({ kind: z.literal("thread"), threadId: id, projectId: id.optional() }),
    z.object({ kind: z.literal("project"), projectId: id }),
    z.object({ kind: z.literal("section"), sectionId: id }),
    z.object({
      kind: z.literal("path"),
      source: z.enum(["thread-storage", "workspace"]),
      entryKind: z.enum(["file", "directory"]),
      path: id,
    }),
    z.object({
      kind: z.literal("command"),
      trigger: z.enum(["/", "$"]),
      name: id,
      source: z.enum(["skill", "command"]),
      origin: z.enum(["builtin", "project", "user"]),
      argumentHint: z.string().nullable(),
    }),
    z.object({ kind: z.literal("plugin"), pluginId: id, itemId: id, icon: z.string().nullish() }),
    z.object({ kind: z.literal("attachment"), path: id }),
  ])
  .and(z.object({ label: z.string() }));
const mention = z.object({ start: z.int().nonnegative(), end: z.int().positive(), resource });
const file = z.object({ path: id, hostId: id.optional(), sourceProjectId: id.optional() });
const input = z
  .array(
    z.discriminatedUnion("type", [
      z.object({ type: z.literal("text"), text: id, mentions: z.array(mention) }),
      file.extend({ type: z.literal("localImage") }),
      file.extend({
        type: z.literal("localFile"),
        name: z.string().optional(),
        sizeBytes: z.int().nonnegative().optional(),
        mimeType: z.string().optional(),
      }),
    ]),
  )
  .min(1);
const moveRequest = place
  .extend({
    expectedUpdatedAt: z.int().nonnegative(),
    to,
    input: input.optional(),
    model: id.optional(),
    reasoningLevel: id.optional(),
    serviceTier: id.optional(),
    permissionMode: z.enum(["auto", "full", "accept-edits"]).optional(),
  })
  .strict();

export const rpcContract = defineRpcContract({
  move: { input: moveRequest, output: z.object({ id, to, warning: z.string().nullable() }) },
});

// An unfinished copy must never become a second automatic send, even on an idle thread.
const PARKED = Date.UTC(9999, 0, 1);
const conflict = (message: string) => new Refusal({ code: "conflict", message });

type Move = z.infer<typeof moveRequest>;
type Client = {
  threads: Pick<PluginBbSdk["threads"], "send" | "queuedMessages">;
  plugins: Pick<PluginBbSdk["plugins"], "list">;
};

function requireSource(rows: Message[], request: Move) {
  const row = rows.find((item) => item.id === request.queuedMessageId);
  if (
    !row ||
    row.threadId !== request.threadId ||
    row.updatedAt !== request.expectedUpdatedAt ||
    destination(rows, row.id) !== request.to
  ) {
    throw conflict("The message changed or is grouped. Reopen the editor and try again.");
  }
  return row;
}

export async function moveMessage(sdk: Client, request: Move, userId: string) {
  const { threadId, queuedMessageId, to } = request;
  const queue = sdk.threads.queuedMessages;
  const source = { threadId, queuedMessageId };
  const row = requireSource(await queue.list({ threadId }), request);
  if ("senderUserId" in row && row.senderUserId && row.senderUserId !== userId) {
    throw new Refusal({ code: "forbidden", message: "Only the author can move this message." });
  }
  const content = request.input ?? row.content;
  if (
    !content.length ||
    row.content.some((block) => block.visibility === "agent-only" || block.type === "image") ||
    content.some(
      (block) =>
        block.type === "text" &&
        block.mentions.some(
          ({ resource }) =>
            resource.kind === "command" &&
            resource.origin === "builtin" &&
            resource.name === "clear",
        ),
    )
  ) {
    throw conflict("This message contains content that cannot be moved safely.");
  }
  if (to === "draft") {
    const { plugins } = await sdk.plugins.list();
    if (!plugins.some((p) => p.id === "drafts" && p.enabled && p.status === "running")) {
      throw conflict("Enable the built-in Drafts plugin first.");
    }
  }
  await queue.experimental_holdForEdit(source);
  const result = await sdk.threads.send({
    threadId,
    input: content,
    mode: "queue-if-active",
    sendAt: PARKED,
    model: request.model ?? row.model,
    permissionMode: request.permissionMode ?? row.permissionMode,
    reasoningLevel: request.reasoningLevel ?? row.reasoningLevel,
    serviceTier: request.serviceTier ?? row.serviceTier,
    ...(to === "draft"
      ? { pluginSubmission: { pluginId: "drafts", data: { kind: "draft" } } }
      : {}),
  });
  if (result.delivery !== "queued")
    throw conflict("Unexpected delivery. Check the thread before retrying.");
  const copy = result.queuedMessage;
  const target = { threadId, queuedMessageId: copy.id };
  const sameCopy = (item: Message | undefined) =>
    item &&
    item.sendAt === PARKED &&
    isDeepStrictEqual({ ...item, updatedAt: copy.updatedAt }, copy);
  let version = copy.updatedAt;
  let deletingSource = false;
  try {
    const held = copy.waitingOn?.kind === "plugin" && copy.waitingOn.pluginId === "drafts";
    if (copy.sendAt !== PARKED || held !== (to === "draft"))
      throw conflict("Drafts did not accept the move.");
    let rows = await queue.list({ threadId });
    requireSource(rows, request);
    if (!sameCopy(rows.find((item) => item.id === copy.id))) {
      throw conflict("The staged message changed. Check the queue before retrying.");
    }
    const next = rows[rows.findIndex((item) => item.id === queuedMessageId) + 1];
    if (next && next.id !== copy.id) {
      rows = await queue.reorder({
        ...target,
        previousQueuedMessageId: queuedMessageId,
        nextQueuedMessageId: next.id,
      });
      requireSource(rows, request);
    }
    const index = rows.findIndex((item) => item.id === copy.id);
    const staged = rows[index];
    if (rows[index - 1]?.id !== queuedMessageId || !sameCopy(staged))
      throw conflict("The queue changed during the move.");
    version = staged.updatedAt;
    deletingSource = true;
    await queue.delete(source);
  } catch (error) {
    const rows = await queue.list({ threadId });
    const staged = rows.find((item) => item.id === copy.id);
    if (!sameCopy(staged)) throw conflict("The copy changed. Check both messages before retrying.");
    if (rows.some((item) => item.id === queuedMessageId)) {
      await queue.delete(target);
      throw error;
    }
    // A lost DELETE response does not mean it failed. Never remove the only surviving copy.
    if (!deletingSource)
      throw conflict("The original disappeared. Check the scheduled copy before retrying.");
  }
  const sendAt = row.sendAt !== null && row.sendAt > Date.now() ? row.sendAt : null;
  try {
    const restored = await queue.update({ ...target, expectedUpdatedAt: version, sendAt });
    if (
      to === "draft" &&
      !(restored.waitingOn?.kind === "plugin" && restored.waitingOn.pluginId === "drafts")
    ) {
      return {
        id: copy.id,
        to,
        warning: "Drafts stopped holding the message. Check the queue immediately.",
      };
    }
    return { id: copy.id, to, warning: null };
  } catch {
    return {
      id: copy.id,
      to,
      warning:
        "Message moved. Check its send time before retrying: the temporary schedule may still be set.",
    };
  }
}

export default function plugin(bb: BbPluginApi) {
  const moving = new Set<string>();
  bb.rpc.register(rpcContract, {
    async move(request, { experimental_user }) {
      const { queuedMessageId } = request;
      if (moving.has(queuedMessageId)) throw conflict("This message is already moving.");
      moving.add(queuedMessageId);
      try {
        return await moveMessage(bb.sdk, request, experimental_user.id);
      } finally {
        moving.delete(queuedMessageId);
      }
    },
  });
}
