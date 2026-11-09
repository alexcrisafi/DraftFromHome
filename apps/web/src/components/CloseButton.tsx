// A round X button that closes a dialog or a panel (M10-T15-AC4). The accessible
// name comes from `label`; the X itself is hidden from screen readers.
export function CloseButton({
  label,
  onClick,
  autoFocus,
}: {
  label: string;
  onClick: () => void;
  autoFocus?: boolean;
}) {
  return (
    <button
      type="button"
      className="close-button"
      aria-label={label}
      autoFocus={autoFocus}
      onClick={onClick}
    >
      <span aria-hidden="true">✕</span>
    </button>
  );
}
