// A list row a finger swipes sideways, as Mail on iOS: the row follows the
// finger and uncovers the action of that side behind it; let go past the
// threshold (or thrown) the action runs, else the row springs home.
//
// Rows are recycled cells: the offset is reset whenever `resetKey` (the row's
// identity) changes, so a cell reused for another message starts at rest.
// The drag is the platform's pan (`pan` + `panActivation`), decided on the main
// thread so the list keeps vertical scrolls. The actions stay reachable
// without the gesture: the row's menu, its accessibility actions and the
// selection bar.
import { Easing, effect, reduceMotion, signal, Text, untracked, View, AnimatedValue, type JSX } from "nsh";
import { Icon, type IconKey } from "./Icon";
import { scaled } from "./font";
import { DURATION } from "./motion";
import { cx, TYPE } from "./tokens";

/** One side's action of a `SwipeRow`. */
export interface SwipeAction {
  /** Stable name ("trash"), for tests. */
  name: string;
  /** What it does ("Trash", "Mark read"), drawn under its glyph. */
  label: string;
  icon: IconKey;
  /** danger for a destructive action, primary otherwise. */
  tone: "primary" | "danger";
  /** Runs once the row has settled (a removing action slides the row out first). */
  onPerform: () => void;
  /** The action takes the row away (trash, archive): the row slides out before it runs. */
  removes?: boolean;
}

export interface SwipeRowProps {
  /** The row's identity: a change resets the offset (a recycled cell). */
  resetKey: string;
  /** The action uncovered on the leading side, by a swipe toward the trailing edge. */
  leading?: SwipeAction;
  /** The action uncovered on the trailing side, by a swipe toward the leading edge. */
  trailing?: SwipeAction;
  /** No swipes (ticking rows): presses only. */
  disabled?: boolean;
  /** The row, opaque: it covers the actions at rest. */
  children: JSX.Element;
  testID?: string;
}

/** The share of the row's width past which a release runs the action. */
export const SWIPE_COMMIT = 0.35;
/** A release at least this far and this fast (points / second) toward a side runs it too. */
const FLING_DISTANCE = 40;
const FLING_SPEED = 600;

/** Which side's action a release runs: `"leading"`, `"trailing"` or none. */
export function swipeOutcome(dx: number, vx: number, width: number): "leading" | "trailing" | null {
  if (width <= 0) return null;
  const flung = Math.abs(dx) >= FLING_DISTANCE && Math.abs(vx) >= FLING_SPEED && Math.sign(vx) === Math.sign(dx);
  if (Math.abs(dx) >= width * SWIPE_COMMIT || flung) return dx > 0 ? "leading" : "trailing";
  return null;
}

export function SwipeRow(props: SwipeRowProps) {
  const offset = new AnimatedValue(0);
  const width = signal(0);

  effect(() => {
    props.resetKey;
    offset.set(0);
  });

  // The row moves only toward the sides that have an action, and no further than its width.
  const shift = () => {
    const w = Math.max(1, width());
    return offset.interpolate({
      inputRange: [-w, 0, w],
      outputRange: [props.trailing ? -w : 0, 0, props.leading ? w : 0],
    });
  };

  const settle = (to: number) => {
    if (reduceMotion()) {
      offset.set(to);
      return Promise.resolve();
    }
    return offset.timing(to, { duration: DURATION.normal, easing: Easing.out(Easing.cubic) }).then(() => undefined);
  };

  const release = (dx: number, vx: number) => {
    const w = untracked(width);
    const outcome = swipeOutcome(dx, vx, w);
    const action = outcome === "leading" ? props.leading : outcome === "trailing" ? props.trailing : undefined;
    if (!action) {
      void settle(0);
      return;
    }
    if (action.removes) {
      const key = untracked(() => props.resetKey);
      void settle(outcome === "leading" ? w : -w).then(() => {
        action.onPerform();
        // The row normally leaves the list (the cell is reused and reset); if it stays, it comes back.
        setTimeout(() => {
          if (untracked(() => props.resetKey) === key) void settle(0);
        }, DURATION.slow * 2);
      });
    } else {
      void settle(0).then(() => action.onPerform());
    }
  };

  const tone = (a: SwipeAction | undefined) => (a?.tone === "danger" ? "bg-danger" : "bg-primary");
  const half = (a: SwipeAction | undefined, edge: "start" | "end") => (
    <View class={cx("flex-1 flex-row items-center px-6", a ? tone(a) : "", edge === "end" ? "justify-end" : "justify-start")}>
      <If when={a}>
        <View class="items-center gap-1">
          <Icon name={a!.icon} size={scaled(20)} class="text-primary-foreground" />
          <Text class={cx(TYPE.sm, "font-semibold text-primary-foreground")}>{a!.label}</Text>
        </View>
      </If>
    </View>
  );

  return (
    <View
      testID={props.testID}
      class="relative w-full overflow-hidden"
      onLayout={(e) => width.set(e.bounds.size.width)}
    >
      {/* Each side's action at its edge: the row uncovers the half it moves away from. */}
      <View class="absolute inset-0 flex-row" accessibilityElementsHidden>
        {half(props.leading, "start")}
        {half(props.trailing, "end")}
      </View>
      <View
        class="w-full bg-background"
        pan={props.disabled ? undefined : { x: offset }}
        panActivation={props.disabled ? undefined : { activeOffsetX: 12, failOffsetY: 10 }}
        onPanEnd={
          props.disabled
            ? undefined
            : (e) => {
                if (e.cancelled) void settle(0);
                else release(e.translation.x, e.velocity.x);
              }
        }
        style={{ transform: [{ translateX: shift() }] }}
      >
        {props.children}
      </View>
    </View>
  );
}
