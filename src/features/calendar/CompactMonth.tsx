// The month on a narrow page (a phone): a compact grid of day numbers with
// a dot per event (up to three), and the chosen day's events listed under
// it, as a phone's calendar shows a month. A tap chooses a day; its events
// open as in the agenda. The chosen day is the view's visible day, so Day
// view and Today keep it. The wide month (MonthView) is unchanged.
import { Scroll, Text, View } from "nsh";
import * as Calendar from "../../mail/calendar/calendar";
import { formatDate, WEEKDAYS } from "../../mail/calendar/format";
import { CLASS, FILL, LINE, cx, scaled, TEXT, TYPE } from "../../ui";
import { EventLine, eventTone } from "./parts";
import { controller, eventKey, view } from "./service";
import { WEEK_START } from "./view";
import type { CalendarEvent } from "./controller";

interface Day { isoDate: string; day: number; month: number; year: number; startMs: number; endMs: number; inMonth: boolean }

const CELL = () => scaled(44); // a touch target
const DOTS = 3;

function weekdayNames(): string[] {
  const out: string[] = [];
  for (let i = 0; i < 7; i++) out.push(WEEKDAYS[(WEEK_START + i) % 7].substring(0, 3));
  return out;
}

export function CompactMonth() {
  const days = () => view.days() as Day[];
  const weeks = () => Math.max(1, Math.ceil(days().length / 7));
  const chosenIso = () => Calendar.isoDate(new Date(view.visibleWeek())) as string;
  const chosen = () => days().find((day) => day.isoDate === chosenIso()) ?? null;
  const chosenEvents = () => {
    const day = chosen();
    return day ? (Calendar.eventsOnDay(controller.events(), day) as CalendarEvent[]).slice().sort(Calendar.compareEvents) : [];
  };
  return (
    <View testID="calendar-month" class="flex-1">
      <View testID="calendar-month-grid" class="border-b border-border px-1 pb-1">
        <View class="flex-row" style={{ height: scaled(28) }}>
          {weekdayNames().map((name) => (
            <View class="flex-1 items-center justify-center"><Text class={TEXT.caption}>{name}</Text></View>
          ))}
        </View>
        <Each of={Array.from({ length: weeks() }, (_, week) => week)} key="index">
          {(week) => (
            <View class="flex-row">
              <Each of={days().slice(week() * 7, week() * 7 + 7)} key={(day: Day) => day.isoDate}>
                {(day) => <DayCell day={day()} chosen={chosenIso() === day().isoDate} />}
              </Each>
            </View>
          )}
        </Each>
      </View>
      <Scroll class="flex-1">
        <View testID="calendar-month-day" class="gap-1.5 p-4">
          <Text role="header" class={TEXT.title}>
            {chosen() ? formatDate(new Date(chosen()!.startMs), "dddd, d MMMM") : ""}
          </Text>
          <If when={chosenEvents().length > 0} else={
            <Text class={TEXT.caption}>No events on this day.</Text>
          }>
            <Each of={chosenEvents()} key={(event: CalendarEvent) => eventKey(event)}>
              {(event) => (
                <View style={{ minHeight: CELL() }}>
                  <EventLine
                    testID={"calendar-day-event-" + eventKey(event())}
                    event={event()}
                    selected={view.selectedEventId() === eventKey(event())}
                    onPress={() => view.activateEvent(event())}
                  />
                </View>
              )}
            </Each>
          </If>
        </View>
      </Scroll>
    </View>
  );
}

function DayCell(props: { day: Day; chosen: boolean }) {
  const today = () => props.day.isoDate === view.todayIso();
  const events = () => Calendar.eventsOnDay(controller.events(), props.day) as CalendarEvent[];
  const count = () => events().length;
  return (
    <View
      testID={"calendar-day-" + props.day.isoDate}
      role="button"
      focusable
      accessibilityLabel={formatDate(new Date(props.day.startMs), "dddd, d MMMM") + (today() ? ", today" : "")
        + " · " + count() + (count() === 1 ? " event" : " events")}
      accessibilityState={{ selected: props.chosen }}
      onPress={() => view.showDate(props.day.startMs)}
      style={{ height: CELL(), cursor: "pointer" }}
      class={cx("flex-1 min-w-0 items-center justify-center gap-0.5 rounded-(--radius) border border-transparent",
        CLASS.wash, FILL.hover, LINE.focus)}
    >
      <View
        class={cx("items-center justify-center rounded-full",
          props.chosen ? (today() ? "bg-primary" : "bg-foreground") : "")}
        style={{ width: scaled(28), height: scaled(28) }}
      >
        <Text class={cx(TYPE.md, TEXT.mono,
          props.chosen ? (today() ? "text-primary-foreground font-semibold" : "text-background font-semibold")
            : today() ? "text-primary font-semibold"
            : props.day.inMonth ? "text-foreground" : "text-text-secondary")}>
          {String(props.day.day)}
        </Text>
      </View>
      <View class="flex-row gap-[3px]" style={{ height: 5 }}>
        <Each of={events().slice(0, DOTS)} key={(event: CalendarEvent) => eventKey(event)}>
          {(event) => <View class={cx("rounded-full", eventTone(event()).bar)} style={{ width: 5, height: 5 }} />}
        </Each>
      </View>
    </View>
  );
}
