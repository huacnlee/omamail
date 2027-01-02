// The reader on a stand-in backend: what opens, the three bodies, the images
// it will not fetch until asked, links that ask first, and the one-click
// unsubscribe. The harness opens message `m1` of one Gmail account.
import { expect, open, test } from "nsh/test";
import * as Calendar from "../../mail/message/calendar";
import { ICS, RESOURCE, TINY_PNG, render } from "./fixtures/sample";

/** window.json as the stand-in backend holds it, by file name. */
const files: Record<string, string> = {};
const windowFile = () => files["window.json"] ?? "";

type Answers = Record<string, (params: any) => unknown>;

/** What the save dialog answers: a path, or null for Cancel. */
let chosenPath: string | null | (() => Promise<string | null>) = null;

function backend(log: { method: string; params: any }[], resource: Record<string, unknown> = RESOURCE, answers: Answers = {}, windowJson?: string) {
  for (const name of Object.keys(files)) delete files[name];
  if (windowJson !== undefined) files["window.json"] = windowJson;
  return {
    "nsh/desktop": {
      "FileDialog.saveFile": (options: any) => {
        log.push({ method: "FileDialog.saveFile", params: options });
        return typeof chosenPath === "function" ? chosenPath() : chosenPath;
      },
    },
    "omamail-native": {
      "Backend.saveAttachmentAs": (path: string, data: string) => {
        log.push({ method: "Backend.saveAttachmentAs", params: { path, data } });
        if (path.startsWith("/read-only/")) throw new Error("attachment_write_failed");
      },
      "Backend.request": (method: string, params: any): any => {
        log.push({ method, params });
        if (answers[method]) {
          try {
            return { result: answers[method](params) };
          } catch (problem) {
            // An RPC error object thrown by an answer is the backend's own refusal.
            if (problem && typeof problem === "object" && "code" in problem) return { error: problem };
            throw problem;
          }
        }
        if (method === "reader.open") return { result: resource };
        if (method === "message.compose") return { result: { raw: "UkFX", threadId: params?.fields?.threadId ?? "", draftId: "" } };
        // The backend's real shape: opening stores in a fresh private directory
        // under the runtime dir (`<runtime>/omamail-attachment-<pid>-<n>/`);
        // only a plain save goes to Downloads.
        if (method === "attachment.store") {
          const dir = params.open === true ? "/run/user/1000/omamail-attachment-4242-0/" : "/home/jane/Downloads/";
          return { result: { path: dir + params.filename } };
        }
        if (method === "gmail.attachment" || method === "imap.attachment") return { result: { data: "UERG" } };
        if (method === "reader.render") return { result: { nativeRender: render(params?.options?.allowRemoteImages === true) } };
        if (method === "public.image") return { result: { data: TINY_PNG } };
        if (method === "public.unsubscribe") return { result: { status: 200 } };
        return { result: null };
      },
      "Backend.nextEvent": () => null,
      "Backend.shutdown": () => undefined,
      "Backend.openDownload": (path: string) => {
        log.push({ method: "Backend.openDownload", params: path });
      },
      "Backend.os": () => "linux",
      // Read at once, so a value: every file reads as this text.
      "Backend.readConfig": windowJson ?? null,
      "Backend.writeConfig": (name: string, text: string) => {
        files[name] = text;
      },
    },
  };
}

async function openReader(storage: Record<string, string> = {}, resource: Record<string, unknown> = RESOURCE, answers: Answers = {}, windowJson?: string, hourCycle: "h12" | "h23" = "h23") {
  const log: { method: string; params: any }[] = [];
  const app = await open("./testing/ReaderHarness.tsx", {
    modules: backend(log, resource, answers, windowJson), width: 900, height: 760, platform: "linux", storage,
    localeSettings: { hourCycle },
  });
  await app.waitFor("text:Quarterly report");
  return { app, log };
}

test("a message opens on its reading, header first, with remote pictures blocked", async () => {
  const { app, log } = await openReader();
  await app.waitFor("text:Reading body");
  expect(app.shows("text:Ann Lee <ann@example.com>")).toBe(true);
  expect(app.shows("text:To: jane@example.com")).toBe(true);
  expect(app.shows("text:Nov 27, 2026 09:30")).toBe(true);
  await app.waitUntil(() => log.filter((r) => r.method === "reader.open").length === 2);
  const opened = log.filter((r) => r.method === "reader.open");
  expect(opened[0].params).toMatchObject({ accountId: "jane@example.com", id: "m1", cacheOnly: true, options: { allowRemoteImages: false, withReader: true, maxImages: 256 } });
  expect(opened[1].params.cacheOnly).toBe(false);
  expect(opened[1].params.options.allowRemoteImages).toBe(false);
  expect(log.some((r) => r.method === "public.image")).toBe(false);
  await app.waitFor("id:notice-blocked-images");
});

