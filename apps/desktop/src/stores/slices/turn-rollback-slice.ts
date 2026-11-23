import i18n from "i18next";
import { api } from "../../lib/api";
import { sessionAllows } from "../../lib/remote-session-safety";
import {
  activeRollbackFiles,
  planLastTurnRollback,
  rollbackAnchorId,
  type TurnRollbackFile,
  type TurnRollbackScope,
} from "../../lib/turn-rollback";
import { withReviewChangeState } from "../../lib/workspace-review";
import type { AppState } from "../app-state";
import type { StoreAccess } from "./types";

export type TurnRollbackSliceDependencies = StoreAccess;

/**
 * Undo the most recent turn in place.
 *
 * The conversation is always rolled back; files are restored only when the
 * caller asks for it. Nothing creates a new session, so the untouched prefix
 * of the conversation keeps its provider cache.
 *
 * File restoration runs before the messages are deleted because the host
 * resolves a file's snapshot chain from the transcript. A conflict stops the
 * sequence before the conversation is touched.
 */
export function createTurnRollbackSlice({
  get,
  set,
}: TurnRollbackSliceDependencies): Pick<AppState, "rollbackLastTurn"> {
  const restoreFiles = async (
    sessionId: string,
    files: readonly TurnRollbackFile[],
  ): Promise<number | null> => {
    let restored = 0;
    for (const file of [...files].reverse()) {
      const snapshotId = rollbackAnchorId(file);
      if (!snapshotId) continue;
      try {
        const result = await api.workspaceReviewRollbackFile({
          sessionId,
          snapshotId,
        });
        if (
          result.status !== "rolledBack" &&
          result.status !== "alreadyRolledBack"
        ) {
          get().showToast(
            i18n.t(
              result.status === "conflict"
                ? "panel.review.rollbackConflict"
                : "panel.review.rollbackUnavailable",
            ),
            { variant: "warning" },
          );
          return null;
        }
        const marked = new Set(file.messageIds);
        set((current) =>
          current.activeSessionId === sessionId
            ? {
                messages: current.messages.map((message) =>
                  marked.has(message.id)
                    ? withReviewChangeState(message, "rolledBack")
                    : message,
                ),
              }
            : {},
        );
        restored += 1;
      } catch {
        get().showToast(i18n.t("panel.review.rollbackError"), {
          variant: "error",
        });
        return null;
      }
    }
    return restored;
  };

  return {
    rollbackLastTurn: async (scope: TurnRollbackScope) => {
      const state = get();
      const sessionId = state.activeSessionId;
      if (!sessionId || state.isRunning) return false;
      const session = state.sessions.find((item) => item.id === sessionId);
      if (!sessionAllows(session ?? { id: sessionId }, "canEditMessages")) {
        return false;
      }

      const plan = planLastTurnRollback(state.messages);
      if (!plan) {
        get().showToast(i18n.t("chat.rollbackNothing"), { variant: "warning" });
        return false;
      }
      const files = activeRollbackFiles(plan);
      const wantsFiles = scope !== "conversation" && files.length > 0;

      let restored = 0;
      if (wantsFiles) {
        const count = await restoreFiles(sessionId, files);
        if (count === null) return false;
        restored = count;
      }

      await get().deleteMessage(plan.userMessageId);
      if (get().messages.some((message) => message.id === plan.userMessageId)) {
        get().showToast(i18n.t("chat.rollbackFailed"), { variant: "error" });
        return false;
      }

      get().showToast(
        restored > 0
          ? i18n.t("chat.rollbackDoneWithFiles", { count: restored })
          : i18n.t("chat.rollbackDone"),
        { variant: "success" },
      );
      return true;
    },
  };
}
