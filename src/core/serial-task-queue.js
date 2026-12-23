/** Serialize cross-feature mutations while allowing the queue to recover after failure. */
export class SerialTaskQueue {
  constructor() {
    this.tail = Promise.resolve();
  }

  run(operation) {
    if (typeof operation !== 'function') throw new TypeError('Queue operation must be a function.');
    const result = this.tail.then(operation);
    this.tail = result.catch(() => {});
    return result;
  }
}
