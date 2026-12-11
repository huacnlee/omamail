import { expect, test } from "nsh/test";
import * as Accounts from "../../mail/accounts";
import type { ComposeHost } from "../../mail/compose/host";
import { accountsComposeHost } from "./startup";

test("the account compose host preserves Gmail send-as aliases from the base host", () => {
  const account = Accounts.makeAccount({ email: "me@example.org", provider: "gmail", label: "Work" });
  const aliases = [
    { email: "me@example.org", displayName: "Me", isPrimary: true, isDefault: true },
    { email: "sales@example.org", displayName: "Sales", isPrimary: false, isDefault: false },
  ];
  const base: ComposeHost = {
    providerFor: () => "gmail",
    ownAddressFor: () => account.email,
    aliasesFor: () => aliases,
    signatureFor: () => ({ text: "", html: "" }),
    identities: async () => [],
    saveDraft: async () => null,
    attachment: async () => "",
  };
  const host = accountsComposeHost(base, (id) => id === account.id ? account : null);

  expect(host.aliasesFor(account.id)).toEqual(aliases);
});
