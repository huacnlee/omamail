// One launch on the stand-in backend its test hands in: the registry and the
// stored settings read as the Shell reads them, the status bar's switcher, and
// which view opened. For bootstrap.launch.test.tsx.
import { mount, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { AccountSwitcher } from "../../features/mailbox/AccountSwitcher";
import { rememberMailboxChoice } from "../../features/mailbox/remember";
import { settings } from "../../features/settings/store";
import { accountsStore } from "../../mail/accounts-store";
import { Button } from "../../ui";
import { loadAccounts } from "../bootstrap";
import { app } from "../store";

// As the Shell starts.
rememberMailboxChoice();
void loadAccounts();
void settings.load();
accountsStore.start();

mount(() => (
  <Window id="main" title="Omamail">
    {() => (
      <View class="flex-1 bg-background p-4 gap-2">
        <Text testID="open-view">{app.unified() ? "view unified" : "view " + app.accountId()}</Text>
        <AccountSwitcher placement="bottom" trigger={<Button testID="open-switcher" label="Mailboxes" size="small" variant="ghost" />} />
      </View>
    )}
  </Window>
));
