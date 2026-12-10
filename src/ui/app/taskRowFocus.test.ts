import { afterEach, describe, expect, it } from "vitest";
import { currentTaskRow } from "./taskRowFocus";

const main = document.createElement("main");
document.body.append(main);
afterEach(() => (main.innerHTML = ""));

function mount(html: string) {
  main.innerHTML = html;
  return (id: string) => main.querySelector<HTMLElement>(`#${id}`)!;
}

describe("currentTaskRow", () => {
  it("resolves the row from a control beside its focus control, such as the more-actions button", () => {
    const get = mount(`
      <div><button id="a" data-task-focus-control></button><div><button id="a-more"></button></div></div>
      <div><button id="b" data-task-focus-control></button><div><button id="b-more"></button></div></div>`);
    expect(currentTaskRow(main, get("a-more"))).toBe(get("a"));
    expect(currentTaskRow(main, get("b-more"))).toBe(get("b"));
  });

  it("resolves a control nested in a focus control row, and the focus control itself", () => {
    const get = mount(
      `<div id="a" data-task-focus-control role="button" tabindex="0"><button id="a-more"></button></div>`,
    );
    expect(currentTaskRow(main, get("a-more"))).toBe(get("a"));
    expect(currentTaskRow(main, get("a"))).toBe(get("a"));
  });

  it("does not mistake the list container for the only row's control", () => {
    mount(`<div><button id="a" data-task-focus-control></button></div>`);
    expect(currentTaskRow(main, main)).toBeNull();
  });

  it("does not guess a row for a control outside every row", () => {
    const get = mount(`
      <button id="toolbar"></button>
      <ul><li><button id="a" data-task-focus-control></button></li>
      <li><button id="b" data-task-focus-control></button></li></ul>`);
    expect(currentTaskRow(main, get("toolbar"))).toBeNull();
    expect(currentTaskRow(main, document.body)).toBeNull();
    expect(currentTaskRow(main, main)).toBeNull();
    expect(currentTaskRow(main, null)).toBeNull();
  });
});