test("the header, an invitation and a found event read on the system's clock, and follow a change", async () => {
  const at = (hour: number, minute: number) => new Date(2026, 10, 27, hour, minute);
  const invite = Calendar.invitationFrom(ICS.replace("20261201T100000Z", "20261127T233000").replace("20261201T110000Z", "20261128T001500"), "REQUEST");
  const look = {
    id: "job1", kind: "events", state: "done", accountId: "jane@example.com", messageId: "m1",
    events: [{ title: "Design review", startMs: at(12, 0).getTime(), endMs: at(15, 5).getTime(), notes: "Starts 12:00" }],
  };
  // The backend's shape: the date as text beside its own 24-hour label.
  const summary = { ...RESOURCE.nativeSummary, date: at(16, 2).toISOString(), fullTime: "Nov 27, 2026 16:02" };
  const { app } = await openReader({ "harness.look": JSON.stringify(look) }, { ...RESOURCE, nativeSummary: summary, cachedInvite: invite }, {}, undefined, "h12");
  await app.press("text:The agent found an event in this message");
  await app.waitFor("text:Design review");
  const shown = (text: string) => app.texts().some((line) => line.includes(text));
  expect(shown("Nov 27, 2026 4:02 PM")).toBe(true);
  expect(shown("Fri, Nov 27, 2026 · 11:30 PM – Sat, Nov 28, 2026 12:15 AM")).toBe(true);
  expect(shown("12:00 PM–3:05 PM")).toBe(true);
  expect(shown("Starts 12:00")).toBe(true);
  await app.setLocaleSettings({ hourCycle: "h23" });
  expect(shown("Nov 27, 2026 16:02")).toBe(true);
  expect(shown("Fri, Nov 27, 2026 · 23:30 – Sat, Nov 28, 2026 00:15")).toBe(true);
  expect(shown("12:00–15:05")).toBe(true);
});

test("the recipients fold into one line until asked, and the choice is remembered", async () => {
  const { app } = await openReader();
  await app.waitFor("id:reader-recipients-summary");
  expect(app.shows("id:reader-to")).toBe(false);
  expect(app.shows("label:Show details")).toBe(true);
  await app.press("id:reader-details");
  await app.waitFor("id:reader-to");
  expect(app.shows("id:reader-recipients-summary")).toBe(false);
  expect(app.shows("text:Nov 27, 2026 09:30")).toBe(true);
  await app.waitUntil(() => windowFile().includes('"headerDetails":true'));
  await app.press("id:reader-details");
  await app.waitFor("id:reader-to", { state: "gone" });
  await app.waitUntil(() => windowFile().includes('"headerDetails":false'));
});

test("a remembered open header opens with every recipient line", async () => {
  const { app } = await openReader({}, RESOURCE, {}, JSON.stringify({ headerDetails: true }));
  await app.waitFor("id:reader-to");
  expect(app.shows("id:reader-recipients-summary")).toBe(false);
  expect(app.shows("label:Hide details")).toBe(true);
});

test("the mode picker switches the body and remembers the choice", async () => {
  const { app } = await openReader();
  await app.press("text:Original");
  await app.waitFor("text:Original body");
  await app.press("text:Plain");
  await app.waitFor("text:Plain body");
  await app.waitUntil(() => windowFile().includes('"bodyMode":"plain"'));
});

/** Drags back over the message's first line, as a mouse does: "Reading body",
 * where the whole message's text is "Plain body". */
async function selectPassage(app: Awaited<ReturnType<typeof openReader>>["app"]) {
  await app.waitFor("text:Reading body");
  const width = (await app.layout("text:Reading body"))?.width ?? 0;
  await app.drag("text:Reading body", { x: -width, y: 0 });
}

for (const [key, name] of [["r", "Reply"], ["a", "Reply all"]]) {
  test(name + " quotes only the selected passage", async () => {
    const { app, log } = await openReader();
    await selectPassage(app);
    await app.keyboard.press(key);
    const request = () => log.find((entry) => entry.method === "message.composeText");
    await app.waitUntil(() => request() !== undefined);
    expect(request()?.params.body).toBe("Reading body");
    expect(request()?.params.summary.subject).toBe("Quarterly report");
  });
}

test("a reply without a selection, and a forward with one, quote the whole message", async () => {
  const plain = await openReader();
  await plain.app.waitFor("text:Reading body");
  await plain.app.keyboard.press("r");
  const replied = () => plain.log.find((entry) => entry.method === "message.composeText");
  await plain.app.waitUntil(() => replied() !== undefined);
  expect(replied()?.params.body).toBe("Plain body");

  const { app, log } = await openReader();
  await selectPassage(app);
  await app.keyboard.press("f");
  const forwarded = () => log.find((entry) => entry.method === "message.composeText");
  await app.waitUntil(() => forwarded() !== undefined);
  expect(forwarded()?.params.body).toBe("Plain body");
});

