// Segmented tabs as the compact window's mailbox strip draws them, for
// tabs.test.tsx: a label with nothing after it sits in its tab's centre.
import { mount, View } from "nsh";
import { Window } from "nsh/desktop";
import { Tab, Tabs } from "../Tabs";
import { setThemeMode, startTheme } from "../theme";

mount(() => {
  setThemeMode("dark");
  startTheme();
  return (
    <Window id="tabs" title="Tabs" defaultSize={{ width: 600, height: 200 }}>
      {() => (
        <View class="flex-1 bg-background items-start p-4">
          <Tabs variant="segmented" accessibilityLabel="Mailboxes">
            <Tab testID="tab-inbox" value="inbox" label="Inbox" />
            <Tab testID="tab-starred" value="starred" label="Starred" />
          </Tabs>
        </View>
      )}
    </Window>
  );
});
