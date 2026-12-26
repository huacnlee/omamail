// The reader alone in a window, on one account, for reader.test.tsx: Gmail,
// or the provider the test stores under `harness.provider`. The message to
// open is the one the stand-in backend names (`m1`). `harness.look` holds a
// finished events look for it, as the runner would list it. A Microsoft 365
// harness asks its mailbox check once, as accounts does at sign-in.
// `harness.compact` stands the reader alone, as the shell's one-column
// layout does: Back clears the selection. The window's status line is drawn
// under the reader, as text only. The shortcuts work as in the app.
import { batch, mount, signal, Storage, Text } from "nsh";
import { Window } from "nsh/desktop";
import { app } from "../../../app/store";
import { Button, Omarchy } from "../../../ui";
import { useKeyRouter } from "../../../keys/router";
import { MovePicker } from "../../mailbox";
import { verifyM365Account } from "../../../mail/providers/m365-check";
import { runner } from "../../assistant/service";
import { Reader } from "../index";
import { reader } from "../store";

mount(() => {
  Omarchy.followSystem();
  useKeyRouter();
  const compact = signal(false);
  const next = signal("");
  void Storage.getItem("harness.next").then((value) => next.set(value ?? ""));
  function nextMessage() {
    if (next() !== "account") {
      app.select("m2");
      return;
    }
    const second = { id: "other@example.com", email: "other@example.com", provider: "gmail", label: "Other" };
    // A mail notification batches a switch and a selection. Both accounts
    // can use the same provider ID.
    batch(() => {
      app.setAccounts([...app.accounts(), second]);
      app.openAccount(second.id);
      app.select("m1");
    });
  }
  // A notification pressed while the question is up opens its own message; the
  // question is then accepted. A test cannot press anything behind a dialog.
  async function acceptAfterSwitch() {
    nextMessage();
    return true;
  }
  void Storage.getItem("harness.compact").then((v) => compact.set(v === "1"));
  void Storage.getItem("harness.provider").then((provider) => {
    app.setAccounts([{ id: "jane@example.com", email: "jane@example.com", provider: provider || "gmail", label: "Jane" }]);
    app.openAccount("jane@example.com");
    app.select("m1");
    if (provider === "m365") verifyM365Account("jane@example.com").catch(() => {});
  });
  void Storage.getItem("harness.look").then((look) => {
    if (look) runner.eventLooks.set({ "jane@example.com": { m1: JSON.parse(look) } });
  });
  return (
    <Window id="main" title="Reader" defaultSize={{ width: 900, height: 760 }}>
      {() => (
        <>
          {next() ? <Button label="Open next message" onPress={nextMessage} /> : null}
          {next() === "asking" ? (
            <>
              <Button label="Follow link, switching" onPress={() => void reader.openLink("https://example.com/report", acceptAfterSwitch)} />
              <Button label="Unsubscribe, switching" onPress={() => void reader.runUnsubscribe(acceptAfterSwitch)} />
            </>
          ) : null}
          <Reader onBack={compact() ? () => app.select("") : undefined} />
          <MovePicker />
          {app.notice() ? <Text>{app.notice()}</Text> : null}
        </>
      )}
    </Window>
  );
});
