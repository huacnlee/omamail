// A test entry: compose alone in a window over the accounts the backend
// stand-in reports, with the keys the shell routes and a "New message"
// button standing in for the shell's compose command.
import "./memoryPrefs";
import { mount, signal, View } from "nsh";
import { Window } from "nsh/desktop";
import { app } from "../../../app/store";
import { loadAccounts } from "../../../app/bootstrap";
import { composeHost, composeRpc, setComposeHost, setComposeRpc } from "../../../mail/compose/host";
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

const saving = signal(false);
let failSave = () => {};

function holdSave() {
  const host = composeHost();
  setComposeHost({
    ...host,
    saveDraft: () => new Promise((_, reject) => {
      setComposeHost(host);
      failSave = () => reject(new Error("offline"));
      saving.set(true);
    }),
  });
}

const reading = signal(false);
let releaseFile = () => {};

function holdFile() {
  const rpc = composeRpc();
  setComposeRpc({
    ...rpc,
    async call<T>(method: string, params?: object) {
      if (method === "attachment.read") {
        await new Promise<void>((resolve) => {
          releaseFile = resolve;
          reading.set(true);
        });
        setComposeRpc(rpc);
      }
      return rpc.call<T>(method, params);
    },
  });
}

function Harness() {
  useKeyRouter();
  startAccounts();
  void loadAccounts();
  return (
    <View class="flex-1 bg-background">
      <View class="flex-row">
        <Button testID="new-message" label="New message" onPress={() => openCompose()} />
        <Button testID="reply" label="Reply" onPress={() => answer("reply")} />
        <Button testID="replyAll" label="Reply all" onPress={() => answer("replyAll")} />
        <Button testID="forward" label="Forward" onPress={() => answer("forward")} />
        <If when={reading()} else={() => <Button testID="hold-file" label="Hold file" onPress={holdFile} />}>
          <Button testID="release-file" label="Release file" onPress={() => releaseFile()} />
        </If>
      </View>
      <If when={saving()} else={() => <Button testID="hold-save" label="Hold save" onPress={holdSave} />}>
        <Button testID="fail-save" label="Fail save" onPress={() => failSave()} />
      </If>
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
