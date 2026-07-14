import React from "react";
import { AlertTriangle } from "lucide-react";
import { createLogger } from "../../utils/logger.js";
import { copyTextToClipboard, formatErrorLog, recordError } from "../errors/error-log.js";

const log = createLogger("ui");

interface ErrorBoundaryProps {
  children: React.ReactNode;
  fallback?: React.ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
  copied: boolean;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, error: null, copied: false };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error, copied: false };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    recordError("react.error-boundary", error, {
      componentStack: errorInfo.componentStack ?? undefined,
    });
    log.error("ErrorBoundary caught an error", {
      error: error.message,
      componentStack: errorInfo.componentStack ?? undefined,
    });
  }

  handleReset = () => {
    this.setState({ hasError: false, error: null, copied: false });
  };

  handleCopyLog = async () => {
    try {
      await copyTextToClipboard(formatErrorLog());
      this.setState({ copied: true });
    } catch {
      this.setState({ copied: false });
    }
  };

  render() {
    if (this.state.hasError) {
      if (this.props.fallback) {
        return this.props.fallback;
      }

      return (
        <div role="alert" className="flex flex-col items-center justify-center p-8 text-center">
          <AlertTriangle size={32} className="text-error mb-3" />
          <h2 className="text-lg font-semibold text-error mb-2">Something went wrong</h2>
          <p className="text-sm text-on-surface-secondary mb-4">
            {this.state.error?.message ?? "An unexpected error occurred."}
          </p>
          <div className="flex flex-wrap justify-center gap-2">
            <button
              onClick={this.handleReset}
              className="px-4 py-2 text-sm bg-accent-action text-on-accent-action rounded-lg hover:bg-accent-action-hover transition-colors"
            >
              Try Again
            </button>
            <button
              onClick={() => void this.handleCopyLog()}
              className="px-4 py-2 text-sm border border-border rounded-lg text-on-surface-secondary hover:bg-surface-secondary transition-colors"
            >
              {this.state.copied ? "Copied" : "Copy Error Log"}
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
