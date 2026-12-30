// @vitest-environment jsdom
import { fireEvent, waitFor } from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { makeQueueEntry } from "@get-bb/plugin-sdk/testing";
import { editorInput, type Message } from "./queue";
import plugin, { moveMessage, rpcContract } from "./server";
import type { BbPluginApi } from "@get-bb/plugin-sdk";

const wait = { kind: "plugin", pluginId: "drafts", reason: "Draft" } as const;
const source = makeQueueEntry({ id: "source", waitingOn: wait, updatedAt: 10 });
const request = {
  threadId: source.threadId,
  queuedMessageId: source.id,
  to: "queue",
  expectedUpdatedAt: 10,
} as const;

function setup() {
  let rows = [source, makeQueueEntry({ id: "after", waitingOn: { kind: "thread-busy" } })];
  const queue = {
    list: vi.fn(async () => rows),
    experimental_holdForEdit: vi.fn(async () => ({ leaseMs: 120000 })),
    delete: vi.fn(async ({ queuedMessageId }: { queuedMessageId: string }) => {
      rows = rows.filter((row) => row.id !== queuedMessageId);
      return { ok: true, progress: "complete" } as const;
    }),
    reorder: vi.fn(
      async ({
        queuedMessageId,
        previousQueuedMessageId,
      }: {
        queuedMessageId: string;
        previousQueuedMessageId: string | null;
      }) => {
        const copy = rows.find((row) => row.id === queuedMessageId)!;
        rows = rows.filter((item) => item.id !== queuedMessageId);
        rows.splice(rows.findIndex((item) => item.id === previousQueuedMessageId) + 1, 0, {
          ...copy,
          updatedAt: 20,
        });
        return rows;
      },
    ),
    update: vi.fn(
      async ({
        queuedMessageId,
        expectedUpdatedAt,
        sendAt,
      }: {
        queuedMessageId: string;
        expectedUpdatedAt: number;
        sendAt?: number | null;
      }) => {
        const i = rows.findIndex((item) => item.id === queuedMessageId);
        if (rows[i].updatedAt !== expectedUpdatedAt) throw new Error("stale");
        rows[i] = {
          ...rows[i],
          sendAt: sendAt ?? null,
          waitingOn: rows[i].waitingOn?.kind === "plugin" ? wait : null,
        };
        return rows[i];
      },
    ),
  };
  const send = vi.fn(async (args: Parameters<BbPluginApi["sdk"]["threads"]["send"]>[0]) => {
    if (!args.sendAt || args.sendAt < Date.now() || args.mode !== "queue-if-active")
      throw new Error("unprotected send");
    const held = args.pluginSubmission?.pluginId === "drafts";
    const copy = makeQueueEntry({
      id: "copy",
      content: args.input,
      model: args.model,
      sendAt: args.sendAt,
      waitingOn: held ? wait : { kind: "time" },
    });
    rows.push(copy);
    return { ok: true, delivery: "queued", queuedMessage: copy } as const;
  });
  const sdk = {
    threads: { queuedMessages: queue, send },
    plugins: {
      list: vi.fn(async () => ({ plugins: [{ id: "drafts", enabled: true, status: "running" }] })),
    },
  } as unknown as BbPluginApi["sdk"];
  return { queue, send, sdk, rows: () => rows };
}

