// The main window's fields that stay on screen beside the lists, the reader and the calendar (the search, the
// assistant's). A press on those ends typing in the field, so their single keys (j, d, r) work. Not
// `Keyboard.dismiss()`: that also takes the keyboard from a draft in compose's own window.
import { cleanup } from "nsh";

const fields = new Set<() => void>();

/** `end` gives up a field's focus if it has it; called on a press until the calling component goes. */
export function endsTypingOnPress(end: () => void): void {
  fields.add(end);
  cleanup(() => void fields.delete(end));
}

export function endTyping(): void {
  for (const end of fields) end();
}
