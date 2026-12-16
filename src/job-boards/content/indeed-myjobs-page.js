// Observe the My jobs requests Indeed already makes in this tab.
(() => {
  function jobRequest(rawUrl, method) {
    try {
      const url = new URL(rawUrl, location.href);
      if (url.origin !== location.origin) return;
      const verb = method.toUpperCase();
      if (verb === "GET" && url.pathname === "/api/v1/appStatusJobs" && url.searchParams.get("type") !== "SAVED") {
        return { list: true };
      }
      if (verb === "PATCH") {
        const key = url.pathname.match(/^\/api\/v1\/savedJobs\/([a-f0-9]{16})\/?$/i)?.[1];
        if (key) return { jobKey: key.toLowerCase() };
      }
    } catch {
      // Ignore unrelated or malformed requests.
    }
  }

  function publishList(data) {
    if (data?.success !== true || !Array.isArray(data.body?.appStatusJobs)) return;
    const jobs = data.body.appStatusJobs.flatMap((row) => {
      if (typeof row?.jobKey !== "string" || !/^[a-f0-9]{16}$/i.test(row.jobKey)) return [];
      const reported = row.statuses?.selfReportedStatus;
      const candidateStatus = row.statuses?.candidateStatus;
      const reviewedAt = candidateStatus?.status === "REVIEWED" && Number.isFinite(candidateStatus.timestamp)
        ? new Date(candidateStatus.timestamp) : null;
      const applicationViewedAt = reviewedAt && Number.isFinite(reviewedAt.getTime())
        ? reviewedAt.toISOString() : undefined;
      const cleared = reported?.status === "UNSET";
      const explicitReset = cleared && Number.isFinite(row.applyTime) &&
        reported.timestamp > row.applyTime;
      const status = explicitReset ? row.statuses?.candidateStatus?.status :
        cleared ? "APPLIED" : reported?.status;
      return [{
        jobKey: row.jobKey.toLowerCase(),
        ...(typeof row.jobExpired === "boolean" ? { jobClosed: row.jobExpired } : {}),
        jobUrl: typeof row.jobUrl === "string" ? row.jobUrl.slice(0, 1000) : "",
        status: typeof status === "string" ? status.slice(0, 50) : "",
        explicitReset,
        applyTime: Number.isFinite(row.applyTime) ? row.applyTime : null,
        isSubmitted: row.indeedApplyable === true && row.hasIaAppId === true &&
          row.applicationStatus === "DELIVERY_SUCCESS",
        candidateReviewed: candidateStatus?.status === "REVIEWED",
        ...(applicationViewedAt ? { applicationViewedAt } : {}),
        timestamp: Number.isFinite(reported?.timestamp) ? reported.timestamp : 0,
        jobTitle: typeof row.jobTitle === "string" ? row.jobTitle.trim().slice(0, 200) : "",
        companyName: typeof row.company?.name === "string" ? row.company.name.trim().slice(0, 200) : "",
        location: typeof row.location === "string" ? row.location.trim().slice(0, 200) : "",
      }];
    });
    window.postMessage({ type: "applytrack:indeed-myjobs", jobs }, location.origin);
  }

  function publishUpdate(data, jobKey, rawBody) {
    if (data?.success !== true || typeof rawBody !== "string") return;
    let body;
    try { body = JSON.parse(rawBody); } catch { return; }
    const reported = body?.statuses?.selfReportedStatus;
    const explicitReset = reported?.status === "UNSET" && body?.prevAppStatusSource === "SELF_REPORTED" &&
      body?.newAppStatusSource === "CANDIDATE";
    const selfReported = body?.newAppStatusSource === "SELF_REPORTED" &&
      reported?.status === body.newAppStatusState;
    const status = body?.newAppStatusState;
    if ((!explicitReset && !selfReported) || typeof status !== "string" || !/^[A-Z_]{1,50}$/.test(status)) return;
    window.postMessage({
      type: "applytrack:indeed-myjobs-updated",
      job: { jobKey, status, explicitReset, timestamp: Number.isFinite(reported?.timestamp) ? reported.timestamp : Date.now() },
    }, location.origin);
  }

  const fetch = window.fetch;
  window.fetch = function (...args) {
    const [input, init] = args;
    const request = input instanceof Request ? input : null;
    const target = jobRequest(request?.url ?? input, init?.method ?? request?.method ?? "GET");
    let body = init?.body;
    if (target?.jobKey && body == null && request) {
      try { body = request.clone().text().catch(() => null); } catch { /* Already consumed. */ }
    }
    const response = fetch.apply(this, args);
    if (target) {
      void response.then(async (res) => {
        if (!res.ok) return;
        const data = await res.clone().json();
        if (target.list) publishList(data);
        else publishUpdate(data, target.jobKey, await body);
      }).catch(() => {});
    }
    return response;
  };

  const observed = new WeakMap();
  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (...args) {
    const result = open.apply(this, args);
    observed.set(this, jobRequest(args[1], args[0]));
    return result;
  };
  const send = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function (body) {
    const target = observed.get(this);
    if (target) {
      this.addEventListener("load", () => {
        if (this.status !== 200) return;
        try {
          const data = this.responseType === "json" ? this.response : JSON.parse(this.responseText);
          if (target.list) publishList(data);
          else publishUpdate(data, target.jobKey, body);
        } catch {
          // A response without a job list does not contain status updates.
        }
      }, { once: true });
    }
    return send.apply(this, arguments);
  };
})();
