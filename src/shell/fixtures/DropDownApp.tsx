import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { settings } from "../../features/settings";
import { Button } from "../../ui";
import { dismissInbox, openInboxLink, presentInbox, releaseCompanion } from "../dropDown";
import { Shell } from "../Shell";

mount(() => {
  const fallbackResult = signal("");
  async function openFallback(dismiss: boolean) {
    const pending = openInboxLink("https://example.org/");
    if (dismiss) await dismissInbox();
    fallbackResult.set((await pending)?.opened ? "Link opened" : "Link skipped");
  }
  settings.preview({ openOnClick: "Drop-down" });
  void presentInbox("Drop-down");
  return (
    <Window id="main" title="Omamail" closeOnPress={false} onClosePress={async () => {
      await releaseCompanion();
      fallbackResult.set("Release finished");
    }}>
      <View class="flex-col w-full h-full">
        <Button testID="drop-down-reopen" label="Hide and reopen" onPress={() => {
          void dismissInbox();
          void presentInbox("Drop-down");
        }} />
        <Button testID="drop-down-window-retry" label="Switch, minimize and retry" onPress={async () => {
          await presentInbox("Window");
          await dismissInbox();
          await presentInbox("Window");
        }} />
        <Button testID="drop-down-link-during-show" label="Confirm a link during show" onPress={async () => {
          await presentInbox("Window");
          void presentInbox("Drop-down");
          const result = await openInboxLink("https://example.org/");
          fallbackResult.set(result?.opened ? "Link opened" : "Link skipped");
        }} />
        <Button testID="drop-down-cancel-fallback" label="Open link and hide" onPress={() => void openFallback(true)} />
        <Button testID="drop-down-system-browser" label="Open link" onPress={() => void openFallback(false)} />
        <Text>{fallbackResult()}</Text>
        <Shell launchLinks={false} />
      </View>
    </Window>
  );
});
