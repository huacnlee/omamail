// Settings -> Contacts (port of ContactsSettings.qml): where recipient and
// guest suggestions come from. The local book is always read; an IMAP
// mailbox's address books on its own server are found here on request, because
// looking for them signs in to the server's web address with the mailbox
// password. Read only: nothing here changes a contact.
import { View } from "nsh";
import { Button, Hint, SettingRow, SettingSection } from "../../ui";
import { contactBook, type ContactSourceRow } from "../../mail/contactsBook";
import { settings } from "./store";

function countLabel(value: number | undefined, one: string, many: string): string {
  const n = Number(value) || 0;
  return n + " " + (n === 1 ? one : many);
}

/** Known reasons only; a server's own text never reaches the page. */
export function contactsFailure(code: string | undefined): string {
  if (code === "contacts_auth_refused") return "The server refused the mailbox password";
  if (code === "contacts_not_found") return "No address books were found on this mailbox's server";
  if (code === "contacts_timeout") return "The server took too long to answer";
  if (code === "contacts_network_failed") return "The server could not be reached";
  if (code === "contacts_response_too_large") return "The address books are too large to read";
  if (code === "contacts_server_changed") return "This mailbox's server changed; find its address books again";
  if (!code) return "";
  return "The address books could not be read";
}

function booksText(source: ContactSourceRow): string {
  const books = Array.isArray(source.books) ? source.books : [];
  if (books.length === 0) return "No address books on this server";
  return books.map((b) => String(b.name || "Address book") + " (" + (Number(b.contacts) || 0) + ")").join(", ");
}

export function contactsDetail(source: ContactSourceRow): string {
  if (source.state === "loading") return "Looking for address books...";
  if (source.state !== "on") {
    const problem = contactsFailure(source.error);
    const consent = source.host
      ? "Find address books on " + source.host + " to suggest their people too. "
        + "This sends the mailbox password to that server over HTTPS, now and when "
        + "the books are read again in the background, at most every 30 minutes."
      : "Find the address books on this mailbox's server to suggest their people too";
    return problem !== "" ? problem + ". " + consent : consent;
  }
  let text = booksText(source) + " · " + countLabel(source.count, "address", "addresses");
  if (source.error) text += " · " + contactsFailure(source.error) + "; showing the last copy";
  return text;
}

export function ContactsSettings() {
  if (!settings.isPreview()) contactBook.refresh();
  const sources = () => contactBook.sources();
  const localSource = () => sources().find((s) => s.id === "local");
  const mailboxSources = () => sources().filter((s) => s.id !== "local");

  return (
    <SettingSection title="Contacts" icon="people" hue="lime"
        hint="People suggested when you address a message or invite guests. Address books are only read, never changed.">
      <SettingRow
        testID="contact-source-local"
        title="On this computer"
        description={"Thunderbird, contacts files and people in mail you have read · " + countLabel(localSource()?.count, "address", "addresses")}
      />
      <Each of={mailboxSources()} key={(s) => s.id}>
        {(source) => (
          <SettingRow
            testID={"contact-source-mailbox-" + source().id}
            title={String(source().email || source().id)}
            description={contactsDetail(source())}
          >
            <View class="flex-row items-center gap-1.5">
              <Button
                testID={"contact-source-find-" + source().id}
                size="small"
                disabled={source().state === "loading" || source().refreshing === true}
                label={
                  source().state === "loading" ? "Finding..."
                    : source().refreshing ? "Refreshing..."
                      : source().state === "on" ? "Refresh" : "Find address books"
                }
                onPress={() => contactBook.findBooks(source().id)}
              />
              <If when={source().state === "on"}>
                <Button
                  testID={"contact-source-forget-" + source().id}
                  size="small"
                  variant="ghost"
                  disabled={source().refreshing === true}
                  label="Stop using"
                  onPress={() => contactBook.forgetBooks(source().id)}
                />
              </If>
            </View>
          </SettingRow>
        )}
      </Each>
    </SettingSection>
  );
}
