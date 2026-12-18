export interface Attempt<T> {
  input: T;
  started: number;
  clock: number;
}

export function startAttempt<T>(input: T): Attempt<T> {
  return { input, started: Math.floor(Date.now() / 1000), clock: performance.now() };
}

const lifetime = 24 * 60 * 60;
export function withinWindow(original: Attempt<unknown>) {
  const seconds = Math.floor(Date.now() / 1000) - original.started;
  return seconds >= 0 && seconds < lifetime && performance.now() - original.clock < lifetime * 1000;
}
