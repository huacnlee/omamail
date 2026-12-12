import { expect, test } from "nsh/test";
import * as Accounts from "../../mail/accounts";
import type { ComposeHost } from "../../mail/compose/host";
import { accountsComposeHost } from "./startup";

test("the account compose host preserves Gmail send-as aliases from the base host", () => {
  const account = Accounts.makeAccount({ email: "me@example.org", provider: "gmail", label: "Work", senderName: "Jane Doe" });
  const aliases = [
    { email: "ME@example.org", displayName: "", isPrimary: true, isDefault: true },
    { email: "sales@example.org", displayName: "Sales", isPrimary: false, isDefault: false },
    { email: "SALES@example.org", displayName: "Duplicate" },
  ];
  const base: ComposeHost = {
    providerFor: () => "gmail",
    ownAddressFor: () => account.email,
    aliasesFor: () => aliases,
    gmailAliasesFor: () => aliases,
    signatureFor: () => ({ text: "", html: "" }),
    identities: async () => [],
    saveDraft: async () => null,
    attachment: async () => "",
  };
  const host = accountsComposeHost(base, (id) => id === account.id ? account : null);

  expect(host.aliasesFor(account.id)).toEqual([
    { email: "me@example.org", displayName: "Jane Doe", isPrimary: true, isDefault: true },
    aliases[1],
  ]);
});

test("clearing a Gmail sender name does not fall back to an old local setting", () => {
  const account = Accounts.makeAccount({ email: "me@example.org", provider: "gmail", senderName: "" });
  const stalePrimary = { email: account.email, displayName: "Previous local name", isPrimary: true };
  const base: ComposeHost = {
    providerFor: () => "gmail",
    ownAddressFor: () => account.email,
    aliasesFor: () => [stalePrimary],
    gmailAliasesFor: () => [],
    signatureFor: () => ({ text: "", html: "" }),
    identities: async () => [],
    saveDraft: async () => null,
    attachment: async () => "",
  };
  const host = accountsComposeHost(base, () => account);
  expect(host.aliasesFor(account.id)).toEqual([{ email: account.email, displayName: "", isPrimary: true }]);
});
