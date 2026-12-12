function errorCode(result) {
  return typeof result?.data?.error_code === "string" ? result.data.error_code : null;
}

// A simpler market request cannot fix a missing key, quota, timeout,
// throttling, or unrecognized transport failure. At most one extra request
// is allowed for the provider's documented market-validation error.
export function shouldRetryWinnerMarket(result, requestedMarkets) {
  if (result?.ok || result?.timedOut || ![400, 422].includes(result?.status)) return false;
  const markets = requestedMarkets.split(",");
  return markets.length > 1 && markets.includes("h2h") && errorCode(result) === "INVALID_MARKET";
}

export function oddsFailureReason(result) {
  const code = errorCode(result);
  if (code === "OUT_OF_USAGE_CREDITS" || result?.status === 402) return "Live odds provider quota unavailable";
  if (code === "EXCEEDED_FREQ_LIMIT" || result?.status === 429) return "Live odds provider is rate limited";
  if (["MISSING_KEY", "INVALID_KEY", "DEACTIVATED_KEY"].includes(code) || [401, 403].includes(result?.status)) {
    return "Live odds provider authentication unavailable";
  }
  if (result?.timedOut) return "Live odds request timed out";
  return "Live odds provider is temporarily unavailable";
}
