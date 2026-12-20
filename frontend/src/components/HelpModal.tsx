import { formatShortcut, type Shortcut } from "../hooks/useKeyboardShortcuts";
import { AccessibleModal } from "./a11y/AccessibleModal";

interface Props {
  onClose: () => void;
  /**
   * Live list of registered shortcuts (#518). When provided, the help
   * table is generated from this list so the modal can never drift out
   * of sync with the actual handlers wired into the App.
   *
   * The previous hardcoded table is kept as a fallback for callers that
   * don't pass shortcuts in, so existing rendering sites don't break.
   */
  shortcuts?: Shortcut[];
}

const FALLBACK_SHORTCUTS: { keys: string; desc: string }[] = [
  { keys: "Ctrl+K", desc: "Focus contract ID input" },
  { keys: "Ctrl+D", desc: "Toggle dark mode" },
  { keys: "?", desc: "Show this help modal" },
  { keys: "Esc", desc: "Close this modal" },
];

export default function HelpModal({ onClose, shortcuts }: Props) {
  const rows =
    shortcuts && shortcuts.length > 0
      ? shortcuts.map((s) => ({ keys: formatShortcut(s), desc: s.description }))
      : FALLBACK_SHORTCUTS;

  return (
    <AccessibleModal
      isOpen
      onClose={onClose}
      title="Stellar Royalty Splitter"
      size="md"
    >
      <div>
        <p>Automatically distribute NFT sale proceeds among collaborators based on predefined percentage allocations.</p>

        <ol style={{ paddingLeft: "1.25rem", lineHeight: 1.8 }}>
          <li>Connect your Freighter wallet</li>
          <li>Enter a contract ID (starts with C, 56 chars)</li>
          <li>Call <strong>Initialize</strong> with collaborator addresses and shares (basis points summing to 10,000)</li>
          <li>Call <strong>Distribute</strong> to split funds proportionally</li>
        </ol>

        <h3 style={{ marginTop: "1rem" }}>Keyboard shortcuts</h3>
        <table style={{ width: "100%", borderCollapse: "collapse" }}>
          <tbody>
            {rows.map(({ keys, desc }) => (
              <tr key={keys + desc}>
                <td style={{ padding: "0.25rem 0.5rem 0.25rem 0" }}>
                  <kbd
                    style={{
                      background: "var(--bg-secondary, #eee)",
                      borderRadius: 4,
                      padding: "0.1rem 0.4rem",
                      fontFamily: "monospace",
                    }}
                  >
                    {keys}
                  </kbd>
                </td>
                <td style={{ padding: "0.25rem 0" }}>{desc}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <button type="button" className="btn-primary" style={{ marginTop: "1.25rem", width: "100%" }} onClick={onClose}>
          Got it
        </button>
      </div>
    </AccessibleModal>
  );
}
