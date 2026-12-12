export function canonicalScheduledKickoff(value) {
  const input = typeof value === "string" ? value.trim() : "";
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(input)) return null;
  const wall = input.slice(0,19) + "Z";
  const wallMs = Date.parse(wall), time = Date.parse(input);
  if (!Number.isFinite(wallMs) || !Number.isFinite(time) || new Date(wallMs).toISOString().slice(0,19) !== wall.slice(0,19)) return null;
  return { time, iso: new Date(time).toISOString() };
}
