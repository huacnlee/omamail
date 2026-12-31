// Shapes of what is coming, so a pane does not jump when it lands
// (ListSkeleton.qml, ReaderSkeleton.qml). A word like "Opening..." says
// nothing the click did not already say.
import { View, type JSX } from "nsh";
import { scaled } from "./font";
import { appleLook } from "./theme";
import { cx, FILL, RADIUS, sizedBox } from "./tokens";

export interface SkeletonBarProps {
  /** Width as a fraction of the line (0..1). */
  width: number;
  /** Height in points. */
  height: number;
}

/** One placeholder line. Use it inside a `Skeleton`. */
export function SkeletonBar(props: SkeletonBarProps) {
  return (
    <View
      class={cx(FILL.ghost, RADIUS)}
      style={{ width: `${Math.max(0.01, Math.min(1, props.width)) * 100}%`, height: props.height }}
    />
  );
}

export interface SkeletonProps {
  /** What screen readers hear is loading ("Loading messages"). */
  label: string;
  children?: JSX.Element;
  testID?: string;
}

/** A group of static placeholder shapes, announced as loading. */
export function Skeleton(props: SkeletonProps) {
  return (
    <View
      testID={props.testID}
      role="progressbar"
      accessibilityLabel={props.label}
      accessibilityState={{ busy: true }}
    >
      {props.children}
    </View>
  );
}

/** Rows shaped like message summaries: subject, sender, snippet. */
export const LIST_ROW_WIDTHS = [0.76, 0.61, 0.84, 0.69, 0.79, 0.57] as const;

export interface ListSkeletonProps {
  /** How many rows (default 6). */
  rows?: number;
  testID?: string;
}

export function ListSkeleton(props: ListSkeletonProps) {
  const widths = () => Array.from({ length: props.rows ?? LIST_ROW_WIDTHS.length }, (_, i) => LIST_ROW_WIDTHS[i % LIST_ROW_WIDTHS.length]!);
  return (
    <Skeleton label="Loading messages" testID={props.testID ?? "list-skeleton"}>
      {/* The geometry of the rows it stands for (ListRow fixedHeight in a
          MessageList): 96pt rows, the rows' insets, the list's 8pt below the last. */}
      <View class={cx(sizedBox("pb-2", "pb", 8))}>
        <Each of={widths()} key="index">
          {(w) => (
            <View class={cx(sizedBox("h-[80px]", "h", 80), "flex-row items-center", sizedBox("px-4", "px", 16))}>
              {/* The sender's avatar, as ListRow draws it in Apple's look. */}
              <If when={appleLook()}>
                <View class={cx("shrink-0 rounded-full", FILL.ghost)} style={{ width: scaled(32), height: scaled(32), marginRight: scaled(10) }} />
              </If>
              <View class="flex-1 min-w-0 gap-[5px]">
                <SkeletonBar width={w()} height={9} />
                <SkeletonBar width={Math.max(0.28, w() - 0.34)} height={8} />
                <SkeletonBar width={Math.min(0.72, w() + 0.08)} height={7} />
              </View>
            </View>
          )}
        </Each>
      </View>
    </Skeleton>
  );
}

/** Body paragraph lines; 0 is the gap between paragraphs. */
export const READER_BODY_WIDTHS = [0.96, 0.99, 0.72, 0, 0.94, 0.88, 0.97, 0.54, 0, 0.92, 0.63] as const;

/** A message on its way: a two-line subject, sender and meta lines, a rule, then paragraphs. */
export function ReaderSkeleton(props: { testID?: string }) {
  return (
    <Skeleton label="Loading message" testID={props.testID ?? "reader-skeleton"}>
      <View class={cx("gap-2 p-3.5")}>
        <SkeletonBar width={0.82} height={13} />
        <SkeletonBar width={0.46} height={13} />
        <View class={cx("h-1")} />
        <SkeletonBar width={0.38} height={9} />
        <SkeletonBar width={0.52} height={8} />
        <View class={cx("h-2.5")} />
        <View class="h-px bg-border" />
        <View class={cx("h-1.5")} />
        <Each of={READER_BODY_WIDTHS} key="index">
          {(w) => (
            <View class={w() === 0 ? "h-2.5" : "h-[15px]"}>
              <If when={w() !== 0}>
                <SkeletonBar width={w()} height={8} />
              </If>
            </View>
          )}
        </Each>
      </View>
    </Skeleton>
  );
}
