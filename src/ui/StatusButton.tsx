// A status line control, 20pt tall, that fills on hover and is drawn without
// a border, so it sits inside the 28pt line with 4 clear above and below
// rather than meeting the window's edge as a 26pt bordered button would: an
// icon square, or a caption (the address, where no sidebar shows it).
import { Text, View } from "nsh";
import { Icon, type IconKey } from "./Icon";
import { CLASS } from "./motion";
import { cx, FILL, RADIUS, RING, sizedBox, TYPE } from "./tokens";
import { Tooltip } from "./Tooltip";

export interface StatusButtonProps {
  /** An icon square; without one the button shows `text`. */
  icon?: IconKey;
  /** A caption instead of an icon (plain text: it may be the user's own name or address). */
  text?: string;
  /** What it does, for its tooltip and screen readers ("Hide the sidebar"). */
  label: string;
  /** Its key, shown in the tooltip as this platform writes it ("["). */
  shortcut?: string;
  /** Without one, the press is a popover trigger's (it opens what wraps it). */
  onPress?: () => void;
  /** Its popover is open: it stays selected and its tooltip steps aside. */
  popupOpen?: boolean;
  testID?: string;
}

const SQUARE = 20;
const GLYPH = 14;

export function StatusButton(props: StatusButtonProps) {
  return (
    <View
      testID={props.testID}
      role="button"
      focusable
      accessibilityLabel={props.label}
      accessibilityState={{ selected: !!props.popupOpen, expanded: props.popupOpen }}
      onPress={props.onPress ? () => props.onPress!() : undefined}
      tooltip={props.popupOpen ? undefined : <Tooltip label={props.label} shortcut={props.shortcut ?? null} />}
      class={cx(
        "group flex-row items-center justify-center",
        props.icon ? sizedBox("size-5", "size", SQUARE) : cx(sizedBox("h-5", "h", SQUARE), sizedBox("px-1.5", "px", 6)),
        props.popupOpen ? cx(FILL.selected, "text-foreground") : cx(FILL.hover, "text-text-secondary hover:text-foreground"),
        RADIUS,
        RING.rest,
        RING.focus,
        FILL.pressed,
        CLASS.pressIcon,
      )}
    >
      <If when={props.icon} else={<Text class={cx(TYPE.sm, "line-clamp-1", props.popupOpen ? "text-foreground" : "text-text-secondary group-hover:text-foreground")}>{props.text ?? ""}</Text>}>
        <Icon name={props.icon!} size={GLYPH} />
      </If>
    </View>
  );
}
