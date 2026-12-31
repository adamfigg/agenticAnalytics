// Funnel steps are page paths. A step ending in "*" matches every path that
// starts with it, for thank-you pages that carry an order number in the URL:
//   /checkout/order-received/*   matches  /checkout/order-received/1043/
// Sessions across matching pages are added together.
export function stepSessions(pages: Record<string, { sessions: number }>, step: string): number {
  if (!step.endsWith("*")) return pages[step]?.sessions ?? 0;
  const prefix = step.slice(0, -1);
  let total = 0;
  for (const [path, c] of Object.entries(pages)) if (path.startsWith(prefix)) total += c.sessions;
  return total;
}
