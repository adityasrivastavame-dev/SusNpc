// A decision is attached to one immutable report ID. There is no client-side
// "claim points" operation or writable report balance.
export const REPORT_POINTS = 10;
export const CONFIRM_POINTS = 2;
export const ranks = [
  { name: "Rider", min: 0 },
  { name: "Regular", min: 10 },
  { name: "Navigator", min: 30 },
  { name: "Conductor", min: 60 },
  { name: "Riviera legend", min: 100 }
];

export function passProgress(points) {
  const index = ranks.findLastIndex(rank => points >= rank.min);
  const rank = ranks[index], next = ranks[index + 1];
  return { rank, next, index, fraction: next ? (points - rank.min) / (next.min - rank.min) : 1 };
}

export function rewardSummary(records, uid) {
  const unique = new Map(records.map(record => [record.id, record]));
  const result = { earned: 0, pending: 0, approved: 0, history: [] };
  for (const record of unique.values()) {
    const position = record.members.indexOf(uid);
    if (position < 0) continue;
    const points = position === 0 ? REPORT_POINTS : CONFIRM_POINTS;
    const approved = record.status === "approved";
    if (approved) {
      result.earned += points;
      result.approved++;
    }
    if (record.status === "pending") result.pending += points;
    result.history.push({
      id: record.id,
      busLabel: `${position === 0 ? "Report" : "Confirmation"} · Bus ${record.busLine}`,
      stopName: record.stopName,
      createdAt: record.reviewedAt?.toMillis() || record.submittedAt?.toMillis() || 0,
      status: approved ? `Approved · +${points} pts` :
        record.status === "pending" ? "In review" : "Declined · 0 pts"
    });
  }
  return result;
}

export function checkDecision(record, reviewer, status) {
  if (!["approved", "rejected"].includes(status)) throw new Error("Choose approve or decline.");
  if (!record || record.status !== "pending") throw new Error("This report is already closed.");
  if (!reviewer || record.members.includes(reviewer)) throw new Error("Another admin must review your report.");
}

// Firestore retries the callback if a confirmation or a second decision races it.
export async function decideReport(tx, refs, reviewer, status, now) {
  const snap = await tx.get(refs.review);
  const record = snap.data();
  checkDecision(record, reviewer, status);
  tx.update(refs.review, { status, reviewedAt: now });
  tx.set(refs.audit, { reviewer, status, reviewedAt: now });
  if (status === "rejected") tx.delete(refs.ping);
  return record.busLine;
}
