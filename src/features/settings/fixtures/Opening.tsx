import { mount, View } from "nsh";
import { Application, Window } from "nsh/desktop";
import { MailClient } from "omamail-native";
import { Button, Toaster } from "../../../ui";
import { MailClientSection, OpeningBehaviorSection } from "../sections";
import { settings } from "../store";

mount(() => {
  void settings.load();
  // Function stand-ins in nsh/test are async. Keep this desktop read synchronous.
  let desktop = "default";
  MailClient.status = () => desktop;
  Application.on("reopen", () => {
    Window.get("main")?.restore();
    Window.get("main")?.focus();
  });
  return (
    <Window id="main" title="Settings" closeOnPress={false} onClosePress={() => Window.get("main")?.minimize()}>
      <View class="flex-col w-full h-full">
        <OpeningBehaviorSection />
        <MailClientSection />
        <Button label="Change default externally" onPress={() => { desktop = "not-default"; }} />
        <Toaster />
      </View>
    </Window>
  );
});
