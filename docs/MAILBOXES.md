# Mailbox setup

Open Settings and choose Add mailbox, then select your provider.

**Gmail** signs in with Google directly. Released builds include an OAuth
client, so signing in needs no setup. A development build ships none: create
your own client once and the setup page walks through it. Your own client
always takes precedence over the included one, for your own quota and consent
screen. In exchange Gmail gets labels, conversations, Gmail's own search
syntax, and a "report spam" that Google actually learns from.
Verified Gmail **Send mail as** addresses are loaded into the composer's
**From** selector; add or verify them in Gmail's own settings first.

Calendar rides the same sign-in but is a separate API. With your own client,
enable **Google Calendar API** in the Cloud project too, alongside Gmail API, from
[the API library](https://console.cloud.google.com/apis/library/calendar-json.googleapis.com)
or `gcloud services enable calendar-json.googleapis.com`. Skipping this step
does not surface as a missing-permission message — the calendar panel just
answers every request with a generic "Google calendar request failed. Sign in
again and check Calendar access," because the native backend deliberately
withholds the server's own error text. If calendar requests fail right after
a fresh sign-in, check the Cloud project's enabled APIs before anything else.

Calendar sync reads the account's **primary** calendar only. A secondary,
shared, or delegated calendar — including the separate "Birthdays" calendar
Google generates from Contacts — is never fetched, and editing one has no
effect on what Omamail shows. Older Google accounts can also carry birthday
events written directly into the primary calendar from before Google split
Birthdays out on its own; those show up here and have to be removed from the
primary calendar itself, not from the Birthdays calendar.

Add a Gmail mailbox through **Add mailbox → Gmail**, not by changing an
existing entry's provider: a mailbox already saved as IMAP for the same
address stays a separate row until the OAuth one is signed in and working,
and only then is the IMAP row worth removing.

**Outlook** signs in on Microsoft's own page and uses [Microsoft's supported OAuth route for IMAP and SMTP][microsoft-mail-oauth]. It works with Outlook.com, Hotmail, Live and MSN accounts; Omamail never asks for the Microsoft account password. Until Omamail ships a maintainer-owned public client, the setup page asks for an Application (client) ID from a one-time Microsoft Entra app registration. Make it a public client for personal Microsoft accounts; the sign-in asks for `IMAP.AccessAsUser.All`, `SMTP.Send`, `offline_access` and `openid` and shows the device code to enter in the Microsoft page it opens. Microsoft Graph — sending where the tenant has SMTP off, the calendar — is a second code for `Mail.Send` and `Calendars.ReadWrite`, asked for once, when Microsoft refuses the Graph exchange for want of consent: straight after the sign-in where the mailbox sends through Graph, else from the mailbox's settings (*Allow Microsoft Graph...*).

A **work or school** mailbox (Microsoft 365) is the same sign-in addressed to its own tenant: turn on *Work or school account* on the setup page, and register the client in that tenant, or as multi-tenant. For a client registered in one tenant, copy its Directory (tenant) ID or a verified tenant domain into the field below the account-type switch; leave that field blank for a multi-tenant registration. Where the tenant has switched authenticated SMTP off — the common Microsoft 365 default, which fails a send with "SmtpClientAuthentication is disabled" — turn on *Send through Microsoft Graph*: the same message goes to Graph's `sendMail` with a token of Graph's own audience, obtained with the same refresh token, and Graph files the sent copy itself. That needs the `Mail.Send` permission on the registration. Where the organization has turned IMAP off, or for one sign-in for mail and calendar instead of an IMAP one and a second code for Graph, choose **Microsoft 365** below instead.