test("a passage selected in one message is not quoted in the next", async () => {
  const { app, log } = await openReader({ "harness.next": "message" });
  await selectPassage(app);
  await app.press("label:Open next message");
  await app.waitUntil(() => log.some((entry) => entry.method === "reader.open" && entry.params.id === "m2"));
  await app.waitFor("text:Reading body");
  await app.keyboard.press("r");
  const request = () => log.find((entry) => entry.method === "message.composeText");
  await app.waitUntil(() => request() !== undefined);
  expect(request()?.params.body).toBe("Plain body");
});

test("embedded pictures over the size limit do not offer remote-image approval", async () => {
  const nativeRender = { ...render(false), remoteImages: 0, remoteImageSources: [] };
  const { app, log } = await openReader({}, { ...RESOURCE, nativeRender });
  await app.waitFor("text:Reading body");
  expect(app.shows("id:notice-blocked-images")).toBe(false);
  expect(log.some((r) => r.method === "public.image")).toBe(false);
});

test("remote images load only after approval for the open message", async () => {
  const { app, log } = await openReader({ "harness.next": "1" }, RESOURCE, {
    "reader.open": (params) => ({
      ...RESOURCE,
      nativeSummary: { ...RESOURCE.nativeSummary, id: params.id, subject: params.id === "m1" ? "Quarterly report" : "Another report" },
    }),
  }, JSON.stringify({ alwaysShowImages: true }));
  await app.waitFor("id:notice-blocked-images");
  expect(log.some((r) => r.method === "public.image")).toBe(false);
  await app.press("label:Show images");
  await app.waitUntil(() => log.some((r) => r.method === "public.image"));
  await app.waitFor("id:notice-blocked-images", { state: "gone" });
  const fetched = log.find((r) => r.method === "public.image")!;
  expect(fetched.params).toEqual({ url: "https://cdn.example.com/a.png" });

  await app.press("label:Open next message");
  await app.waitFor("text:Another report");
  await app.waitFor("id:notice-blocked-images");
  await app.waitUntil(() => log.some((r) => r.method === "reader.open" && r.params.id === "m2" && !r.params.cacheOnly));
  expect(log.filter((r) => r.method === "reader.open" && r.params.id === "m2").map((r) => r.params.options.allowRemoteImages)).toEqual([false, false]);
  expect(log.filter((r) => r.method === "public.image").length).toBe(1);
});

test("switching accounts resets image approval even when the provider ID matches", async () => {
  const subject = "Report in the second account";
  const firstUrl = "https://cdn.example.com/a.png";
  const secondUrl = "https://cdn.example.com/b.png";
  const { app, log } = await openReader({ "harness.next": "account" }, RESOURCE, {
    "reader.open": (params) => ({
      ...RESOURCE,
      nativeSummary: { ...RESOURCE.nativeSummary, subject: params.accountId === "other@example.com" ? subject : "Quarterly report" },
    }),
    "reader.render": (params) => ({
      nativeRender: {
        ...render(params.options.allowRemoteImages === true),
        remoteImageSources: [params.accountId === "other@example.com" ? secondUrl : firstUrl],
      },
    }),
  });
  await app.press("label:Show images");
  await app.waitUntil(() => log.some((r) => r.method === "public.image"));
  await app.press("label:Open next message");
  await app.waitFor("text:" + subject);
  await app.waitFor("label:Show images");
  await app.waitUntil(() => log.some((r) => r.method === "reader.open" && r.params.accountId === "other@example.com" && !r.params.cacheOnly));
  const otherReads = log.filter((r) => r.method === "reader.open" && r.params.accountId === "other@example.com");
  expect(otherReads.map((r) => [r.params.id, r.params.options.allowRemoteImages])).toEqual([["m1", false], ["m1", false]]);
  expect(log.filter((r) => r.method === "public.image").map((r) => r.params.url)).toEqual([firstUrl]);
  await app.press("label:Show images");
  await app.waitUntil(() => log.some((r) => r.method === "public.image" && r.params.url === secondUrl));
});

test("Show images stays available if preparing the approved document fails", async () => {
  let renderCount = 0;
  const { app, log } = await openReader({}, RESOURCE, {
    "reader.render": () => ++renderCount === 1 ? null : { nativeRender: render(true) },
  });
  await app.press("label:Show images");
  await app.waitUntil(() => renderCount === 1);
  await app.waitFor("label:Show images");
  expect(log.some((r) => r.method === "public.image")).toBe(false);
  await app.press("label:Show images");
  await app.waitUntil(() => log.some((r) => r.method === "public.image"));
});

