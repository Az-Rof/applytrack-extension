// Observe Glints recommendation submissions that the signed-in page sends.
// This only reads the response to a request made by Glints; it never submits
// or replays an application.
(() => {
  const channel = "applytrack:glints-submitted";

  function recommendationPage() {
    return /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/){0,2}(?:opportunities\/)?jobs\/recommended(?:\/|$)/i.test(location.pathname);
  }

  function submissionId(raw, method) {
    if (!recommendationPage() || String(method ?? "").toUpperCase() !== "POST") return;
    try {
      const url = new URL(raw, location.href);
      if (url.origin !== location.origin) return;
      return url.pathname.match(/^\/api\/v2\/v2\/jobs\/([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})\/applications\/?$/i)?.[1]?.toLowerCase();
    } catch {
      return;
    }
  }

  function publish(id, response) {
    if (!response.ok || response.status < 200 || response.status >= 300) return;
    void response.clone().json().then((json) => {
      const data = json?.data;
      if (typeof data?.JobId !== "string" || data.JobId.toLowerCase() !== id ||
        typeof data.id !== "string" || !data.id || !Number.isFinite(Date.parse(data.createdAt))) return;
      window.postMessage({
        type: channel, jobId: id, applicationId: data.id,
        appliedAt: new Date(data.createdAt).toISOString(),
      }, location.origin);
    }).catch(() => {});
  }

  const originalFetch = window.fetch;
  window.fetch = function (...args) {
    const input = args[0];
    const url = input instanceof Request ? input.url : input;
    const method = args[1]?.method ?? (input instanceof Request ? input.method : undefined);
    const id = submissionId(url, method);
    const result = originalFetch.apply(this, args);
    if (id) void result.then((response) => publish(id, response)).catch(() => {});
    return result;
  };

  const openedRequests = new WeakMap();
  const originalOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (...args) {
    const result = originalOpen.apply(this, args);
    openedRequests.set(this, submissionId(args[1], args[0]));
    return result;
  };
  const originalSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function (...args) {
    const id = openedRequests.get(this);
    if (id) this.addEventListener("load", () => {
      if (this.status < 200 || this.status >= 300) return;
      try {
        const data = (this.responseType === "json" ? this.response : JSON.parse(this.responseText))?.data;
        if (typeof data?.JobId !== "string" || data.JobId.toLowerCase() !== id ||
          typeof data.id !== "string" || !data.id || !Number.isFinite(Date.parse(data.createdAt))) return;
        window.postMessage({
          type: channel, jobId: id, applicationId: data.id,
          appliedAt: new Date(data.createdAt).toISOString(),
        }, location.origin);
      } catch {
        // Ignore non-JSON or incomplete responses.
      }
    }, { once: true });
    return originalSend.apply(this, args);
  };
})();
