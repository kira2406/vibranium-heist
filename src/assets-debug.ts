import "./style.css";
import manifestData from "../assets/manifest.json";

interface ManifestEntry {
  id: string;
  kind: string;
  file: string | null;
  tileSize: number;
  prompt: string;
  model: string;
  status: string;
  createdAt: string;
}

const manifest = manifestData as unknown as { assets: ManifestEntry[] };
const spriteUrls = import.meta.glob("../assets/generated/*.png", {
  eager: true,
  query: "?url",
  import: "default"
}) as unknown as Record<string, string>;
const urlByFile = new Map<string, string>();
for (const [path, url] of Object.entries(spriteUrls)) {
  // Vite glob keys carry a query suffix (e.g. "guard.png?import&url") — strip it.
  urlByFile.set((path.split("/").pop() ?? path).split("?")[0], url);
}

const grid = document.getElementById("debug-grid");
const errorBox = document.getElementById("debug-error");
if (!grid) throw new Error("Missing #debug-grid");

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] ?? c));
}

async function setStatus(entry: ManifestEntry, status: "approved" | "rejected"): Promise<void> {
  const resp = await fetch("/__assets__/status", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: entry.id, status })
  });
  if (!resp.ok) throw new Error(`Status update failed (HTTP ${resp.status}). The endpoint only works under the Vite dev server.`);
  entry.status = status;
  render();
}

function render(): void {
  grid!.innerHTML = "";
  const entries = [...manifest.assets].sort((a, b) => a.id.localeCompare(b.id));
  if (entries.length === 0) {
    grid!.innerHTML = "<p>No assets in manifest yet. Run: bun run assets -- ...</p>";
    return;
  }
  for (const entry of entries) {
    const card = document.createElement("div");
    card.className = "card";
    const url = entry.file ? urlByFile.get(entry.file.split("/").pop() ?? entry.file) : undefined;
    card.innerHTML = `
      ${entry.file && url ? `<img src="${url}" alt="${escapeHtml(entry.id)}" />` : `<div style="height:96px;display:flex;align-items:center;color:#888">(no sprite)</div>`}
      <div><strong>${escapeHtml(entry.id)}</strong> <span class="badge ${escapeHtml(entry.status)}">${escapeHtml(entry.status)}</span></div>
      <div>kind: ${escapeHtml(entry.kind)} · ${entry.tileSize}px · ${escapeHtml(entry.model || "—")}</div>
      <div class="prompt">${escapeHtml(entry.prompt || "(no prompt)")}</div>
      <div>
        <button data-action="approved" ${entry.status === "approved" ? "disabled" : ""}>Approve</button>
        <button data-action="rejected" ${entry.status === "rejected" ? "disabled" : ""}>Reject</button>
      </div>`;
    card.querySelectorAll("button").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          if (errorBox) errorBox.textContent = "";
          await setStatus(entry, btn.getAttribute("data-action") as "approved" | "rejected");
        } catch (err) {
          if (errorBox) errorBox.textContent = err instanceof Error ? err.message : String(err);
        }
      });
    });
    grid!.appendChild(card);
  }
}

render();
