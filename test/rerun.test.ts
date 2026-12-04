// A currency change during a seller refresh or price check must not be lost.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rerunnable } from '../server/rerun.js';

test('a request during a run queues exactly one more run afterwards', async () => {
  let running = false;
  let runs = 0;
  let finish!: () => void;
  const start = () => {
    running = true;
    runs++;
    return new Promise<void>((r) => (finish = r)).finally(() => (running = false));
  };
  const kick = rerunnable(start, () => running);
  kick(); // starts run 1
  kick(); // during run 1: remembered
  kick(); // still just one extra
  assert.equal(runs, 1);
  finish();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(runs, 2, 'the queued request ran');
  finish();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(runs, 2, 'and only once');
});

test('a failed run still lets a queued request run', async () => {
  let running = false;
  let runs = 0;
  let fail!: (e: Error) => void;
  const errors: unknown[] = [];
  const kick = rerunnable(
    () => {
      running = true;
      runs++;
      return new Promise<void>((_, rej) => (fail = rej)).finally(() => (running = false));
    },
    () => running,
    (e) => errors.push(e),
  );
  kick();
  kick();
  fail(new Error('Discogs down'));
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(runs, 2);
  assert.equal(errors.length, 1);
});
