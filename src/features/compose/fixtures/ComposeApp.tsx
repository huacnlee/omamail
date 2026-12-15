// A test entry: compose alone in a window over the accounts the backend
// stand-in reports, with the keys the shell routes and a "New message"
// button standing in for the shell's compose command.
import "./memoryPrefs";
import { mount, View } from "nsh";
import { Window } from "nsh/desktop";
import { app } from "../../../app/store";
import { loadAccounts } from "../../../app/bootstrap";
import { startAccounts } from "../../accounts/startup";
import { useKeyRouter } from "../../../keys/router";
import { Button, Omarchy, Toaster } from "../../../ui";
import { ComposeSurface, openCompose } from "..";

function answer(mode: "reply" | "replyAll" | "forward") {
  const accountId = "m365:work@example.org";
  openCompose({
    accountId,
    replyTo: {
      accountId, mode, messageId: mode === "replyAll" ? accountId + "\u001foriginal" : "original",
      summary: { from: { email: "ann@example.net" }, to: [{ email: "work@example.org" }], subject: "Plans", messageId: "<plans@example.net>", threadId: "thread" },
      body: "Lunch?",
    },
  });
}

function Harness() {
  useKeyRouter();
  startAccounts();
  void loadAccounts();
  return (
    <View class="flex-1 bg-background">
      <Button testID="new-message" label="New message" onPress={() => openCompose()} />
      <Button testID="reply" label="Reply" onPress={() => answer("reply")} />
      <Button testID="replyAll" label="Reply all" onPress={() => answer("replyAll")} />
      <Button testID="forward" label="Forward" onPress={() => answer("forward")} />
      <If when={app.composing()}>
        <ComposeSurface />
      </If>
      <Toaster />
    </View>
  );
}

mount(() => {
  Omarchy.followSystem();
  return <Window id="main" title="Omamail">{() => <Harness />}</Window>;
});
