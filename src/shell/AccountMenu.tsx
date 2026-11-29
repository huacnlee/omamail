// The status bar's address, shown only where no sidebar is (a narrow window,
// compose, setup): which mailbox the window is in, opening the account
// switcher (Alt+A) that the mailbox feature draws. With a sidebar, its
// footer is the address and the switcher's anchor. Port of App.qml's
// accountControl. Labels are the user's own names and addresses, shown as
// plain text.
import { app } from "../app/store";
import { AccountSwitcher, UNIFIED_LABEL } from "../features/mailbox";
import { StatusButton } from "../ui";

export function accountTitle(): string {
  const accounts = app.accounts();
  if (accounts.length === 0) return "No mailbox";
  if (app.unified()) return UNIFIED_LABEL;
  const account = app.account();
  return account ? account.email || account.label : accounts[0].email;
}

export function AccountMenu() {
  return (
    <AccountSwitcher
      placement="top"
      // At the line's leading edge: the switcher opens above it, lined up with its start.
      align="start"
      // A quiet status line control: its tooltip names Alt+A, and hides while
      // the switcher is open so it never covers it.
      trigger={(open: boolean) => (
        <StatusButton
          testID="status-account"
          text={accountTitle()}
          label={"Mailbox: " + accountTitle() + ". Switch account..."}
          shortcut="alt-a"
          popupOpen={open}
        />
      )}
    />
  );
}
