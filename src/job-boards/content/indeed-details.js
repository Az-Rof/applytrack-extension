(() => {
  const source = window.fetch;
  function publish(json) {
    for (const response of [json].flat()) {
      const row = response?.data?.viewjob;
      const key = row?.job?.key;
      if (typeof key !== "string" || !/^[a-f0-9]{16}$/i.test(key)) continue;
      const jobTypes = row.details?.jobTypeAndShiftSchedule?.jobTypes;
      const employmentType = Array.isArray(jobTypes) ? jobTypes.filter((type) => typeof type === "string").join(", ").slice(0, 100) : "";
      const salary = typeof row.job.compensation?.formattedText === "string" ? row.job.compensation.formattedText.slice(0, 100) : "";
      const jobLocation = row.job.location?.formatted?.long ?? row.job.location?.city;
      const locationLabel = typeof jobLocation === "string" ? jobLocation.trim().slice(0, 200) : "";
      if (employmentType || salary || locationLabel) window.postMessage({
        type: "applytrack:indeed-details", jobKey: key, employmentType, salary, location: locationLabel,
      }, location.origin);
    }
  }
  function isDetailsRequest(input) {
    try {
      const url = new URL(input instanceof Request ? input.url : input, location.href);
      return url.protocol === "https:" && /^(?:apis|id|www)\.indeed\.com$/.test(url.hostname) && url.pathname === "/graphql";
    } catch {
      return false;
    }
  }

  window.fetch = function (input) {
    const response = source.apply(this, arguments);
    if (isDetailsRequest(input)) {
      void response.then((res) => res.ok && res.clone().json().then(publish)).catch(() => {});
    }
    return response;
  };
  const originalOpen = XMLHttpRequest.prototype.open;
  const originalSend = XMLHttpRequest.prototype.send;
  const observed = new WeakSet();
  XMLHttpRequest.prototype.open = function (method, url) {
    const result = originalOpen.apply(this, arguments);
    observed.delete(this);
    if (isDetailsRequest(url)) observed.add(this);
    return result;
  };
  XMLHttpRequest.prototype.send = function () {
    if (observed.has(this)) {
      this.addEventListener("loadend", () => {
        if (this.status < 200 || this.status >= 300 || !isDetailsRequest(this.responseURL)) return;
        try {
          publish(this.responseType === "json" ? this.response : JSON.parse(this.responseText));
        } catch {
          // The response may have a different format.
        }
      }, { once: true });
    }
    return originalSend.apply(this, arguments);
  };
})();
