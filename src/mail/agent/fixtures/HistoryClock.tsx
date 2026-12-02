import { localeSettings, mount, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { localeHourCycle } from "../../../features/calendar/time";
import { historyLabel, historyParts } from "../agent";

function HistoryClock() {
  const job = { id: "clock", created: new Date(2026, 9, 22, 15, 5, 7).getTime() / 1000, subject: "Synthetic conversation" };
  return <View accessibilityLabel={historyLabel(job, localeHourCycle())}>
    <Text>{historyParts(job, localeHourCycle()).time}</Text>
    <Text>{historyParts(job).title}</Text>
    <Text>{"Default " + (localeSettings(), historyParts(job).time)}</Text>
  </View>;
}

mount(() => <Window id="main">{HistoryClock}</Window>);
