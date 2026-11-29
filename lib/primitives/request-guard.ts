/**
 * Layer-0 pure request-race guard and AbortController supersession primitive.
 * Ensures out-of-order, superseded, or post-unmount async responses never clobber UI state.
 */

export interface RequestToken {
  readonly id: number;
  readonly signal: AbortSignal;
  isCurrent(): boolean;
}

export interface LatestRequestGuard {
  begin(): RequestToken;
  isCurrent(id: number): boolean;
  cancel(): void;
  getActiveId(): number;
}

export function createLatestRequestGuard(): LatestRequestGuard {
  let sequenceId = 0;
  let activeController: AbortController | null = null;

  const abortActive = () => {
    if (activeController && !activeController.signal.aborted) {
      activeController.abort();
    }
    activeController = null;
  };

  return {
    begin(): RequestToken {
      abortActive();
      sequenceId += 1;
      const tokenId = sequenceId;
      const controller = new AbortController();
      activeController = controller;

      return {
        id: tokenId,
        signal: controller.signal,
        isCurrent: () => tokenId === sequenceId && !controller.signal.aborted,
      };
    },

    isCurrent(id: number): boolean {
      return id === sequenceId && !(activeController?.signal.aborted ?? false);
    },

    cancel(): void {
      sequenceId += 1;
      abortActive();
    },

    getActiveId(): number {
      return sequenceId;
    },
  };
}
