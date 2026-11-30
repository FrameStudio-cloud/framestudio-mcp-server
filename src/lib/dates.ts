/**
 * A Kenyan user at 22:00 is already on tomorrow in UTC, so `toISOString()` is
 * the wrong calendar. Everything that compares against a DATE column (invoice
 * due dates, deadlines) uses this instead — it is the local day, formatted the
 * way Postgres expects.
 */
export function localDateISO(date: Date = new Date()): string {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 10);
}
