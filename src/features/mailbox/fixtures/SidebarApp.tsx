// A test entry: the sidebar alone in a window, on the accounts the backend
// stand-in reports, with the keys the shell routes. Keeps the sidebar's tests
// independent of the other panes.
import { keymap, mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { loadAccounts } from "../../../app/bootstrap";
import { app } from "../../../app/store";
import { verifyM365Account } from "../../../mail/providers/m365-check";
import { useKeyRouter } from "../../../keys/router";
import { Omarchy, Toaster } from "../../../ui";
import { MailboxDialogs, MailboxSidebar } from "../Sidebar";
import { MailboxTabs } from "../MailboxTabs";
import { openLabelPicker, openMovePicker } from "../MessagePicker";
import { mailboxStore } from "../store";
import { Button } from "../../../ui";

function Harness() {
  useKeyRouter();
  // What a picker chose, for the tests: "<label id> <message ids>".
  const chosen = signal("");
  const record = (id: string, ids: string[]) => chosen.set(`${id} ${ids.join(",")}`);
  // As accounts' startAccounts() does for each restored Microsoft 365 mailbox.
  void loadAccounts().then(() => {
    for (const a of app.accounts()) if (a.provider === "m365") verifyM365Account(a.id).catch(() => {});
  });
  return (
    <View class="flex-1 flex-row bg-background">
      <View class="w-[184px] bg-muted border-r border-border">
        <MailboxSidebar />
      </View>
      <MailboxDialogs />
      <View class="flex-1">
        <MailboxTabs />
        {/* The list's v and l keys, on one synthetic message. */}
        <Button testID="open-move-picker" label="Move message" size="small" variant="ghost" onPress={() => openMovePicker(["m1"], record)} />
        <Button testID="open-label-picker" label="Label message" size="small" variant="ghost" onPress={() => openLabelPicker(["m1"], record)} />
        <Text testID="picker-chosen">{chosen()}</Text>
      </View>
      <Toaster />
    </View>
  );
}

mount(() => {
  Omarchy.followSystem();
  // What a pressed notification does behind an open picker: another account, another folder.
  keymap.bind("mod+alt+1", () => app.openAccount(app.accounts()[1].id), { when: "always" });
  keymap.bind("mod+alt+2", () => app.openMailbox("starred"), { when: "always" });
  // Reads the labels again, as a sync does behind an open picker.
  keymap.bind("mod+alt+3", () => void mailboxStore.reloadLabels(app.accountId()), { when: "always" });
  return <Window id="main" title="Omamail">{() => <Harness />}</Window>;
});
