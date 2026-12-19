import type { Action } from "../core/types.js";

export type ActionHandler = (action: Action) => void;

export function bindKeyboard(handler: ActionHandler): () => void {
  const onKeyDown = (e: KeyboardEvent) => {
    const key = e.key.toLowerCase();
    let action: Action | null = null;

    if (key === "arrowup" || key === "w") action = { type: "move", direction: "up" };
    else if (key === "arrowdown" || key === "s") action = { type: "move", direction: "down" };
    else if (key === "arrowleft" || key === "a") action = { type: "move", direction: "left" };
    else if (key === "arrowright" || key === "d") action = { type: "move", direction: "right" };
    else if (key === "e" || key === " " || key === "enter") action = { type: "interact" };
    else if (key === "q" || key === ".") action = { type: "wait" };

    if (action) {
      e.preventDefault();
      handler(action);
    }
  };

  window.addEventListener("keydown", onKeyDown);
  return () => window.removeEventListener("keydown", onKeyDown);
}
