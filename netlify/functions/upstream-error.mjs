// Map Dream Neighborhood data API failures to buyer-facing messages.
// MIT, like the rest of this repository.
//
// The data API (docs: Quotas and errors) uses 401 for a missing or invalid
// key, 429 with error.code "quota_exceeded" when the monthly allowance is
// used up, and 403 with "plan_not_configured" when the plan has no allowance.
// The key itself is never copied into the message.

export const API_MESSAGES = {
  not_configured: "This site has no Dream Neighborhood data key yet. The site owner needs to set DN_DATA_API_KEY on the server.",
  invalid_key: "The Dream Neighborhood data key for this site isn't valid. The site owner needs to replace DN_DATA_API_KEY.",
  limit_reached: "This site has reached its Dream Neighborhood data limit for the month. Questions will work again when the plan resets.",
  plan_not_configured: "Neighborhood answers aren't available on this site's Dream Neighborhood plan yet. The site owner needs a plan with a call allowance.",
  outside_coverage: "Dream Neighborhood doesn't have neighborhood data for that place. It covers US addresses.",
  address_rejected: "That address didn't go through. Try a full US street address, like 123 Main St, Springfield, IL 62701.",
  upstream: "Live neighborhood data is unavailable right now. Please try again in a moment.",
};

const HTTP_STATUS = {
  not_configured: 503,
  invalid_key: 401,
  limit_reached: 429,
  plan_not_configured: 403,
  outside_coverage: 404,
  address_rejected: 400,
  upstream: 502,
};

export function classifyUpstream(status, bodyText) {
  let code = "";
  let message = "";
  let resetsAt = "";
  try {
    const j = JSON.parse(bodyText || "");
    const err = j && j.error;
    if (err && typeof err === "object") {
      code = String(err.code || "");
      message = String(err.message || "");
      resetsAt = String(err.resets_at || "");
    } else if (typeof err === "string") {
      message = err;
    } else if (typeof j?.detail === "string") {
      message = j.detail;
    }
  } catch {
    message = String(bodyText || "").slice(0, 300);
  }
  const blob = (code + " " + message).toLowerCase();
  let kind = "upstream";
  if (status === 429 || code === "quota_exceeded" || blob.includes("quota_exceeded") || blob.includes("monthly call limit") || blob.includes("limit reached")) {
    kind = "limit_reached";
  } else if (code === "plan_not_configured" || blob.includes("plan_not_configured")) {
    kind = "plan_not_configured";
  } else if (status === 401 || code === "invalid_token" || blob.includes("invalid api key") || blob.includes("invalid_token") || blob.includes("invalid credentials")) {
    kind = "invalid_key";
  } else if (status === 404) {
    kind = "outside_coverage";
  } else if (status === 400) {
    kind = "address_rejected";
  }
  const reset = /^\d{4}-\d{2}-\d{2}T/.test(resetsAt) ? resetsAt.slice(0, 10) : "";
  return { kind, reset };
}

export function publicApiError(kind, reset) {
  const code = API_MESSAGES[kind] ? kind : "upstream";
  let message = API_MESSAGES[code];
  if (code === "limit_reached" && reset && /^\d{4}-\d{2}-\d{2}$/.test(reset)) {
    message += " The plan resets on " + reset + ".";
  }
  return { error: code, message, status: HTTP_STATUS[code] || 502 };
}