test("images the worker could not fetch are reported, not dropped silently", async () => {
  const { app, log } = await openReader({}, RESOURCE, {
    "public.image": () => {
      throw new Error("public_destination_refused");
    },
  });
  await app.press("label:Show images");
  await app.waitUntil(() => log.some((r) => r.method === "public.image"));
  await app.waitFor("text:1 image could not be loaded");
});

test("a link opens only after the real address was shown and accepted", async () => {
  const { app } = await openReader();
  await app.waitFor("text:Read the report");
  app.onDialog((dialog) => dialog.buttons.find((b) => b !== "Open link") ?? null);
  await app.press("text:Read the report");
  await app.waitUntil(() => app.dialogs().length > 0);
  expect(app.dialogs()[0].message).toBe("https://example.com/report");
  expect(app.openedUrls()).toEqual([]);
  app.onDialog((dialog) => (dialog.buttons.includes("Open link") ? "Open link" : null));
  await app.press("text:Read the report");
  await app.waitUntil(() => app.openedUrls().length > 0);
  expect(app.openedUrls()).toEqual(["https://example.com/report"]);
});

test("a one-click list is left with one POST, and says so", async () => {
  const { app, log } = await openReader();
  expect(app.shows("text:This sender accepts a one-click unsubscribe")).toBe(true);
  await app.press("text:Unsubscribe");
  await app.waitFor("text:Unsubscribed from this list");
  expect(log.find((r) => r.method === "public.unsubscribe")!.params).toEqual({ url: "https://lists.example.com/u?x=1" });
});

test("a one-click POST that fails says why and offers the list's page next", async () => {
  const { app, log } = await openReader({}, RESOURCE, {
    "public.unsubscribe": () => {
      throw { code: -32000, message: "public_destination_refused" };
    },
  });
  await app.press("text:Unsubscribe");
  await app.waitUntil(() => log.some((r) => r.method === "public.unsubscribe"));
  // The reason goes to the window's status line (its sentence is covered in
  // unsubscribe.test.ts). The same header's URL is now a page to open, and the
  // notice says so.
  await app.waitFor("text:Unsubscribing opens this sender's page in a browser");
  app.onDialog((dialog) => (dialog.buttons.includes("Open link") ? "Open link" : null));
  await app.press("text:Unsubscribe...");
  await app.waitUntil(() => app.openedUrls().length > 0);
  expect(app.openedUrls()).toEqual(["https://lists.example.com/u?x=1"]);
  await app.waitFor("text:The unsubscribe page is open in your browser");
});

test("attachments fold under their count", async () => {
  const { app } = await openReader();
  await app.press("text:1 attachment · Show");
  await app.waitFor("text:report.pdf");
  expect(app.shows("text:2.0 KB")).toBe(true);
});

/** A list that is left only on its own page. */
const PAGE_ONLY = {
  ...RESOURCE,
  payload: { headers: [{ name: "List-Unsubscribe", value: "<https://lists.example.com/leave>" }] },
};

test("an unsubscribe page no app could open is not reported open, and can be tried again", async () => {
  const { app } = await openReader({}, PAGE_ONLY);
  await app.failOpenUrls("https://lists.example.com/*");
  app.onDialog((dialog) => (dialog.buttons.includes("Open link") ? "Open link" : null));
  await app.press("text:Unsubscribe...");
  await app.waitUntil(() => app.openedUrls().length > 0);
  await app.waitFor("text:No app could open that link");
  expect(app.shows("text:The unsubscribe page is open in your browser")).toBe(false);
  expect(app.shows("text:Unsubscribe...")).toBe(true);
});

test("a link accepted after its message was left does not open", async () => {
  const { app, log } = await openReader({ "harness.next": "asking" });
  await app.press("label:Follow link, switching");
  await app.waitUntil(() => log.some((r) => r.method === "reader.open" && r.params.id === "m2"));
  expect(app.openedUrls()).toEqual([]);
  await app.waitFor("text:That message is no longer open, so its link was not opened");
});

test("an unsubscribe accepted after its message was left neither opens nor marks the next message", async () => {
  const { app, log } = await openReader({ "harness.next": "asking" }, PAGE_ONLY);
  await app.press("label:Unsubscribe, switching");
  await app.waitUntil(() => log.some((r) => r.method === "reader.open" && r.params.id === "m2" && !r.params.cacheOnly));
  expect(app.openedUrls()).toEqual([]);
  expect(app.shows("text:The unsubscribe page is open in your browser")).toBe(false);
  await app.waitFor("text:Unsubscribe...");
});

test("Move to... opens the picker for the open message", async () => {
  const { app } = await openReader();
  await app.press("label:Move to...");
  await app.waitFor("text:No folders or labels to move into");
});

