// The header's search field. Port of omarchy/ui/components/SearchBar.qml:
// Return runs the query on the open mailbox, the clear button and Escape
// clear it, `/` focuses it, and a spinner says while the server searches.
// Writes `app.search`; the list feature reads `app.query()`.
import { cleanup, effect, signal, Text, untracked, View } from "nsh";
import { app } from "../app/store";
import { endsTypingOnPress } from "../app/typing";
import { keyReport, registerEscape } from "../keys/commands";
import { appleLook, FILL, IconButton, Input, scaled, Spinner, TEXT, Tooltip, cx } from "../ui";
import { Icon } from "../ui/Icon";

export const SEARCH_PLACEHOLDER = "Search mail — from:jane has:attachment";
/** A phone's field is too narrow for the query example; iOS says just "Search". */
export const PHONE_SEARCH_PLACEHOLDER = "Search";

// STOPGAP (remove when NSH delivers the press): on macOS a press inside a
// hidden title bar's area never arrives while a text field has the focus;
// no touch or press event reaches the content view, only the pointer's
// enter and moves. So each header button (Header.tsx ReleasesSearch, the
// button itself, not the gaps around it) lets go of the search field when
// the pointer comes over it (and on touch-in elsewhere), and the press that
// follows lands. Only a focused field is released. The cost: pointing at a
// header button while searching takes the keyboard from the field (its text
// stays). NSH issue
// draft: docs/NSH-PORT.md, "NSH issue: title-bar presses lost while a field
// is focused".
let blurActive: (() => void) | null = null;

/** Gives up the search field's focus, if it has it. See the STOPGAP note. */
export function releaseSearchFocus(): void {
  blurActive?.();
}

export interface SearchBarProps {
  /**
   * The phone's search row: an iOS search field (a filled rounded capsule,
   * the magnifier leading, the clear button inside its trailing edge, no
   * focus border) instead of the desktop's bordered field.
   */
  phone?: boolean;
}

/** The title bar's field in Apple's look: a quiet capsule, its edge only the focus. */
const APPLE_FIELD =
  "rounded-full border-transparent bg-foreground/7 hover:bg-foreground/7 pl-7.5 hover:border-transparent focus:bg-foreground/7 focus:border-primary";

export function SearchBar(props: SearchBarProps = {}) {
  let input: { focus(): void; blur(): void } | undefined;
  blurActive = () => {
    if (app.searchFocused()) input?.blur();
  };
  cleanup(() => {
    blurActive = null;
  });
  // The focus-out comes after the press: a mailbox opened by it ends the search, and a field still said to be edited
  // would keep the old text (the effect below).
  endsTypingOnPress(() => {
    if (!app.searchFocused()) return;
    input?.blur();
    app.setSearchFocused(false);
  });
  const draft = signal(app.query());
  const width = signal(0);

  // A search changed elsewhere (a mailbox switch, Back on the root) shows here,
  // except while the user is typing over it.
  effect(() => {
    const query = app.query();
    untracked(() => {
      if (!app.searchFocused() && draft() !== query) draft.set(query);
    });
  });
  // `/` asks for the focus.
  effect(() => {
    if (app.searchFocusRequests() > 0) untracked(() => input?.focus());
  });

  const clear = () => {
    draft.set("");
    if (app.query() !== "") app.search("");
  };

  // Escape in the field: clear the text if there is any, then give the
  // keyboard back. Registered at mount, so later layers (the assistant's,
  // a calendar preview) are offered Escape first.
  registerEscape(() => {
    if (!app.searchFocused()) return false;
    if (draft() !== "") clear();
    input?.blur();
    app.setSearchFocused(false);
    return true;
  });

  const field = () => (
    <Input
      ref={(r) => (input = r)}
      testID="header-search"
      size={props.phone ? "medium" : "small"}
      variant={props.phone ? "plain" : "default"}
      class={appleLook() && !props.phone ? APPLE_FIELD : undefined}
      value={draft()}
      placeholder={props.phone ? PHONE_SEARCH_PLACEHOLDER : SEARCH_PLACEHOLDER}
      accessibilityLabel="Search mail"
      autoCorrect={false}
      onChange={(e) => draft.set(e.value)}
      onSubmit={(e) => app.search(e.value.trim())}
    />
  );
  const searching = () => keyReport().serverSearching === true;

  if (props.phone) {
    // iOS's search field: 36pt, rounded 10, a quiet fill, the magnifier at the
    // leading edge and the clear button inside the trailing edge. The caret
    // says it has the focus, so no border is drawn.
    return (
      <View
        testID="header-search-field"
        class={cx("flex-row items-center gap-1 pl-2 pr-1", appleLook() ? "rounded-full" : "rounded-[10px]", FILL.raised, `h-[${Math.round(scaled(36))}px]`)}
        onLayout={(e) => width.set(e.bounds.size.width)}
        onFocusIn={() => app.setSearchFocused(true)}
        onFocusOut={() => app.setSearchFocused(false)}
      >
        <Icon name="search" size={16} class={TEXT.secondary} />
        <View class="flex-1 min-w-0">{field()}</View>
        <If when={searching()}>
          <View accessibilityLabel="Searching server">
            <Spinner size={scaled(12)} />
          </View>
        </If>
        <If when={draft() !== ""}>
          <IconButton testID="header-search-clear" icon="circle-x" label="Clear search" size="small" variant="ghost" onPress={clear} />
        </If>
      </View>
    );
  }

  return (
    <View
      class={cx("flex-row items-center gap-1")}
      onLayout={(e) => width.set(e.bounds.size.width)}
      onFocusIn={() => app.setSearchFocused(true)}
      onFocusOut={() => app.setSearchFocused(false)}
    >
      <View class="flex-1 justify-center">
        {field()}
        <If when={appleLook()}>
          <View class="absolute left-2.5 pointer-events-none"><Icon name="search" size={14} class={TEXT.secondary} /></View>
        </If>
      </View>
      <If when={searching()}>
        <View class={cx("flex-row items-center gap-1")} accessibilityLabel="Searching server">
          <Spinner size={scaled(12)} />
          <If when={width() >= 260}>
            <Text class={TEXT.caption}>Searching server</Text>
          </If>
        </View>
      </If>
      <If when={draft() !== ""}>
        <IconButton
          icon="x"
          label="Clear search"
          size="small"
          variant="ghost"
          tooltip={<Tooltip label="Clear search · esc" />}
          onPress={clear}
        />
      </If>
    </View>
  );
}
