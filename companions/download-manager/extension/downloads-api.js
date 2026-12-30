const NO_CALLBACK_METHODS = new Set(['show', 'showDefaultFolder']);

/**
 * Bridges Chrome's callback API and Promise-capable browser implementations.
 * The method is invoked immediately, which preserves the user gesture needed
 * by actions such as downloads.show().
 */
export function invokeDownloadsMethod(downloadsApi, runtimeApi, methodName, args = []) {
  const method = downloadsApi?.[methodName];
  if (typeof method !== 'function') {
    return Promise.reject(new Error(`The browser does not support downloads.${methodName}().`));
  }

  if (NO_CALLBACK_METHODS.has(methodName)) {
    try {
      const result = method.apply(downloadsApi, args);
      return result && typeof result.then === 'function' ? result : Promise.resolve(result);
    } catch (error) {
      return Promise.reject(error);
    }
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (handler, value) => {
      if (settled) return;
      settled = true;
      handler(value);
    };
    const callback = (value) => {
      const lastError = runtimeApi?.lastError;
      if (lastError) {
        finish(reject, new Error(lastError.message || `downloads.${methodName}() failed.`));
      } else {
        finish(resolve, value);
      }
    };

    try {
      const result = method.apply(downloadsApi, [...args, callback]);
      if (result && typeof result.then === 'function') {
        result.then((value) => finish(resolve, value), (error) => finish(reject, error));
      } else if (result !== undefined) {
        finish(resolve, result);
      }
    } catch (error) {
      finish(reject, error);
    }
  });
}