test("a list that takes mail is left with one message, sent on the press", async () => {
  const resource = {
    ...RESOURCE,
    payload: { headers: [{ name: "List-Unsubscribe", value: "<mailto:leave@lists.example.com?subject=remove>" }] },
  };
  const { app, log } = await openReader({}, resource);
  expect(app.shows("text:Unsubscribing sends a message to this list")).toBe(true);
  await app.press("text:Unsubscribe");
  await app.waitFor("text:Unsubscribe request sent to leave@lists.example.com");
  const built = log.find((r) => r.method === "message.compose")!;
  expect(built.params.fields).toMatchObject({ from: "jane@example.com", to: "leave@lists.example.com", subject: "remove" });
  expect(log.find((r) => r.method === "gmail.send")!.params).toEqual({ raw: "UkFX", accountId: "jane@example.com" });
});

test("an attachment that is not a picture is stored privately for opening, then opened from that path", async () => {
  const { app, log } = await openReader();
  await app.press("text:1 attachment · Show");
  await app.press("label:Open report.pdf");
  await app.waitUntil(() => log.some((r) => r.method === "Backend.openDownload"));
  expect(log.find((r) => r.method === "attachment.store")!.params).toMatchObject({ filename: "report.pdf", data: "UERG", open: true });
  expect(log.find((r) => r.method === "Backend.openDownload")!.params).toBe("/run/user/1000/omamail-attachment-4242-0/report.pdf");
});

const SAVE_AS = "label:Save report.pdf as...";
const asked = (log: { method: string; params: any }[], method: string) => log.filter((r) => r.method === method).map((r) => r.params);

test("Save as... writes the attachment to the chosen file and starts there the next time", async () => {
  chosenPath = "/home/jane/Projects/Winter/Q4.pdf";
  const { app, log } = await openReader();
  await app.press("text:1 attachment · Show");
  await app.press(SAVE_AS);
  await app.waitFor("text:Saved Q4.pdf to /home/jane/Projects/Winter");
  expect(asked(log, "FileDialog.saveFile")).toEqual([{ fileName: "report.pdf", directory: null }]);
  expect(asked(log, "Backend.saveAttachmentAs")).toEqual([{ path: "/home/jane/Projects/Winter/Q4.pdf", data: "UERG" }]);
  // Nothing went to Downloads.
  expect(asked(log, "attachment.store")).toEqual([]);
  await app.press(SAVE_AS);
  await app.waitUntil(() => asked(log, "FileDialog.saveFile").length === 2);
  expect(asked(log, "FileDialog.saveFile")[1].directory).toBe("/home/jane/Projects/Winter");
});

test("a cancelled Save as... downloads and writes nothing; plain Save still goes to Downloads", async () => {
  chosenPath = null;
  const { app, log } = await openReader();
  await app.press("text:1 attachment · Show");
  await app.press(SAVE_AS);
  await app.waitUntil(() => asked(log, "FileDialog.saveFile").length === 1);
  await app.press("label:Save to Downloads");
  await app.waitFor("text:Saved report.pdf to /home/jane/Downloads");
  expect(asked(log, "gmail.attachment").length).toBe(1);
  expect(asked(log, "Backend.saveAttachmentAs")).toEqual([]);
  expect(asked(log, "attachment.store")).toEqual([{ filename: "report.pdf", data: "UERG", open: false }]);
});

test("Save as... says when the file could not be written or loaded, and can be tried again", async () => {
  chosenPath = "/read-only/report.pdf";
  const { app, log } = await openReader();
  await app.press("text:1 attachment · Show");
  await app.press(SAVE_AS);
  await app.waitFor("text:That attachment could not be saved");
  chosenPath = "/home/jane/report.pdf";
  await app.press(SAVE_AS);
  await app.waitFor("text:Saved report.pdf to /home/jane");
  expect(asked(log, "Backend.saveAttachmentAs").length).toBe(2);
  const failing = await openReader({}, RESOURCE, { "gmail.attachment": () => ({ data: "" }) });
  await failing.app.press("text:1 attachment · Show");
  await failing.app.press(SAVE_AS);
  await failing.app.waitFor("text:That attachment could not be loaded");
  expect(asked(failing.log, "Backend.saveAttachmentAs")).toEqual([]);
});

test("a file named in Save as... is the first message's, though another opened meanwhile", async () => {
  let choose: (path: string | null) => void = () => {};
  chosenPath = () => new Promise((resolve) => { choose = resolve; });
  const { app, log } = await openReader({ "harness.next": "message" });
  await app.press("text:1 attachment · Show");
  await app.press(SAVE_AS);
  await app.waitUntil(() => asked(log, "FileDialog.saveFile").length === 1);
  // The dialog is up: another press does not ask twice.
  await app.press(SAVE_AS);
  await app.press("label:Open next message");
  await app.waitUntil(() => log.some((r) => r.method === "reader.open" && r.params.id === "m2"));
  choose("/home/jane/first.pdf");
  await app.waitFor("text:Saved first.pdf to /home/jane");
  expect(asked(log, "FileDialog.saveFile").length).toBe(1);
  expect(asked(log, "gmail.attachment")[0]).toMatchObject({ messageId: "m1", accountId: "jane@example.com" });
});

