const minutes = (n) => n * 60_000;
const epoch = (value) => typeof value === "string" ? Date.parse(value) : NaN;

export function verifyCollectorReceipt(run, records, now = Date.now()) {
  if (!run?.id) return { verified: false, code: "no-completed-run" };
  if (run.status !== "success") return { verified: false, code: "latest-run-not-successful" };
  const started = epoch(run.started_at);
  const completed = epoch(run.completed_at);
  if (!Number.isFinite(started) || !Number.isFinite(completed) || started > completed || completed > now) {
    return { verified: false, code: "latest-run-timing-invalid" };
  }
  if (now - completed > minutes(90)) return { verified: false, code: "latest-completion-stale" };
  if (!Number.isSafeInteger(run.publishable_count) || run.publishable_count < 1) {
    return { verified: false, code: "no-published-count" };
  }
  const valid = records.filter(record => {
    if (record?.run_id !== run.id) return false;
    const observed = epoch(record.observed_at);
    const collected = epoch(record.collected_at);
    return Number.isFinite(observed) && Number.isFinite(collected) &&
      collected >= started && collected <= now && observed <= collected && now - observed <= minutes(90);
  });
  return valid.length
    ? { verified: true, code: "persisted-observation", newestObservedAt: new Date(Math.max(...valid.map(record => epoch(record.observed_at)))).toISOString() }
    : { verified: false, code: "no-current-observation-for-latest-run" };
}