Before signing in, enable IMAP in Outlook.com: **Settings > Mail > Forwarding and IMAP > Let devices and apps use IMAP**, then save. Microsoft disables IMAP by default; OAuth consent alone does not enable mailbox access. See [Microsoft's IMAP setup instructions](https://support.microsoft.com/en-us/outlook/pop-imap-and-smtp-settings-for-outlook-com).

**Microsoft 365** is a work or school mailbox on Exchange Online, read and written through Microsoft Graph with one sign-in for mail and calendar: no IMAP, no SMTP and no second code. Choose it over Outlook for a work or school mailbox whose organization has turned IMAP off, or to have one sign-in rather than two. Microsoft issues tokens only to registered applications and Omamail has none of its own, so you register one once in [Microsoft Entra][entra-apps]:

1. Choose *New registration*. Keep *Accounts in this organizational directory only (Single tenant)* or choose *Accounts in any organizational directory (Multitenant)*.
2. Under *Authentication*, add *Mobile and desktop applications* with the redirect URI `http://127.0.0.1/oauth2callback`. Enable *Allow public client flows* if you also use device codes.
3. Under *API permissions*, add the delegated Microsoft Graph permissions `Mail.ReadWrite`, `Mail.Send`, `Calendars.ReadWrite`, `openid`, `profile`, `email` and `offline_access`. If your organization requires administrator approval, ask an administrator to grant consent.
4. Copy the *Application (client) ID* from the app's *Overview* page.

Choose **Add mailbox**, **Microsoft 365**, enter your work address and the Application (client) ID and press **Sign in with Microsoft...**. Choose your work account in the browser on this computer and return to Omamail. This option works with organizations that block device codes. The browser returns to a local listener that waits up to five minutes.

If your registration has no redirect URI, choose **Use a device code...** instead. Enter the code on Microsoft's page and sign in with your work account. If the browser offers the wrong account, open the page address beside the code in a private window.

Both options use the domain after the `@` in your address to choose the organization. If Microsoft does not recognize that domain, the device-code option can also try a multitenant registration. The account's email, preferred user name or UPN must match the address you entered.

The rail is Outlook's: Inbox, Unread, Flagged, Drafts, Sent and, where the mailbox has the folders, Archive, Junk and Trash; Unread and Flagged list the Inbox only. Archive moves a message out of the Inbox into the Archive folder. What Microsoft 365 does not have here, Omamail does not offer: no labels or folders of your own, no conversations and no "report spam". A saved draft goes to the mailbox's Drafts folder; one opened from there replaces its old copy when it is saved again, and is deleted once it is sent. Microsoft files the sent copy itself, and the calendar is the Microsoft one. Signing out, or removing the mailbox once you have confirmed it, deletes the saved sign-in from the keyring.

**HEY** needs no address and no password. HEY publishes no IMAP, no POP and no
public API, so Omamail reads it through the [HEY CLI][hey-cli] client 37signals
ship for exactly this — which means the sign-in, the token and the keyring entry
it lives in are all `hey`'s, and Omamail never asks for your HEY password.

Install it once:

```bash
omarchy-mise-install github:basecamp/hey-cli hey
```

Recent versions of Omarchy install it for you as a lazy mise tool, so that line
is only for doing it by hand; [37signals' own installer][hey-cli] is the other
route. Either way it lands in `~/.local/bin`, which is where Omamail looks when
it is not already on `PATH`. Then choose **HEY** on the setup page and press
**Sign in to HEY** — that opens HEY in your browser, and nothing else is asked
of you.

The rail is HEY's own: Imbox, New for you, Reply Later, Set Aside, The Feed and
Paper Trail. **No Sent** — HEY's API has one, but `hey` does not serve it yet:
there is no `hey box sent`, and search only scopes to the Imbox, the Feed, Paper
Trail and Trash. When the client gains it, it is one more line in the rail.

What HEY does not have, Omamail does not offer: **no star** and **no
archive**, because HEY moves a thread to one of those boxes instead, and a key
that quietly meant "file this in Paper Trail" would be a promise this could not
keep — `e` and `s` say so rather than pretending. Reading, marking read,
replying, searching, labels, trashing and a "report spam" HEY trains its filter
on all work.

Three more differences worth knowing. A HEY row is a *conversation*, not a
single message. Message bodies read as `hey` serves them — as the sender's own
HTML where your `hey` is new enough to hand it over, and as text elsewhere;
Omamail asks for the richer one every time and takes whichever comes back, so
upgrading `hey` improves it with nothing to change here. And the meeting card,
the one-click unsubscribe, attachments and the Screener are all read out of
parts of a message that `hey` does not serve, or out of an endpoint it does not
expose — so they stay in HEY's own app, which the setup page links to.

**JMAP** is an address and an app password or an API token — Fastmail, a Stalwart server of your own, or anything else that speaks the protocol. Discovery starts at `https://<your-address-domain>/.well-known/jmap`. If your domain does not serve that endpoint, enter the server URL under **Server settings**. Discovery uses HTTPS and may follow its authenticated redirect; an unsigned DNS SRV record cannot choose where your credential goes. The credential goes to that server and to the addresses inside its session object.

Where a server offers JMAP and IMAP alike, this is the better of the two. A JMAP row is a *conversation* rather than a single message, and the reader draws a rail of that conversation's other messages down its side — `n` and `p` walk it. Mail also arrives when the server sends it rather than when the next check comes round: every signed-in JMAP mailbox holds one event stream open whether or not the window is, so a message that lands on the server is in the list about a second later.

The composer's **From** selector offers the sending identities the server lists for the account; on Fastmail those are the addresses under **Settings > My email addresses**. Add or change them on the server, not in Omamail.

What your particular server does not have, Omamail does not offer — and here that is a fact about your account rather than about the protocol. A server with no Archive mailbox has no Archive row and no `e`; one whose Junk folder trains nothing has no "report spam"; a credential that cannot submit mail makes the mailbox read-only. Each of them says which it is instead of failing after you have pressed it.


**IMAP** is an address and a password. Fastmail, iCloud, Zoho, GMX, Proton via its Bridge, or a server of your own: the servers are filled in from the address for the ones this knows, and shown behind a disclosure so they can be corrected for the ones it does not. Most providers want an *app password* rather than the one you sign in to their website with, and the form says so before you find out the hard way.

What IMAP does not have, Omamail does not offer: no labels, no server-side
conversations, no "report spam" — moving a message to a Junk folder teaches a
server nothing, and a button that quietly meant that would be a promise this
could not keep. Archive appears only when the server has an archive folder to
move to. Sending goes out over SMTP, or the mailbox is read-only if no SMTP
server is set.

The sent copy is filed by Omamail rather than left to the server: a message handed to SMTP submission lands nowhere on its own. It goes to the server's own Sent folder, named by the server rather than guessed, and arrives already marked read; a server that reports no Sent folder holds no copy, and the status row says so. One thing worth knowing: a Gmail account read over IMAP has Google file its own copy of anything sent through Gmail's SMTP, so those accounts hold two.

## Removing Omamail

Turn off Settings > Default mail client first if you turned it on: that removes the managed block from `~/.config/hypr/bindings.lua`. The mailto default stays with Omamail's own entry, because Omarchy ships no handler to give it back to. Then remove the app the way you installed it. If the Omarchy bar widget from the old plugin is still installed, remove it too:

```bash
omarchy plugin remove omamail
```

Account data, caches, drafts and keyring entries stay in place. Removing those is separate and up to you:

```bash
secret-tool clear service omamail    # refresh tokens and JMAP and IMAP passwords
hey auth logout                      # the HEY session, if you added one
rm -rf ~/.config/omamail             # the OAuth client and account list
rm -rf ~/.cache/omamail              # cached mail
rm -rf ~/.local/state/omamail        # the outbox and other app state
rm ~/.local/share/applications/dev.huacnlee.omamail.mailto.desktop
```

Signing out from inside the app clears the keyring entry on its own. Omamail never edits your shell or theme configuration, and edits your Hyprland bindings only through the Default mail client setting.


[Back to installation](../README.md#install)

[hey-cli]: https://github.com/basecamp/hey-cli
[entra-apps]: https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade
[microsoft-mail-oauth]: https://learn.microsoft.com/en-us/exchange/client-developer/legacy-protocols/how-to-authenticate-an-imap-pop-smtp-application-by-using-oauth
