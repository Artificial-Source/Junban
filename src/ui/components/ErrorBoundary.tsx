import { Component, type ReactNode } from "react";
import { recordFrontendError } from "../lib/supportReport";

let mountedBoundaries = 0;
const onScriptError = () => recordFrontendError("script_error");
const onUnhandledRejection = () => recordFrontendError("unhandled_rejection");

interface ErrorBoundaryProps {
  children: ReactNode;
  fallback: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidMount(): void {
    if (++mountedBoundaries === 1) {
      window.addEventListener("error", onScriptError);
      window.addEventListener("unhandledrejection", onUnhandledRejection);
    }
  }

  componentWillUnmount(): void {
    if (--mountedBoundaries === 0) {
      window.removeEventListener("error", onScriptError);
      window.removeEventListener("unhandledrejection", onUnhandledRejection);
    }
  }

  componentDidCatch(): void {
    recordFrontendError("render_error");
  }

  render(): ReactNode {
    if (this.state.hasError) {
      return this.props.fallback;
    }
    return this.props.children;
  }
}
