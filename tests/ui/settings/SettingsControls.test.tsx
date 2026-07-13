import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  ColorSwatchPicker,
  SegmentedControl,
  SettingRow,
  SettingSelect,
  Toggle,
} from "../../../src/ui/views/settings/components.js";

describe("Settings shared control semantics", () => {
  it("associates visible row labels and descriptions with native selects", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();

    render(
      <SettingRow label="Week starts on" description="Controls calendar ordering">
        <SettingSelect
          label="Week starts on"
          value="sunday"
          onChange={onChange}
          options={[
            { value: "sunday", label: "Sunday" },
            { value: "monday", label: "Monday" },
          ]}
        />
      </SettingRow>,
    );

    const select = screen.getByRole("combobox", { name: "Week starts on" });
    expect(select).toHaveAccessibleDescription("Controls calendar ordering");
    await user.selectOptions(select, "monday");
    expect(onChange).toHaveBeenCalledWith("monday");
  });

  it("uses native radio state and keyboard interaction for segmented controls", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();

    function Harness() {
      const [value, setValue] = useState("12h");
      return (
        <SegmentedControl
          label="Time format"
          value={value}
          onChange={(nextValue) => {
            setValue(nextValue);
            onChange(nextValue);
          }}
          options={[
            { value: "12h", label: "12-hour" },
            { value: "24h", label: "24-hour" },
          ]}
        />
      );
    }

    render(<Harness />);
    const current = screen.getByRole("radio", { name: "12-hour" });
    const next = screen.getByRole("radio", { name: "24-hour" });
    expect(current).toBeChecked();
    expect(next).not.toBeChecked();

    current.focus();
    await user.keyboard("{ArrowRight}");
    expect(next).toBeChecked();
    expect(onChange).toHaveBeenCalledWith("24h");
  });

  it("requires a name and exposes checked and disabled toggle state", () => {
    render(
      <SettingRow label="Dependent setting">
        <Toggle label="Dependent setting" enabled={false} disabled onToggle={vi.fn()} />
      </SettingRow>,
    );

    const toggle = screen.getByRole("checkbox", { name: "Dependent setting" });
    expect(toggle).not.toBeChecked();
    expect(toggle).toBeDisabled();
  });

  it("exposes accent colors as a named radio group with checked state", () => {
    render(
      <ColorSwatchPicker
        label="Accent color"
        colors={["#111111", "#222222"]}
        value="#222222"
        onChange={vi.fn()}
      />,
    );

    expect(screen.getByRole("group", { name: "Accent color" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Accent color #222222" })).toBeChecked();
  });
});
