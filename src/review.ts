import "./style.css";
import type { Evaluation } from "./agents/evaluator/types.js";

function globJsonData(mod: unknown): unknown {
  if (mod && typeof mod === "object" && "default" in (mod as Record<string, unknown>)) {
    return (mod as { default: unknown }).default;
  }
  return mod;
}

const evaluations = Object.values(import.meta.glob("../generated/evaluations/*.json", { eager: true }))
  .map((m) => globJsonData(m) as Evaluation)
  .filter((e) => e && typeof e.levelId === "string")
  .sort((a, b) => b.scores.overall - a.scores.overall);

const grid = document.getElementById("review-grid");
const errorBox = document.getElementById("review-error");
if (!grid) throw new Error("Missing #review-grid");

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] ?? c));
}

async function setVerdict(ev: Evaluation, verdict: "approved" | "rejected", note: string): Promise<void> {
  const resp = await fetch("/__evaluator__/verdict", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: ev.levelId, verdict, note: note || undefined })
  });
  if (!resp.ok) {
    throw new Error(`Verdict update failed (HTTP ${resp.status}). The endpoint only works under the Vite dev server.`);
  }
  ev.humanVerdict = { verdict, note: note || undefined, at: new Date().toISOString() };
  render();
}

function render(): void {
  grid!.innerHTML = "";
  if (evaluations.length === 0) {
    grid!.innerHTML = "<p>No evaluations yet. Run: bun run evaluate -- --level generated/levels/&lt;id&gt;.json</p>";
    return;
  }
  for (const ev of evaluations) {
    const card = document.createElement("div");
    card.className = "card";
    const m = ev.metrics;
    const issues = (ev.judge?.averaged.issues ?? []).slice(0, 3);
    card.innerHTML = `
      <div><strong>${escapeHtml(ev.levelId)}</strong> <span class="badge ${escapeHtml(ev.decision)}">${escapeHtml(ev.decision)}</span></div>
      <div class="meta">
        overall ${ev.scores.overall} · metrics ${ev.scores.metrics} · judge ${ev.scores.judge ?? "n/a"}<br/>
        difficulty est. ${m.difficultyEstimate} vs requested ${m.requestedDifficulty} ·
        solution ${m.solutionLength ?? "—"} ticks ·
        random bot ${(m.botWinRates.random * 100).toFixed(1)}% · greedy ${(m.botWinRates.greedy * 100).toFixed(0)}%<br/>
        dead mechanics: ${escapeHtml(m.deadMechanics.join(", ") || "none")} ·
        distinct solutions: ${m.distinctSolutions} · forks: ${m.pathForks}
      </div>
      ${issues.length ? `<div class="issues">${issues.map(escapeHtml).join("<br/>")}</div>` : ""}
      <div class="meta">human: ${ev.humanVerdict ? `${escapeHtml(ev.humanVerdict.verdict)}${ev.humanVerdict.note ? ` — ${escapeHtml(ev.humanVerdict.note)}` : ""}` : "(none)"}</div>
      <div><a href="/?level=${encodeURIComponent(ev.levelId)}" target="_blank" rel="noreferrer">Play level</a></div>
      <input type="text" placeholder="Optional note…" aria-label="Verdict note" />
      <div>
        <button data-verdict="approved">Approve</button>
        <button data-verdict="rejected">Reject</button>
      </div>`;
    const input = card.querySelector<HTMLInputElement>("input[type=text]");
    card.querySelectorAll<HTMLButtonElement>("button[data-verdict]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          if (errorBox) errorBox.textContent = "";
          await setVerdict(ev, btn.getAttribute("data-verdict") as "approved" | "rejected", input?.value.trim() ?? "");
        } catch (err) {
          if (errorBox) errorBox.textContent = err instanceof Error ? err.message : String(err);
        }
      });
    });
    grid!.appendChild(card);
  }
}

render();
