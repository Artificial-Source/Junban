import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import App from "../../src/App";
import { bootstrapFragmentToken } from "../../src/ui/api/client";
import { isPhase6LocalVoiceAcceptance } from "../../src/ui/lib/phase6LocalVoiceAcceptance";
import { readPhase6VisualScene } from "../../src/ui/lib/phase6VisualFixture";
import { readPhase7VisualScene } from "../../src/ui/lib/phase7VisualFixture";
import "../../src/index.css";

const Phase6VisualRoot = lazy(() =>
  import("../../src/ui/ai/phase6/Phase6VisualRoot").then(({ Phase6VisualRoot }) => ({
    default: Phase6VisualRoot,
  })),
);
const Phase7VisualRoot = lazy(() =>
  import("../../src/ui/plugins/phase7/Phase7VisualRoot").then(({ Phase7VisualRoot }) => ({
    default: Phase7VisualRoot,
  })),
);
const LocalVoiceAcceptanceRoot = lazy(
  () => import("../../src/ui/voice/acceptance/LocalVoiceAcceptanceRoot"),
);

// Pin the scene at boot. Offline scenes own their theme and never start the workspace.
function entry() {
  const search = window.location.search;
  const phase6 = readPhase6VisualScene(search);
  const phase7 = readPhase7VisualScene(search);
  if (phase6 || phase7) {
    bootstrapFragmentToken();
    return (
      <Suspense fallback={null}>
        {phase6 ? (
          <Phase6VisualRoot scene={phase6} />
        ) : (
          phase7 && <Phase7VisualRoot scene={phase7} />
        )}
      </Suspense>
    );
  }
  if (isPhase6LocalVoiceAcceptance(search)) {
    return (
      <App>
        <Suspense fallback={null}>
          <LocalVoiceAcceptanceRoot />
        </Suspense>
      </App>
    );
  }
  return <App />;
}

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root element");
createRoot(root).render(<StrictMode>{entry()}</StrictMode>);
