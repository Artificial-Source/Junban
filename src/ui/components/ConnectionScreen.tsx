/** Accessible connection screen shown when no bearer token is present. */

export function ConnectionScreen({ rejected = false }: { rejected?: boolean }) {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-surface py-8 text-on-surface">
      <div className="w-full max-w-md px-6 text-center">
        <img
          src="/images/logo.svg"
          alt=""
          width={48}
          height={48}
          className="h-12 w-12 mx-auto mb-4 rounded-lg ring-1 ring-border/60 bg-white object-contain p-2"
        />
        <h1 className="text-xl font-bold text-on-surface mb-2">Junban</h1>
        <p className="text-sm text-on-surface-secondary mb-4">
          {rejected
            ? "This link no longer works. Ask the person running Junban for a new connection link."
            : "Open the connection link from the person running Junban."}
        </p>
        <details className="mx-auto max-w-sm text-left text-sm text-on-surface-secondary">
          {/* Chromium can paint the forced tap highlight over the label. Keep the system palette. */}
          <summary className="cursor-pointer rounded-md px-2 py-2 font-medium text-on-surface hover:bg-surface-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus forced-colors:forced-color-adjust-none forced-colors:bg-[Canvas] forced-colors:text-[CanvasText] forced-colors:[-webkit-tap-highlight-color:transparent] forced-colors:hover:underline forced-colors:active:underline">
            Running Junban yourself?
          </summary>
          <ol className="mt-2 list-decimal space-y-2 pl-6">
            <li>
              On the computer running Junban, open the folder where it saves your data.{" "}
              <a
                href="https://github.com/Artificial-Source/Junban/blob/main/docs/setup.md#run-the-hosted-server"
                className="rounded-sm text-accent-foreground underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
              >
                Find your data folder
              </a>
              .
            </li>
            <li>
              Open the private file named <code translate="no">access-token</code>. Don’t share its
              contents.
            </li>
            <li>
              In your browser’s address bar, replace <code translate="no">TOKEN</code> in the
              example with the file’s contents, then open the link. Don’t put it in chat or a
              screenshot.
              <p className="mt-2">Default on the computer running Junban:</p>
              <pre className="mt-1 whitespace-pre-wrap break-all rounded-md bg-surface-secondary p-2 font-mono text-xs">
                <code translate="no">http://127.0.0.1:4219/#access_token=TOKEN</code>
              </pre>
            </li>
          </ol>
        </details>
      </div>
    </main>
  );
}
