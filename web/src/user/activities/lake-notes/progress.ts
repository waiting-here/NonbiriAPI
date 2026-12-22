import type { ControllerStatus } from './controller';

// The in-game overlay and the controls below it must offer the same recovery.
export function castProgress(status: ControllerStatus, closed: boolean) {
  switch (status) {
    case 'running':
      return { hint: 'autoSave', action: 'pause' } as const;
    case 'saving':
      return { hint: 'saving', action: 'pause' } as const;
    case 'checking':
      return { hint: 'checking', action: 'checking' } as const;
    case 'unknown':
      return { hint: 'saveUnknown', action: 'retry' } as const;
    case 'conflict':
      return { hint: 'controllerLost', action: 'checkSaved' } as const;
    case 'readFailed':
    case 'saveFailed':
      return { hint: status, action: 'checkSaved' } as const;
    case 'terminal':
      return { hint: 'saved', action: null } as const;
    case 'partial':
      return closed
        ? ({ hint: 'partialClosed', action: 'checkSaved' } as const)
        : ({ hint: 'partialSave', action: 'resume' } as const);
    case 'readonly':
    case 'paused':
      if (closed) return { hint: 'closedCast', action: 'checkSaved' } as const;
      return status === 'paused'
        ? ({ hint: 'pausedSaved', action: 'resume' } as const)
        : ({ hint: 'takeOverHint', action: 'takeOver' } as const);
  }
}
