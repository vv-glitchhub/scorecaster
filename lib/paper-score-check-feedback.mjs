export const LIIGA_MARKET_PENDING = "liiga-market-evidence-needed";

const whole = value => Number.isSafeInteger(value) && value >= 0;

export function readPaperScoreCheck(status, payload) {
  const { checked, settled, pending, updateFailures = 0, notUpdated = 0 } = payload || {};
  if (![checked, settled, pending, updateFailures, notUpdated].every(whole) ||
      checked !== settled + pending || updateFailures + notUpdated > pending) return null;
  if (status === 200 ? payload?.ok !== true || updateFailures !== 0
    : status !== 207 || payload?.ok !== false || updateFailures === 0) return null;

  const warnings = Array.isArray(payload.providerWarnings) ? payload.providerWarnings : [];
  const liigaWarning = item => item?.code === LIIGA_MARKET_PENDING &&
    ["icehockey_finland_liiga", "icehockey_liiga"].includes(item?.sport);
  return {
    checked, settled, pending, updateFailures, notUpdated,
    liigaPending: pending > 0 && warnings.some(liigaWarning),
    otherWarnings: warnings.filter(item => !liigaWarning(item)).length
  };
}
