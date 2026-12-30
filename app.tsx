import { useEffect, useRef, useState } from "react";
import {
  definePluginApp,
  useComposer,
  useRpc,
  useSdk,
  type PluginComposerApi,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import { Button } from "./components/ui/button";
import { Icon } from "./components/ui/icon";
import { destination, editorInput, type Destination } from "./queue";
import type { rpcContract } from "./server";

function MoveBanner() {
  const composer = useComposer();
  const scope = composer.scope;
  return scope.kind === "queued-message" ? (
    <MoveEditor
      key={composer.key}
      composer={composer}
      threadId={scope.threadId}
      queuedMessageId={scope.queuedMessageId}
    />
  ) : null;
}

function MoveEditor({
  composer,
  threadId,
  queuedMessageId,
}: {
  composer: PluginComposerApi;
  threadId: string;
  queuedMessageId: string;
}) {
  const sdk = useSdk();
  const rpc = useRpc<typeof rpcContract>();
  const [initial] = useState(() => composer.draft);
  const [target, setTarget] = useState<{ to: Destination; expectedUpdatedAt: number } | null>(null);
  const [pending, setPending] = useState(false);
  const [finished, setFinished] = useState(false);
  const busy = useRef(false);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    sdk.threads.queuedMessages
      .list({ threadId, signal })
      .then((rows) => {
        const row = rows.find((item) => item.id === queuedMessageId);
        const to = destination(rows, queuedMessageId);
        if (row && to && !signal.aborted) setTarget({ to, expectedUpdatedAt: row.updatedAt });
      })
      .catch(() => {
        if (!signal.aborted) toast.error("Could not load the queued message");
      });
    return () => controller.abort();
  }, [sdk, threadId, queuedMessageId]);

  if (!target || finished) return null;
  const { to, expectedUpdatedAt } = target;
  const toQueue = to === "queue";
  async function move() {
    if (busy.current || composer.isSubmittingBlocked || composer.isEmpty) return;
    const draft = composer.draft;
    const { model, permissionMode, reasoningLevel, serviceTier } = composer.selection ?? {};
    busy.current = true;
    setPending(true);
    composer.setInputLock(true);
    try {
      // bb recovers dirty edits into the main composer when a row disappears.
      const edited = draft !== initial;
      if (edited) composer.replace(initial);
      const moved = await rpc.call("move", {
        threadId,
        queuedMessageId,
        to,
        expectedUpdatedAt,
        ...(edited ? { input: editorInput(draft) } : {}),
        ...(model ? { model } : {}),
        ...(permissionMode ? { permissionMode } : {}),
        ...(reasoningLevel ? { reasoningLevel } : {}),
        ...(serviceTier ? { serviceTier } : {}),
      });
      setFinished(true);
      if (moved.warning) toast.warning(moved.warning);
      else toast.success(toQueue ? "Moved to queue" : "Moved to drafts");
    } catch (error) {
      if (draft !== initial) {
        try {
          composer.replace(draft);
        } catch {
          toast.warning("The editor closed during the move. Check the queue before retrying.");
          return;
        }
      }
      toast.error("Could not confirm the move", {
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      composer.setInputLock(false);
      busy.current = false;
      setPending(false);
    }
  }
  return (
    <div className="flex min-w-0 items-center justify-between gap-2 px-1 text-xs text-muted-foreground">
      <span className="truncate">{toQueue ? "Held by Drafts" : "Queued"}</span>
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="shrink-0 gap-1.5 px-2 text-foreground"
        onClick={() => void move()}
        disabled={pending || composer.isSubmittingBlocked || composer.isEmpty}
      >
        <Icon name={toQueue ? "ListTodo" : "EditFile"} aria-hidden />
        {pending ? "Moving…" : toQueue ? "Move to queue" : "Move to drafts"}
      </Button>
    </div>
  );
}

export default definePluginApp((app) => {
  app.composer.customize({
    id: "move",
    scopes: ["queued-message"],
    banners: [{ id: "destination", chrome: "bare", component: MoveBanner }],
  });
});