test("an invitation on IMAP is answered with an RFC 5546 reply, sent on the press", async () => {
  const invite = Calendar.invitationFrom(ICS, "REQUEST");
  expect(invite).not.toBe(null);
  const { app, log } = await openReader({ "harness.provider": "imap" }, { ...RESOURCE, cachedInvite: invite });
  await app.waitFor("text:Planning");
  await app.press("id:invite-accepted");
  // The card reads the answer back out of the invitation it rewrote.
  await app.waitFor("text:jane@example.com — Yes");
  const built = log.find((r) => r.method === "message.compose")!.params.fields;
  expect(built.to).toBe("ann@example.com");
  expect(built.from).toBe("jane@example.com");
  expect(built.calendar.method).toBe("REPLY");
  expect(built.calendar.text).toContain("PARTSTAT=ACCEPTED");
  expect(log.find((r) => r.method === "imap.send")!.params).toEqual({ raw: "UkFX", accountId: "jane@example.com" });
  expect(log.some((r) => r.method === "calendar.attendance")).toBe(false);
});

test("a JMAP account without submission offers no mail unsubscribe, only the page", async () => {
  const resource = {
    ...RESOURCE,
    payload: { headers: [{ name: "List-Unsubscribe", value: "<mailto:leave@lists.example.com>, <https://lists.example.com/leave>" }] },
  };
  const mail = "urn:ietf:params:jmap:mail";
  const session = { primaryAccounts: { [mail]: "a1" }, accounts: { a1: { accountCapabilities: { [mail]: {} } } } };
  const { app, log } = await openReader({ "harness.provider": "jmap" }, resource, {
    "jmap.session": () => ({ data: {}, state: { session, mailboxes: [{ id: "b1", role: "inbox" }] } }),
  });
  await app.waitFor("text:Unsubscribing opens this sender's page in a browser");
  expect(log.find((r) => r.method === "jmap.session")!.params.accountId).toBe("jane@example.com");
  expect(app.shows("text:Unsubscribing sends a message to this list")).toBe(false);
});

test("a Gmail invitation follows Calendar: the event's fields and the owner's answer", async () => {
  const invite = Calendar.invitationFrom(ICS, "REQUEST");
  const { app, log } = await openReader({}, { ...RESOURCE, cachedInvite: invite }, {
    "calendar.attendance": () => ({
      response: "accepted",
      event: {
        id: "e1", iCalUID: "u1@example.com", status: "confirmed", sequence: 2, summary: "Planning, moved",
        start: { dateTime: "2026-12-03T15:00:00Z" }, end: { dateTime: "2026-12-03T16:00:00Z" },
      },
    }),
  });
  await app.waitFor("text:Planning, moved");
  await app.waitFor("text:jane@example.com — Yes");
  const asked = log.find((r) => r.method === "calendar.attendance")!.params;
  expect(asked).toMatchObject({ accountId: "jane@example.com", uid: "u1@example.com", organizer: "ann@example.com" });
  // Reading the answer back writes nothing.
  expect(asked.response).toBe(undefined);
  expect(log.some((r) => r.method === "message.compose" || r.method === "calendar.saveInvitation")).toBe(false);
});

test("an event the agent found is a card: Add opens no write, Dismiss waves it away", async () => {
  const look = {
    id: "job1", kind: "events", state: "done", accountId: "jane@example.com", messageId: "m1",
    events: [{ title: "Design review", startMs: Date.parse("2026-12-04T10:00:00Z"), endMs: Date.parse("2026-12-04T11:00:00Z"), location: "Room 2" }],
  };
  const { app, log } = await openReader({ "harness.look": JSON.stringify(look) });
  await app.press("text:The agent found an event in this message");
  await app.waitFor("text:Design review");
  await app.press("label:Add to calendar...");
  // With no calendar to write to, nothing is written: the owner is told instead.
  expect(log.some((r) => r.method.startsWith("calendar."))).toBe(false);
  await app.press("label:Dismiss");
  await app.waitFor("text:The agent found an event in this message", { state: "gone" });
});

test("a Microsoft 365 mailbox that cannot send offers no mail unsubscribe, only the page", async () => {
  const resource = {
    ...RESOURCE,
    payload: { headers: [{ name: "List-Unsubscribe", value: "<mailto:leave@lists.example.com>, <https://lists.example.com/leave>" }] },
  };
  const { app, log } = await openReader({ "harness.provider": "m365" }, resource, {
    "m365.verify": () => ({ ok: true, email: "jane@example.com", roles: {}, refusals: { send: "This mailbox has no Sent folder" } }),
  });
  await app.waitFor("text:Unsubscribing opens this sender's page in a browser");
  expect(app.shows("text:Unsubscribing sends a message to this list")).toBe(false);
  // One mailbox check, the accounts feature's; the reader asks none of its own.
  expect(log.filter((r) => r.method === "m365.verify").length).toBe(1);
  // The page opens only after its real address was shown and accepted.
  app.onDialog((dialog) => (dialog.buttons.includes("Open link") ? "Open link" : null));
  await app.press("text:Unsubscribe...");
  await app.waitUntil(() => app.openedUrls().length > 0);
  expect(app.openedUrls()).toEqual(["https://lists.example.com/leave"]);
  expect(log.some((r) => r.method === "message.compose" || r.method === "m365.send")).toBe(false);
});

