/**
 * Creates a serialized, failure-isolated startup lifecycle for extension engines.
 * Each step is idempotent and must check the permissions/APIs it needs itself.
 */
export function createStartupReconciler(steps, { onError = () => {} } = {}) {
  if (!Array.isArray(steps) || steps.length === 0) {
    throw new TypeError('At least one startup step is required.');
  }

  const names = new Set();
  const normalized = steps.map((step) => {
    if (!step || typeof step.name !== 'string' || !step.name.trim()
      || typeof step.run !== 'function') {
      throw new TypeError('Every startup step requires a non-empty name and run function.');
    }
    if (names.has(step.name)) throw new Error(`Duplicate startup step: ${step.name}`);
    names.add(step.name);
    return { name: step.name, run: step.run };
  });

  let queue = Promise.resolve();

  return function reconcile(reason = 'startup') {
    const operation = queue.then(async () => {
      const results = {};
      const failures = [];

      for (const step of normalized) {
        try {
          results[step.name] = { ok: true, value: await step.run(reason) };
        } catch (error) {
          const message = String(error?.message ?? 'Startup step failed.').slice(0, 240);
          results[step.name] = { ok: false, error: message };
          failures.push(step.name);
          try { onError({ name: step.name, reason, error }); } catch { /* logging cannot stop later services */ }
        }
      }

      return { reason, ok: failures.length === 0, results, failed: failures };
    });

    // A failed step never poisons the queue or suppresses a later permission/startup event.
    queue = operation.then(() => undefined, () => undefined);
    return operation;
  };
}