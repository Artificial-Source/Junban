/** Small accessible toggle matching legacy Extensions chrome. */
import { switchKnobClass, switchTrackClass } from "../../components/switchStyles";

export function Toggle({
  label,
  enabled,
  disabled,
  onToggle,
}: {
  label: string;
  enabled: boolean;
  disabled?: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={enabled}
      aria-label={label}
      disabled={disabled}
      onClick={onToggle}
      className={`${switchTrackClass(enabled)} focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:cursor-not-allowed disabled:opacity-50`}
    >
      <span aria-hidden="true" className={switchKnobClass(enabled)} />
    </button>
  );
}
