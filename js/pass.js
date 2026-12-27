import { ranks, passProgress, rewardSummary, REPORT_POINTS, CONFIRM_POINTS } from "./rewards.mjs";

const el = id => document.getElementById(id);
const localTime = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Rome", day: "numeric", month: "short", year: "numeric",
  hour: "2-digit", minute: "2-digit"
});

function node(tag, text, cls = "") {
  const item = document.createElement(tag);
  item.textContent = text;
  item.className = cls;
  return item;
}

let hideTimer, counter;
function celebrate(gain, rank, levelUp) {
  const toast = el("reward-toast");
  clearTimeout(hideTimer);
  toast.querySelectorAll("i").forEach(piece => piece.remove());
  el("reward-title").textContent = `Verified · +${gain} pts`;
  el("reward-message").textContent = levelUp ? `Rank unlocked · ${rank.name}` : "Added to your Riviera pass";
  if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
    for (let i = 0; i < 20; i++) {
      const piece = node("i", "");
      piece.style.setProperty("--x", `${(i - 9.5) * 17}px`);
      piece.style.setProperty("--y", `-${66 + (i * 43) % 124}px`);
      piece.style.setProperty("--confetti", ["#fa512d", "#ffcf3d", "#2c90ff", "#10ae89"][i % 4]);
      toast.append(piece);
    }
  }
  toast.classList.remove("hidden");
  hideTimer = setTimeout(() => toast.classList.add("hidden"), 4600);
}

function showScore(before, after) {
  clearInterval(counter);
  const target = el("rewards-points");
  target.textContent = String(after);
  if (before >= after || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const start = performance.now();
  counter = setInterval(() => {
    const t = Math.min(1, (performance.now() - start) / 800);
    target.textContent = String(Math.round(before + (after - before) * t));
    if (t === 1) clearInterval(counter);
  }, 32);
}

export function renderPass(points, approved, pending, signedIn, gain = 0) {
  const { rank, next, index, fraction } = passProgress(points);
  showScore(points - gain, points);
  el("pass-rank").textContent = rank.name;
  el("pass-next").textContent = next ? `${next.min - points} pts to ${next.name}` : "Highest rank reached";
  el("pass-level").textContent = `0${index + 1} / 0${ranks.length}`;
  el("pass-distance").parentElement.style.setProperty("--track", `${fraction * 100}%`);
  el("rewards-subtext").textContent = signedIn
    ? `${approved} approved · ${pending} pts in review`
    : "Sign in to earn points";
  const list = el("pass-ranks");
  list.replaceChildren();
  for (const tier of ranks) {
    const item = node("li", tier.name, points >= tier.min ? "unlocked" : "");
    item.append(node("span", (points >= tier.min ? "✓ " : "") + tier.min + " pts"));
    list.append(item);
  }
  if (gain > 0) {
    const before = passProgress(points - gain);
    const levelUp = before.index < index;
    if (levelUp && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
      el("pass-bus").animate([
        {left: before.fraction * 100 + "%"},
        {left:"100%", opacity:1, offset:.55},
        {left:"100%", opacity:0, offset:.62},
        {left:"0%", opacity:0, offset:.63},
        {left:fraction * 100 + "%", opacity:1}
      ], {duration:1250, easing:"ease-in-out"});
    }
    celebrate(gain, rank, levelUp);
  }
}

export function showQueue(records, uid, decide) {
  el("review-panel").classList.toggle("hidden", !records);
  const list = el("review-list");
  list.replaceChildren();
  if (!records) return;
  el("review-count").textContent = `${records.length} pending`;
  if (!records.length) list.append(node("p", "All caught up. No reports need review.", "meta-text"));
  const time = r => r.submittedAt?.toMillis() || 0;
  for (const r of [...records].sort((a,b) => time(a) - time(b))) {
    const row = node("article", "", "review-row");
    const info = node("div", "");
    const count = r.members.length - 1;
    info.append(node("strong", `Bus ${r.busLine} · ${r.stopName}`),
      node("p", time(r) ? localTime.format(time(r)) + " · Imperia" : "Submitting…", "review-date"),
      node("p", `${count} rider confirmation${count === 1 ? "" : "s"} · ${REPORT_POINTS + count * CONFIRM_POINTS} pts on approval`, "meta-text"));
    row.append(info);
    list.append(row);
    if (r.members.includes(uid)) {
      row.append(node("p", "Another admin must review your report.", "meta-text"));
      continue;
    }
    const details = node("details", "");
    const actions = node("div", "", "review-actions");
    details.append(node("summary", "Review report"), node("p", "This decision is final.", "meta-text"), actions);
    row.append(details);
    for (const [status, label] of [["approved", "Verify & award"], ["rejected", "Decline"]]) {
      const button = node("button", label, status === "approved" ? "btn btn-primary" : "btn btn-secondary");
      button.type = "button";
      button.onclick = async () => {
        for (const btn of actions.children) btn.disabled = true;
        try {
          await decide(r.id, status);
        } catch {
          for (const btn of actions.children) btn.disabled = false;
          details.append(node("p", "Decision failed. Check your connection and admin access.", "comm-error"));
        }
      };
      actions.append(button);
    }
  }
}

export function resetPass() {
  clearTimeout(hideTimer);
  clearInterval(counter);
  el("dismiss-reward").onclick = () => el("reward-toast").classList.add("hidden");
  el("reward-toast").classList.add("hidden");
  el("reward-error").classList.add("hidden");
  showQueue(null);
}

export function subscribePass(api, uid, handlers) {
  let active = true;
  let previous;
  const key = "susnpc:approved:" + uid;
  const stop = api.watchRewards(uid, {
    onQueue(records) {
      if (!active) return;
      showQueue(records, uid, async (id, status) => {
        const line = await api.reviewReport(id, status);
        if (active) handlers.reviewed(line, status);
      });
    },
    onLock(time) {
      if (active) handlers.cooldown(time);
    },
    onRecords(records) {
      if (!active) return;
      const summary = rewardSummary(records, uid);
      // Local storage only suppresses repeat celebrations. Firestore receipts
      // determine the actual balance every time.
      try {
        const stored = localStorage.getItem(key);
        if (previous === undefined && stored !== null) previous = Number(stored);
        localStorage.setItem(key, String(summary.earned));
      } catch { /* private browsing */ }
      const gain = Math.max(0, summary.earned - (previous ?? summary.earned));
      previous = summary.earned;
      handlers.receipts(summary, gain);
    },
    onError() {
      if (!active) return;
      el("reward-error").textContent = "Could not sync rewards. Check your connection or contact an admin.";
      el("reward-error").classList.remove("hidden");
      showQueue(null);
    }
  });
  return () => { active = false; stop(); };
}
