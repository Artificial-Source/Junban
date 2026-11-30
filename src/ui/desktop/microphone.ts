import { desktop } from "./bridge";

export type DesktopMicrophone = {
  ready: Promise<boolean>;
  release: () => void;
};

let owner: DesktopMicrophone | null = null;

/** Pair each native grant with a release, even if the user leaves before IPC resolves. */
export function reserveDesktopMicrophone(): DesktopMicrophone {
  if (owner)
    throw new Error("Junban is already using the microphone. Stop the other voice session first.");
  let released = false;
  const opening = desktop.voiceSession(true);
  const session = {
    ready: opening.then(() => !released),
    release() {
      if (released) return;
      released = true;
      void opening
        .catch(() => undefined)
        .then(() => desktop.voiceSession(false))
        .catch(() => {
          // Rust also revokes permission when the owning main document goes away.
        })
        .finally(() => {
          if (owner === session) owner = null;
        });
    },
  };
  owner = session;
  return session;
}
