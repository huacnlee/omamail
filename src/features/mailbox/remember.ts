// The mailbox the user picks, kept for the next launch where the Qt client
// (0.12) kept it (#534): the combined view as the `unifiedMailboxes` setting,
// an account as the registry's active one. An upgraded install's setting
// therefore decides its first launch as it did in 0.12.
import { setMailboxMemory } from "../../app/bootstrap";
import { accountsStore } from "../../mail/accounts-store";
import { settings } from "../settings/store";

export function rememberMailboxChoice(): void {
  setMailboxMemory({
    async unified() {
      await settings.load();
      return settings.unifiedMailboxes();
    },
    remember(id) {
      // Written once the stored settings are read, so it cannot replace them.
      void settings.load().then(() => settings.set("unifiedMailboxes", id === ""));
      if (id !== "") accountsStore.setActive(id);
    },
  });
}
