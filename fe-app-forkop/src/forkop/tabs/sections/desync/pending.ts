export interface PendingOperation {
  current: () => boolean;
  finish: () => void;
}

// Only the latest operation owns the blocker; edits can invalidate it immediately.
export function createPending() {
  let active: PendingOperation | undefined;
  return {
    isPending: () => active?.current() ?? false,
    begin(current: () => boolean): PendingOperation {
      const operation = {
        current,
        finish: () => {
          if (active === operation) active = undefined;
        },
      };
      active = operation;
      return operation;
    },
  };
}