test("standing alone, the reader offers Back, which returns to the list", async () => {
  const { app } = await openReader({ "harness.compact": "1" });
  await app.waitFor("id:reader-back");
  // Above the message: the header and the bar both in view, the bar first.
  const bar = app.layout("id:reader-backbar")!;
  const header = app.layout("id:reader-header")!;
  expect(bar.y + bar.height <= header.y).toBe(true);
  await app.press("id:reader-back");
  await app.waitFor("id:reader-back", { state: "gone" });
  expect(app.shows("text:Quarterly report")).toBe(false);
});

test("in a wider window the reader shows no Back", async () => {
  const { app } = await openReader();
  await app.waitFor("text:Reading body");
  expect(app.shows("id:reader-back")).toBe(false);
});

test("a body zoomed below the floor is read at 80%, shown in the bar, and one press resets it", async () => {
  // Qt's floor was 60%: a 15pt body at 9pt. A stored 0.6 is raised to 0.8.
  const { app } = await openReader({}, RESOURCE, {}, JSON.stringify({ bodyZoom: 0.6 }));
  await app.waitFor("text:Reading body");
  await app.waitFor("id:reader-zoom");
  expect(app.shows("text:80%")).toBe(true);
  expect(app.spanStyle("text:Reading body").fontSize).toBe(12);
  await app.press("id:reader-zoom");
  await app.waitFor("id:reader-zoom", { state: "gone" });
  expect(app.spanStyle("text:Reading body").fontSize).toBe(15);
  await app.waitUntil(() => windowFile().includes('"bodyZoom":1'));
});

test("at 100% the bar shows no zoom; a zoomed-in body shows its percentage", async () => {
  const plain = await openReader();
  await plain.app.waitFor("text:Reading body");
  expect(plain.app.shows("id:reader-zoom")).toBe(false);
  const { app } = await openReader({}, RESOURCE, {}, JSON.stringify({ bodyZoom: 1.25 }));
  await app.waitFor("id:reader-zoom");
  expect(app.shows("text:125%")).toBe(true);
  expect(app.spanStyle("text:Reading body").fontSize).toBe(19);
});

// Gmail lists messages, so a reply's saved draft would otherwise be invisible
// from the message it answers. The reader asks for the thread's drafts once.
const THREADED = { ...RESOURCE, nativeSummary: { ...RESOURCE.nativeSummary, threadId: "t1" } };

test("a Gmail message shows its thread's saved draft and opens it to continue", async () => {
  const answers: Answers = {
    "gmail.threadDrafts": () => ({ drafts: [{ id: "d1", snippet: "Thanks Ann, I'll review it tonight", internalDate: Date.now() - 60000 }] }),
  };
  const { app, log } = await openReader({}, THREADED, answers);
  await app.waitFor("text:Your draft in this thread");
  expect(app.shows("text:Thanks Ann, I'll review it tonight")).toBe(true);
  const asked = log.filter((r) => r.method === "gmail.threadDrafts");
  expect(asked.length).toBe(1);
  expect(asked[0].params).toEqual({ accountId: "jane@example.com", threadId: "t1" });
  await app.press("text:Continue editing");
  await app.waitUntil(() => log.some((r) => r.method === "gmail.read" && r.params?.id === "d1"));
});

// Gmail and JMAP send a message's own pictures apart from it. The text paints
// without them, and one more read brings them.
test("a message's own pictures are asked for once, after its text, and drawn", async () => {
  const text = { ...RESOURCE, picturesPending: true, nativeRender: { ...render(false), remoteImageSources: [] } };
  const pictured = { ...text, readerKey: "k2", nativeRender: { ...render(true), remoteImageSources: [] } };
  const answer = (params: any) => (params.pictures === true ? pictured : params.cacheOnly ? null : text);
  const { app, log } = await openReader({}, RESOURCE, { "reader.open": answer });
  await app.waitFor("label:Chart");
  expect(app.shows("text:Reading body")).toBe(true);
  const opened = log.filter((r) => r.method === "reader.open").map((r) => [r.params.cacheOnly, r.params.pictures === true]);
  expect(opened).toEqual([[true, false], [false, false], [false, true]]);
  expect(log.some((r) => r.method === "reader.render" || r.method === "public.image")).toBe(false);
});

