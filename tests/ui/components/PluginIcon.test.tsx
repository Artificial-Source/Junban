import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("lucide-react", () => ({
  BarChart3: (props: any) => <svg data-testid="bar-chart-icon" {...props} />,
  CalendarDays: (props: any) => <svg data-testid="calendar-days-icon" {...props} />,
  CheckCircle2: (props: any) => <svg data-testid="check-circle-icon" {...props} />,
  Columns3: (props: any) => <svg data-testid="columns-icon" {...props} />,
  Compass: (props: any) => <svg data-testid="compass-icon" {...props} />,
  Lightbulb: (props: any) => <svg data-testid="lightbulb-icon" {...props} />,
  List: (props: any) => <svg data-testid="list-icon" {...props} />,
  Play: (props: any) => <svg data-testid="play-icon" {...props} />,
  Puzzle: (props: any) => <svg data-testid="puzzle-icon" {...props} />,
  Target: (props: any) => <svg data-testid="target-icon" {...props} />,
  Timer: (props: any) => <svg data-testid="timer-icon" {...props} />,
  XCircle: (props: any) => <svg data-testid="x-circle-icon" {...props} />,
  Zap: (props: any) => <svg data-testid="zap-icon" {...props} />,
}));

import { PluginIcon } from "../../../src/ui/components/PluginIcon.js";

describe("PluginIcon", () => {
  it("renders known icon tokens as Lucide icons case-insensitively", () => {
    render(<PluginIcon icon=" Timer " />);

    expect(screen.getByTestId("timer-icon")).toBeTruthy();
  });

  it("renders documented icon aliases as Lucide icons", () => {
    const { rerender } = render(<PluginIcon icon="bar-chart" />);
    expect(screen.getByTestId("bar-chart-icon")).toBeTruthy();

    rerender(<PluginIcon icon="columns" />);
    expect(screen.getByTestId("columns-icon")).toBeTruthy();

    rerender(<PluginIcon icon="list" />);
    expect(screen.getByTestId("list-icon")).toBeTruthy();
  });

  it("preserves unknown custom icon text", () => {
    render(<PluginIcon icon=" Custom-Icon " />);

    expect(screen.getByText("Custom-Icon")).toBeTruthy();
    expect(screen.queryByTestId("puzzle-icon")).toBeNull();
  });

  it("preserves emoji icons as custom text", () => {
    render(<PluginIcon icon=" 🚀 " />);

    expect(screen.getByText("🚀")).toBeTruthy();
    expect(screen.queryByTestId("puzzle-icon")).toBeNull();
  });

  it("uses the fallback icon when no icon is provided", () => {
    const { rerender } = render(<PluginIcon />);
    expect(screen.getByTestId("puzzle-icon")).toBeTruthy();

    rerender(<PluginIcon icon={null} />);
    expect(screen.getByTestId("puzzle-icon")).toBeTruthy();

    rerender(<PluginIcon icon="  " />);
    expect(screen.getByTestId("puzzle-icon")).toBeTruthy();
  });

  it("forwards icon sizing, classes, and custom fallbacks", () => {
    const { rerender } = render(
      <PluginIcon icon="timer" size={24} className="outer" iconClassName="icon-only" />,
    );

    const icon = screen.getByTestId("timer-icon");
    expect(icon.getAttribute("size")).toBe("24");
    expect(icon.getAttribute("class")).toContain("shrink-0");
    expect(icon.getAttribute("class")).toContain("icon-only");
    expect(icon.getAttribute("class")).toContain("outer");

    rerender(<PluginIcon icon="Custom" className="outer" textClassName="text-custom" />);
    const textIcon = screen.getByText("Custom");
    expect(textIcon.getAttribute("class")).toContain("shrink-0");
    expect(textIcon.getAttribute("class")).toContain("text-custom");
    expect(textIcon.getAttribute("class")).toContain("outer");

    rerender(<PluginIcon fallback="timer" />);
    expect(screen.getByTestId("timer-icon")).toBeTruthy();
  });
});
