import { useState, useEffect } from "react";
import { api } from "../../../../ui/api/index.js";

export function CustomInstructionsSection() {
  const [instructions, setInstructions] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    api
      .getAppSetting("ai_custom_instructions")
      .then((val) => {
        if (val) setInstructions(val);
        setLoaded(true);
      })
      .catch((err) => {
        console.warn("[settings] Failed to load custom instructions:", err);
        setLoaded(true);
      });
  }, []);

  const handleSave = async () => {
    await api.setAppSetting("ai_custom_instructions", instructions.trim());
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  };

  if (!loaded) return null;

  return (
    <section className="mb-8">
      <h2 className="text-lg font-semibold mb-1 text-on-surface">Custom Instructions</h2>
      <p className="text-xs text-on-surface-muted mb-3">
        Add instructions the AI will always follow. These are injected into every conversation.
      </p>
      <label htmlFor="ai-custom-instructions" className="sr-only">
        Custom Instructions
      </label>
      <textarea
        id="ai-custom-instructions"
        value={instructions}
        onChange={(e) => {
          setSaved(false);
          setInstructions(e.target.value.slice(0, 2000));
        }}
        placeholder="e.g., 'Always suggest time estimates', 'You're a project manager for a software team', 'Respond in Spanish'"
        rows={4}
        className="w-full max-w-lg px-3 py-2 text-sm border border-border rounded-lg bg-surface text-on-surface resize-none"
      />
      <div className="flex items-center gap-3 mt-2">
        <button
          type="button"
          onClick={handleSave}
          className="rounded-lg bg-on-surface px-3 py-1.5 text-xs text-surface transition-opacity hover:opacity-90"
        >
          Save
        </button>
        <span className="text-xs text-on-surface-muted">{instructions.length}/2000</span>
        {saved && (
          <span role="status" className="text-xs text-success">
            Saved
          </span>
        )}
      </div>
    </section>
  );
}