describe("safe moves", () => {
  it("queues edited text in place and only arms the new row after removal", async () => {
    const { sdk, rows, queue } = setup();
    const input = editorInput({
      text: "  Release @notes",
      mentions: [
        {
          kind: "plugin",
          pluginId: "docs",
          label: "notes",
          provider: "pages",
          id: "17",
          from: 10,
          to: 16,
        },
      ],
      attachments: [{ type: "localFile", path: "uploads/spec.md", name: "spec.md", sizeBytes: 42 }],
    });
    const result = await moveMessage(sdk, { ...request, model: "gpt-5", input }, "owner");
    expect(result.warning).toBeNull();
    expect(rows().map((row) => row.id)).toEqual(["copy", "after"]);
    expect(rows()[0]).toMatchObject({
      model: "gpt-5",
      sendAt: null,
      waitingOn: null,
      content: [
        {
          text: "Release @notes",
          mentions: [{ start: 8, end: 14, resource: { itemId: "pages:17" } }],
        },
        { path: "uploads/spec.md", sizeBytes: 42 },
      ],
    });
    expect(queue.delete.mock.invocationCallOrder[0]).toBeLessThan(
      queue.update.mock.invocationCallOrder[0],
    );
  });
  it("keeps a real Drafts hold and a future schedule", async () => {
    const { sdk, rows, send } = setup();
    const sendAt = Date.now() + 60000;
    rows()[0] = { ...source, waitingOn: { kind: "time" }, sendAt };
    await moveMessage(sdk, { ...request, to: "draft" }, "owner");
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        pluginSubmission: { pluginId: "drafts", data: { kind: "draft" } },
      }),
    );
    expect(rows()[0]).toMatchObject({ waitingOn: wait, sendAt });
  });
  it("does not send if Drafts is disabled or fails to take ownership", async () => {
    const { sdk, rows, send } = setup();
    rows()[0] = { ...source, waitingOn: null };
    const toDraft = { ...request, to: "draft" } as const;
    vi.mocked(sdk.plugins.list).mockResolvedValueOnce({ plugins: [] });
    await expect(moveMessage(sdk, toDraft, "owner")).rejects.toThrow(/Enable/);
    expect(send).not.toHaveBeenCalled();
    send.mockImplementationOnce(async (args) => {
      const copy = makeQueueEntry({
        id: "unclaimed",
        sendAt: args.sendAt,
        waitingOn: { kind: "time" },
      });
      rows().push(copy);
      return { ok: true, delivery: "queued", queuedMessage: copy };
    });
    await expect(moveMessage(sdk, toDraft, "owner")).rejects.toThrow(/did not accept/);
    expect(rows().map((item) => item.id)).toEqual([source.id, "after"]);
  });
  it("never runs a clear command through the send endpoint", async () => {
    const { sdk, send } = setup();
    const input = editorInput({
      text: "/clear",
      mentions: [
        {
          kind: "command",
          trigger: "/",
          source: "command",
          origin: "builtin",
          name: "clear",
          label: "clear",
          from: 0,
          to: 6,
          argumentHint: null,
        },
      ],
      attachments: [],
    });
    await expect(moveMessage(sdk, { ...request, input }, "owner")).rejects.toThrow(/safely/);
    expect(send).not.toHaveBeenCalled();
  });
  it.each(["delete", "reorder"] as const)(
    "rolls back a failed %s without losing the original",
    async (op) => {
      const { sdk, rows, queue } = setup();
      queue[op].mockRejectedValueOnce(new Error("conflict"));
      await expect(moveMessage(sdk, request, "owner")).rejects.toThrow("conflict");
      expect(rows().map((row) => row.id)).toEqual(["source", "after"]);
      expect(queue.update).not.toHaveBeenCalled();
    },
  );
  it("does not roll back the only copy if the delete response was lost", async () => {
    const { sdk, rows, queue } = setup();
    queue.delete.mockImplementationOnce(async () => {
      rows().shift();
      throw new Error("timeout");
    });
    await moveMessage(sdk, request, "owner");
    expect(rows()[0]).toMatchObject({ id: "copy", sendAt: null });
  });
  it("keeps a parked replacement and warns if restoring the schedule fails", async () => {
    const { sdk, rows, queue } = setup();
    queue.update.mockRejectedValueOnce(new Error("offline"));
    expect((await moveMessage(sdk, request, "owner")).warning).toMatch(/send time/);
    expect(rows()[0].sendAt).toBeGreaterThan(Date.now());
  });
  it("refuses stale, foreign, grouped and other-plugin messages without creating anything", async () => {
    const { sdk, rows, send } = setup();
    for (const change of [
      { updatedAt: 11 },
      { senderUserId: "other" },
      { groupWithNext: true },
      { waitingOn: { ...wait, pluginId: "different" } },
    ]) {
      rows()[0] = { ...source, ...change };
      await expect(moveMessage(sdk, request, "owner")).rejects.toThrow();
    }
    expect(send).not.toHaveBeenCalled();
  });
  it("serializes moves of one source across clients", async () => {
    const { sdk, send } = setup();
    let move!: (
      input: typeof request,
      ctx: { experimental_user: { id: string } },
    ) => Promise<unknown>;
    plugin({
      sdk,
      rpc: {
        register: (_: unknown, handlers: { move: typeof move }) => {
          move = handlers.move;
        },
      },
    } as unknown as BbPluginApi);
    const ctx = { experimental_user: { id: "owner" } };
    const first = move(request, ctx);
    await expect(move(request, ctx)).rejects.toThrow(/already moving/);
    await first;
    expect(send).toHaveBeenCalledOnce();
  });
});

it.each([true, false])("keeps unsaved editor changes on RPC rejection (draft=%s)", async (held) => {
  const app = await loadPluginApp(() => import("./app"));
  const row: Message = { ...source, waitingOn: held ? wait : { kind: "thread-busy" } };
  const move = vi.fn(async () => {
    throw new Error("conflict");
  });
  const slot = renderSlot<{}, typeof rpcContract>(
    app.composerCustomizations[0].banners![0],
    {},
    {
      composer: {
        scope: {
          kind: "queued-message",
          threadId: row.threadId,
          queuedMessageId: row.id,
          projectId: "project",
          environmentId: null,
        },
        text: "Original",
        attachments: [{ type: "localImage", path: "photo.jpg", name: "photo.jpg" }],
      },
      sdk: { threads: { queuedMessages: { list: async () => [row] } } },
      experimental_rpcContract: rpcContract,
      rpc: { move },
    },
  );
  onTestFinished(() => slot.lifecycle.unmount());
  const button = await slot.findByRole("button", {
    name: held ? "Move to queue" : "Move to drafts",
  });
  await slot.behavior.setComposerText("Edited");
  fireEvent.click(button);
  await waitFor(() =>
    expect(move).toHaveBeenCalledWith(
      expect.objectContaining({
        to: held ? "queue" : "draft",
        input: [
          { type: "text", text: "Edited", mentions: [] },
          { type: "localImage", path: "photo.jpg" },
        ],
      }),
    ),
  );
  expect(slot.inspection.composer.draft.text).toBe("Edited");
  expect(slot.inspection.composer.inputLocked).toBe(false);
});
