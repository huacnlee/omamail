// Synthetic invitation and agent cards: no account, backend or event writes.
import { mount, View } from "nsh";
import { Window } from "nsh/desktop";
import { setThemeMode } from "../../../ui";
import { startTheme } from "../../../ui/theme";
import * as Calendar from "../../../mail/message/calendar";
import { InviteCard, SuggestionsCard } from "../Cards";

const invite = Calendar.invitationFrom([
  "BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VEVENT", "UID:clock@example.test",
  "DTSTART;TZID=Example/Clock:20261022T233000", "DTEND;TZID=Example/Clock:20261023T001500",
  "SUMMARY:Late meeting", "END:VEVENT", "END:VCALENDAR",
].join("\r\n"), "REQUEST");

const suggestion = {
  key: "clock:0", jobId: "clock", index: 0, title: "Suggested meeting",
  startMs: new Date(2026, 9, 22, 23, 30).getTime(),
  endMs: new Date(2026, 9, 23, 0, 15).getTime(),
  allDay: false, location: "", notes: "Original notes say 23:30.",
};

mount(() => {
  setThemeMode("dark");
  startTheme();
  return <Window id="main" title="Clock cards">{() => (
    <View class="flex-1 bg-background p-3 gap-3">
      <InviteCard invite={invite} response="" canRespond={false} sending={false}
        fallbackAvailable={false} calendarUrl="" onRespond={() => {}} onMailOnly={() => {}} onOpen={() => {}} />
      <SuggestionsCard suggestions={[suggestion]} onAdd={() => {}} onDismiss={() => {}} />
    </View>
  )}</Window>;
});
