// Your own order for courses and lessons.
import { h } from "/extension/lib/dom.js";

const arrow = (text, label, onclick) => h("button", { type: "button", className: "plain move", "aria-label": label, title: label, onclick }, text);

/**
 * A list to put in order, by dragging a line or with its arrows. `sections` are programs or modules: [{ name, items: [{ id, name }] }].
 * A line stays in its own section. `save` gets every id, in the new order.
 */
export function arrange(sections, save) {
  const box = h("div", { className: "arrange" });
  let dragged = null;

  // the first one can't go up, the last one can't go down
  const refresh = () => {
    for (const el of box.querySelectorAll("[data-move]")) {
      const [up, down] = el.querySelector(".moves").children;
      up.disabled = !el.previousElementSibling?.matches("[data-move]");
      down.disabled = !el.nextElementSibling;
    }
  };
  const done = () => {
    refresh();
    save([...box.querySelectorAll("[data-id]")].map((el) => el.dataset.id));
  };
  const moves = (name, mine) => {
    const move = (by) => (e) => {
      const el = mine();
      if (by < 0) el.previousElementSibling.before(el);
      else el.nextElementSibling.after(el);
      done();
      const pressed = e.currentTarget;
      (pressed.disabled ? (pressed.previousElementSibling ?? pressed.nextElementSibling) : pressed).focus();
      el.scrollIntoView({ block: "nearest" });
    };
    return h("span", { className: "moves" }, arrow("↑", `Move up: ${name}`, move(-1)), arrow("↓", `Move down: ${name}`, move(1)));
  };

  const line = ({ id, name }) => {
    const el = h("div", { className: "line", draggable: true, "data-id": id, "data-move": "" }, h("strong", { dir: "auto" }, name), moves(name, () => el));
    el.addEventListener("dragstart", (e) => {
      dragged = el;
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", name);
      el.classList.add("dragged");
    });
    el.addEventListener("dragover", (e) => {
      if (dragged?.parentElement !== el.parentElement) return;
      e.preventDefault();
      if (dragged === el) return;
      const { top, height } = el.getBoundingClientRect();
      if (e.clientY < top + height / 2) el.before(dragged);
      else el.after(dragged);
    });
    el.addEventListener("drop", (e) => e.preventDefault());
    el.addEventListener("dragend", () => {
      dragged = null;
      el.classList.remove("dragged");
      done();
    });
    return el;
  };

  box.append(
    ...sections.map(({ name, items }) => {
      const many = sections.length > 1;
      const el = h(
        "section",
        many ? { "data-move": "" } : {},
        (name || many) && h("div", { className: "head" }, h("h2", { dir: "auto" }, name || "The rest"), many && moves(name || "The rest", () => el)),
        h("div", {}, items.map(line)),
      );
      return el;
    }),
  );
  refresh();
  return box;
}
