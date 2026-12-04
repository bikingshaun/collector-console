/**
 * For jobs that join the run already in progress (price sweep, seller refresh):
 * a request that arrives mid-run would otherwise be lost, e.g. a currency change
 * while a refresh is running, leaving its results in the old currency. This
 * remembers the request and starts exactly one more run when the current one ends.
 */
export function rerunnable(start: () => Promise<unknown>, isRunning: () => boolean, onError: (e: unknown) => void = () => {}) {
  let pending = false;
  const kick = (): void => {
    if (isRunning()) {
      pending = true;
      return;
    }
    start()
      .catch(onError)
      .finally(() => {
        if (pending) {
          pending = false;
          kick();
        }
      });
  };
  return kick;
}
