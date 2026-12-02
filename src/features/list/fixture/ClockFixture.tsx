// Production mail rows and reader header on fixed synthetic summaries. No
// backend, provider, or real mailbox participates in this clock fixture.
import { mount, Storage, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { prefs } from "../../../app/prefs";
import { app } from "../../../app/store";
import { hydrateSummary } from "../../../mail/listModel";
import { setThemeMode, TEXT } from "../../../ui";
import { startTheme } from "../../../ui/theme";
import { Header } from "../../reader/Header";
import { MessageRow } from "../Row";
import { listStore } from "../store";

const now = new Date(2026, 10, 27, 18, 0);
const message = hydrateSummary({
  id: "clock", from: { display: "Ann Lee", email: "ann@example.com" },
  subject: "Clock display", snippet: "Synthetic mail for clock regression tests.",
  dateMs: new Date(2026, 10, 27, 16, 2).getTime(),
  fullTime: "Nov 27, 2026 16:02", to: [{ display: "A long recipient name", email: "jane@example.com" }],
}, now);
const relative = { ...message, id: "relative", subject: "Relative label", time: "5m" };

prefs.useMemory();
listStore.preview({ fixture: [message, relative] });

mount(() => {
  setThemeMode("dark");
  startTheme();
  void Storage.getItem("clock.theme").then((value) => { if (value === "light") setThemeMode("light"); });
  app.setAccounts([{ id: "fixture", email: "jane@example.com", provider: "gmail", label: "Jane" }]);
  app.openAccount("fixture");
  return (
    <Window id="main" title="Mail clocks" defaultSize={{ width: 460, height: 560 }}>
      {() => (
        <View class="flex-1 bg-background gap-4">
          <View>
            <MessageRow item={() => message} index={() => 0} />
            <MessageRow item={() => relative} index={() => 1} />
          </View>
          <View class="p-4" testID="clock-header-container">
            <Header summary={message} width={280} onStar={() => {}} onContinueDraft={() => {}} note={() => {}} />
          </View>
          <Text testID="clock-original" class={TEXT.caption}>{"Stored: " + message.time + " / " + message.fullTime}</Text>
        </View>
      )}
    </Window>
  );
});
