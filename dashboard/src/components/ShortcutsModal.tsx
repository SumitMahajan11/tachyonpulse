import { useEffect } from "react";
import { CloseIcon } from "./Icons";

export interface ShortcutsModalProps {
  open: boolean;
  onClose: () => void;
}

const SHORTCUTS = [
  { keys: ["?"], description: "Open or close this keyboard shortcuts help" },
  { keys: ["/"], description: "Focus the global search / filter input" },
  { keys: ["1", "2", "3", "4"], description: "Switch between Flamegraph, Top functions, Blockers, Compare" },
  { keys: ["Enter", "Space"], description: "Zoom into the focused flamegraph frame" },
  { keys: ["Arrow keys"], description: "Move focus between flamegraph frames" },
  { keys: ["Double-click"], description: "Highlight every occurrence of a function" },
  { keys: ["Escape"], description: "Reset zoom, clear highlight, or close this dialog" },
];

export function ShortcutsModal({ open, onClose }: ShortcutsModalProps) {
  useEffect(() => {
    if (!open) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) {
    return null;
  }

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="shortcuts-title"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="modal-card">
        <div className="modal-header">
          <h2 id="shortcuts-title" className="modal-title">
            Keyboard shortcuts
          </h2>
          <button
            type="button"
            className="btn-icon"
            onClick={onClose}
            aria-label="Close keyboard shortcuts"
          >
            <CloseIcon />
          </button>
        </div>

        <ul className="shortcuts-list">
          {SHORTCUTS.map((item) => (
            <li key={item.description} className="shortcut-row">
              <span className="shortcut-desc">{item.description}</span>
              <span className="shortcut-keys">
                {item.keys.map((k) => (
                  <kbd key={k} className="kbd">
                    {k}
                  </kbd>
                ))}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
