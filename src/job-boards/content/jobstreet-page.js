// Observe responses JobStreet already loads in its signed-in tab.
(() => {
  const channel = "applytrack:jobstreet-applied-jobs";
  const origin = location.origin;

  function isAppliedJobsRequest(url) {
    try {
      const target = new URL(url, location.href);
      return /^\/(?:id\/)?my-activity\/applied-jobs\/?$/.test(location.pathname) &&
        target.origin === origin && target.pathname === "/graphql";
    } catch {
      return false;
    }
  }

  function publish(json) {
    if (json?.errors?.length) return;
    const edges = json?.data?.viewer?.appliedJobs?.edges;
    if (!Array.isArray(edges)) return;
    const jobs = edges.flatMap((edge) => {
      const node = edge?.node;
      // JobStreet may list an external application as soon as the user
      // clicks Apply. Only native applications count as verified here.
      if (node?.isExternal !== false || !/^\d+$/.test(node.job?.id ?? "")) return [];
      return [{
        applicationRequestId: node.applicationRequestId,
        isExternal: false,
        isActive: typeof node.isActive === "boolean" ? node.isActive : undefined,
        appliedAt: { dateTimeUtc: node.appliedAt?.dateTimeUtc },
        events: Array.isArray(node.events) ? node.events.map((event) => ({
          status: event?.status,
          timestamp: { dateTimeUtc: event?.timestamp?.dateTimeUtc },
        })) : [],
        job: {
          id: node.job.id,
          title: node.job.title,
          advertiser: { name: node.job.advertiser?.name },
          location: { label: node.job.location?.label },
          salary: { label: node.job.salary?.label },
          workTypes: { label: node.job.workTypes?.label },
        },
      }];
    });
    window.postMessage({ type: channel, jobs }, origin);
  }

  function publishJobDetails(json, jobId) {
    for (const result of [json].flat()) {
      const data = result?.data;
      const job = data?.jobDetails?.job;
      if (/^\d+$/.test(String(job?.id ?? ""))) {
        window.postMessage({
          type: "applytrack:jobstreet-details", jobId: String(job.id),
          employmentType: job.workTypes?.label, salary: job.salary?.label, location: job.location?.label,
        }, origin);
      }
      const applicationId = data?.submitApplication?.applicationId;
      if (jobId && typeof applicationId === "string" && applicationId && !result.errors?.length) {
        window.postMessage({ type: "applytrack:jobstreet-submitted", jobId }, origin);
      }
    }
  }

  function isJobRequest(raw, jobId) {
    try {
      const url = new URL(raw, location.href);
      return Boolean(jobId) && url.origin === origin && url.pathname === "/graphql";
    } catch { return false; }
  }

  function currentJobId() {
    const direct = location.pathname.match(/^\/(?:id\/)?job\/(\d+)(?:\/apply(?:\/.*)?)?\/?$/)?.[1];
    const selected = new URLSearchParams(location.search).get("jobId");
    return direct || (/^\d{1,24}$/.test(selected ?? "") ? selected : undefined);
  }

  const originalFetch = window.fetch;
  window.fetch = function (...args) {
    const result = originalFetch.apply(this, args);
    const input = args[0];
    const url = input instanceof Request ? input.url : input;
    const list = isAppliedJobsRequest(url);
    const jobId = currentJobId();
    if (list || isJobRequest(url, jobId)) {
      void result.then((response) => {
        if (response.ok) return response.clone().json().then((json) => list ? publish(json) : publishJobDetails(json, jobId));
      }).catch(() => {});
    }
    return result;
  };

  const originalOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (...args) {
    const result = originalOpen.apply(this, args);
    const list = isAppliedJobsRequest(args[1]);
    const jobId = currentJobId();
    if (list || isJobRequest(args[1], jobId)) {
      this.addEventListener("load", () => {
        if (this.status !== 200) return;
        try {
          const json = this.responseType === "json" ? this.response : JSON.parse(this.responseText);
          if (list) publish(json);
          else publishJobDetails(json, jobId);
        } catch {
          // A non-JSON response is irrelevant to application tracking.
        }
      }, { once: true });
    }
    return result;
  };
})();