test("a message stays as it is when its own pictures cannot be had", async () => {
  const { app, log } = await openReader({}, RESOURCE, {
    "reader.open": (params) => {
      if (params.pictures === true) throw { code: -32000, message: "reader_timeout" };
      return { ...RESOURCE, picturesPending: true };
    },
  });
  await app.waitUntil(() => log.some((r) => r.method === "reader.open" && r.params.pictures === true));
  await app.wait(50);
  expect(app.shows("text:Reading body")).toBe(true);
  expect(app.shows("text:Could not open that message")).toBe(false);
  expect(log.filter((r) => r.method === "reader.open").length).toBe(3);
});

test("a thread without drafts shows no draft card", async () => {
  const { app, log } = await openReader({}, THREADED, { "gmail.threadDrafts": () => ({ drafts: [] }) });
  await app.waitFor("text:Reading body");
  await app.waitUntil(() => log.some((r) => r.method === "gmail.threadDrafts"));
  expect(app.shows("testID:threadDrafts")).toBe(false);
});

test("a draft opened itself does not ask for its thread's drafts", async () => {
  const draft = { ...THREADED, nativeSummary: { ...THREADED.nativeSummary, isDraft: true } };
  const { app, log } = await openReader({}, draft, { "gmail.threadDrafts": () => ({ drafts: [{ id: "m1", snippet: "Self" }] }) });
  await app.waitFor("text:Reading body");
  expect(log.some((r) => r.method === "gmail.threadDrafts")).toBe(false);
  expect(app.shows("testID:threadDrafts")).toBe(false);
});

test("other providers never ask Gmail for thread drafts", async () => {
  const { app, log } = await openReader({ "harness.provider": "imap" }, THREADED);
  await app.waitFor("text:Reading body");
  expect(log.some((r) => r.method === "gmail.threadDrafts")).toBe(false);
});

test("picture attachments show a thumbnail strip without fetching over the network", async () => {
  const withPictures = {
    ...RESOURCE,
    nativeContent: {
      ...(RESOURCE.nativeContent as Record<string, unknown>),
      attachments: [
        { attachmentId: "att-photo", filename: "photo.jpg", mimeType: "image/jpeg", size: 2048 },
        { attachmentId: "att-heic", filename: "IMG_0001.HEIC", mimeType: "image/heic", size: 2048 },
        { attachmentId: "att-pdf", filename: "notes.pdf", mimeType: "application/pdf", size: 2048 },
        { attachmentId: "att-big", filename: "camera.jpg", mimeType: "image/jpeg", size: 9 * 1024 * 1024 },
      ],
    },
  };
  const { app, log } = await openReader({}, withPictures, {
    "attachment.image": (params) => (params?.attachmentId === "att-photo" ? { data: TINY_PNG } : null),
  });
  await app.waitFor("id:attachment-thumbnails");
  await app.waitFor("id:attachment-thumbnail-image-0");
  expect(app.shows("id:attachment-thumbnail-type-1")).toBe(true);
  expect(app.shows("id:attachment-thumbnail-type-2")).toBe(true);
  expect(app.shows("id:attachment-thumbnail-3")).toBe(false);
  const asked = log.filter((r) => r.method === "attachment.image");
  expect(asked.length).toBe(1);
  expect(asked[0].params).toEqual({ accountId: "jane@example.com", id: "m1", attachmentId: "att-photo" });
  expect(log.some((r) => r.method === "gmail.attachment" || r.method === "imap.attachment")).toBe(false);
  await app.press("id:attachment-thumbnail-0");
  await app.waitFor("id:image-viewer");
});

test("thumbnails show type tiles when the cached message lacks bytes and never fetch", async () => {
  const withUnavailable = {
    ...RESOURCE,
    nativeContent: {
      ...(RESOURCE.nativeContent as Record<string, unknown>),
      attachments: [
        { attachmentId: "att-1", filename: "one.png", mimeType: "image/png", size: 2048 },
        { attachmentId: "att-2", filename: "two.jpg", mimeType: "image/jpeg", size: 2048 },
      ],
    },
  };
  const { app, log } = await openReader({}, withUnavailable, {
    "attachment.image": () => {
      throw { code: -32000, message: "attachment_image_unavailable" };
    },
  });
  await app.waitFor("id:attachment-thumbnails");
  await app.waitUntil(() => log.filter((r) => r.method === "attachment.image").length === 2);
  expect(app.shows("id:attachment-thumbnail-type-0")).toBe(true);
  expect(app.shows("id:attachment-thumbnail-type-1")).toBe(true);
  expect(app.shows("id:attachment-thumbnail-image-0")).toBe(false);
  expect(log.some((r) => r.method === "gmail.attachment" || r.method === "imap.attachment")).toBe(false);
});
