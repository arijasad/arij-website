(() => {
  "use strict";
  const form = document.querySelector("#enquiry-form-fields");
  const status = document.querySelector("#enquiry-status");
  const emailLink = document.querySelector("#enquiry-email-fallback");
  const copyButton = document.querySelector("#copy-enquiry");
  const copyStatus = document.querySelector("#copy-status");
  if (!form || !status || !emailLink) return;
  const submit = form.querySelector('button[type="submit"]');
  if (!submit) return;
  const next = form.querySelector('[name="_next"]');
  const pendingKey = "arij_maths_pending_enquiry_v2";
  const timeoutMs = 15000;
  let sending = false;
  let submitted = false;
  let unavailable = false;
  let retryId = "";
  let previousPayload = "";
  const fields = [
    ["name", "Name"], ["email", "Email"], ["service", "Type of support"],
    ["message", "Current preparation and goals"], ["student_name", "Student"],
    ["level", "Year group or level"], ["location", "Location or time zone"],
    ["frequency", "Preferred lesson frequency"], ["deadline", "Examination or deadline"]
  ];
  const values = () => {
    const data = {};
    new FormData(form).forEach((value, key) => { if (typeof value === "string") data[key] = value; });
    return data;
  };
  const emailText = () => {
    const data = values();
    return fields.filter(([key]) => (data[key] || "").trim())
      .map(([key, label]) => label + ": " + data[key].trim()).join("\n\n");
  };
  const updateEmail = () => {
    emailLink.href = "mailto:arijasadmaths@gmail.com?subject=" +
      encodeURIComponent("Tuition enquiry") + "&body=" + encodeURIComponent(emailText());
  };
  const show = (message, state) => {
    status.hidden = false;
    status.dataset.state = state;
    status.textContent = message;
  };
  const clearPending = () => {
    try { window.sessionStorage.removeItem(pendingKey); } catch (_) {}
  };
  form.addEventListener("input", updateEmail);
  form.addEventListener("change", updateEmail);
  emailLink.addEventListener("click", updateEmail);
  updateEmail();

  copyButton?.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(emailText());
      if (copyStatus) copyStatus.textContent = "Enquiry copied. You can paste it into an email to arijasadmaths@gmail.com.";
    } catch (_) {
      if (copyStatus) copyStatus.textContent = "Copying is unavailable. Your details are still in the form above. Email arijasadmaths@gmail.com directly.";
    }
  });
  // Block duplicate submits before the existing analytics listener changes its return reference.
  form.addEventListener("submit", (event) => {
    if (sending || submitted || unavailable) {
      event.preventDefault();
      event.stopPropagation();
    }
  });
  if (typeof window.fetch !== "function" ||
      (form.dataset.enquiryMode === "stored" && typeof window.crypto?.randomUUID !== "function")) {
    if (form.dataset.enquiryMode === "stored") {
      unavailable = true;
      submit.disabled = true;
      show("Please use the direct email option below to send your enquiry from this browser.", "error");
    }
    return;
  }

  // This script follows site.js. Its document listener retains the existing confirmation reference.
  document.addEventListener("submit", async (event) => {
    if (event.target !== form || event.defaultPrevented) return;
    event.preventDefault();
    if (sending || submitted) return;
    if (!form.checkValidity()) { form.reportValidity(); return; }
    const data = values();
    if ((data._honey || "").trim()) {
      clearPending();
      show("The enquiry could not be sent. Please use the direct email option below.", "error");
      if (copyButton) copyButton.hidden = false;
      return;
    }
    delete data._next;
    delete data._autoresponse; // The AJAX endpoint does not support automatic email receipts.
    if (form.dataset.enquiryMode === "stored") {
      const fingerprint = JSON.stringify(data);
      if (fingerprint !== previousPayload) {
        retryId = window.crypto.randomUUID();
        previousPayload = fingerprint;
      }
      data.submission_id = retryId;
    }
    updateEmail();
    const returnUrl = next?.value || "https://maths.arijasad.com/thank-you.html";
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    let timer;
    sending = true;
    submit.disabled = true;
    submit.textContent = "Sending enquiry...";
    form.setAttribute("aria-busy", "true");
    show("Sending your enquiry. Please wait a moment.", "sending");
    try {
      const deadline = new Promise((_, reject) => {
        timer = window.setTimeout(() => {
          reject(new Error("Enquiry request timed out"));
          controller?.abort();
        }, timeoutMs);
      });
      const request = (async () => {
        const response = await window.fetch(form.dataset.enquiryEndpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          credentials: "omit",
          body: JSON.stringify(data),
          ...(controller ? { signal: controller.signal } : {})
        });
        if (!response.ok) throw new Error("Enquiry service rejected the request");
        const result = await response.json();
        const accepted = result && (result.success === true || result.success === "true");
        const requiresActivation = /activat|verif.*email/i.test(String(result?.message || ""));
        if (!accepted || requiresActivation) throw new Error("Enquiry acceptance was not confirmed");
        if (form.dataset.enquiryMode === "stored" &&
            (result.saved !== true || result.id !== data.submission_id)) {
          throw new Error("Enquiry storage was not confirmed");
        }
        return result;
      })();
      await Promise.race([request, deadline]);
      submitted = true;
      submit.textContent = "Enquiry submitted";
      show(form.dataset.enquiryMode === "stored"
        ? "Your enquiry has been saved. I will reply by email."
        : "Your enquiry has been submitted. I will reply by email.", "success");
      try { window.location.assign(returnUrl); } catch (_) { /* Keep the confirmed success message visible. */ }
    } catch (_) {
      clearPending();
      show("We could not confirm that your enquiry was sent. Your details are still here. Please email your enquiry directly below, or copy it into an email to arijasadmaths@gmail.com.", "error");
      if (copyButton) copyButton.hidden = false;
      submit.textContent = "Try sending again";
      status.focus({ preventScroll: true });
    } finally {
      window.clearTimeout(timer);
      sending = false;
      form.setAttribute("aria-busy", "false");
      if (!submitted) submit.disabled = false;
    }
  });
  submit.disabled = false;
})();

