import { cleanup, signal, View } from "nsh";
import { readProxy, saveProxy } from "../../backend/client";
import { Button, Hint, Input, SettingRow, toast } from "../../ui";

export function ProxySetting(props: { onSaved?: (address: string) => void }) {
  const draft = signal("");
  const saved = signal<string | null>(null);
  const busy = signal(true);
  const error = signal("");
  let live = true;
  cleanup(() => { live = false; });

  async function load() {
    try {
      const { proxy: value } = await readProxy();
      if (live) {
        draft.set(value);
        saved.set(value);
      }
    } catch {
      if (live) error.set("Could not read the proxy setting. Try saving the address again.");
    } finally {
      if (live) busy.set(false);
    }
  }
  void load();

  async function save() {
    if (busy() || draft() === saved()) return;
    busy.set(true);
    try {
      const value = await saveProxy(draft());
      if (live) {
        draft.set(value);
        saved.set(value);
        error.set("");
        props.onSaved?.(value);
        toast({ title: value ? "Proxy saved" : "Proxy address cleared" });
      }
    } catch (problem) {
      if (live) error.set(String(problem).includes("proxy_invalid")
        ? "Enter a local HTTP proxy with a loopback IP address and port, such as http://127.0.0.1:7890."
        : "Could not save the proxy setting. Check access to the configuration folder and try again.");
    } finally {
      if (live) busy.set(false);
    }
  }

  return (
    <SettingRow title="Proxy" description="Local HTTP address for mailboxes set to use a proxy." stacked>
      <View class="flex-row items-center gap-2">
        <Input testID="settings-proxy" class="flex-1 min-w-0" accessibilityLabel="Proxy" placeholder="http://127.0.0.1:7890"
          disabled={busy()} invalid={!!error()} value={draft()} onChange={(e) => { draft.set(e.value); error.set(""); }}
          onSubmit={() => void save()} />
        <Button testID="settings-save-proxy" size="small" label="Save" disabled={busy() || draft() === saved()} onPress={() => void save()} />
      </View>
      <If when={!!error()}><Hint tone="danger" text={error()} /></If>
    </SettingRow>
  );
}
