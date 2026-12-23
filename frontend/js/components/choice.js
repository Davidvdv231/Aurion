// A row of options where one is chosen. Real radio buttons, so arrow keys work by themselves.

import { h } from "../dom.js";

let groups = 0;

/**
 * options: [{ value, label }]. `onChange` gets the value as text.
 * Returns { element, set(value) }.
 */
export function createChoice({ legend, options, value, onChange, small = false }) {
  const name = `choice-${++groups}`;
  const inputs = options.map((option) => h("input", {
    type: "radio", name, value: option.value, checked: String(option.value) === String(value),
  }));
  const element = h("fieldset", { class: `choice${small ? " choice-small" : ""}` },
    h("legend", {}, legend),
    h("div", { class: "choice-options" },
      options.map((option, index) => h("label", {}, inputs[index], h("span", {}, option.label)))));
  element.addEventListener("change", (event) => onChange(event.target.value));
  return {
    element,
    set(next) {
      for (const input of inputs) input.checked = input.value === String(next);
    },
  };
}
