// Feature entry: the shell imports only what this file exports.
//
// Settings: one scrolling page of sections, with a rail of their names beside
// it on a wide window. Port of components/SettingsPage.qml and
// SettingsSidebar.qml. Every setting writes through its one owner (this
// feature's store, the reader's prefs, the assistant's AI settings or the
// account registry); nothing here keeps a copy.
import { createMotion, platform, reduceMotion, Scroll, signal, Text, View, type ViewRef } from "nsh";
import { app } from "../../app/store";
import { pushKeyLayer } from "../../keys/commands";
import { startAccounts } from "../accounts/startup";
import { appleLook, Button, cx, floatingBarRoom, toolbarFloats, DISTANCE, enterRise, LINE, NavList, NavRow, scaled, useRovingFocus, SettingSection, sizedBox, TEXT, touchUI, type Hue, type IconKey } from "../../ui";
import { IdentityFields, MailboxList, SignatureFields } from "./mailboxes";
import {
  AiSection,
  AppearanceSection,
  GeneralSection,
  GoogleClientSection,
  openGoogleClientSetup,
  KeyboardSection,
  MailClientSection,
  mailClientSupported,
  NotificationsSection,
  ReadingSection,
  UndoSendRow,
} from "./sections";
import { settings } from "./store";
import { AnalyticsSetting } from "../analytics";
import { CalendarSettings } from "../calendar";
import { ContactsSettings } from "./ContactsSettings";

export { settings } from "./store";

// Each section has a glyph and a color of its own in Apple's look; neighbours never share one.
const SECTIONS = [
  { id: "general", title: "General", icon: "settings", hue: "slate" },
  { id: "mailClient", title: "Default mail client", icon: "mail", hue: "blue" },
  { id: "appearance", title: "Appearance", icon: "palette", hue: "magenta" },
  { id: "reading", title: "Reading", icon: "book", hue: "cyan" },
  { id: "notifications", title: "Notifications", icon: "bell", hue: "amber" },
  { id: "writing", title: "Writing", icon: "edit", hue: "orange" },
  { id: "mailboxes", title: "Mailboxes", icon: "inbox", hue: "blue" },
  { id: "calendars", title: "Calendars", icon: "calendar", hue: "rose" },
  { id: "contacts", title: "Contacts", icon: "people", hue: "lime" },
  { id: "oauth", title: "Google OAuth client", icon: "key", hue: "amber" },
  { id: "ai", title: "AI", icon: "sparkles", hue: "violet" },
  { id: "privacy", title: "Privacy", icon: "shield", hue: "mint" },
  { id: "keyboard", title: "Keyboard", icon: "keyboard", hue: "slate" },
] as const satisfies readonly { id: string; title: string; icon: IconKey; hue: Hue }[];

type SectionId = (typeof SECTIONS)[number]["id"];

/** A section's glyph and color. */
function glyphOf(id: SectionId): { icon: IconKey; hue: Hue } {
  const { icon, hue } = SECTIONS.find((s) => s.id === id)!;
  return { icon, hue };
}

/** `titled`: the navigation bar above already holds the title and Back. */
export function SettingsPage(props: { titled?: boolean }) {
  startAccounts();
  void settings.load();
  const refs: Partial<Record<SectionId, ViewRef>> = {};
  const current = signal<SectionId>("general");
  // Linux only: elsewhere the desktop owns the default mail app (docs/NSH-PORT.md).
  const hasMailClient = mailClientSupported();
  const wide = signal(true);
  // A phone-width page (under 560pt, scaled): the column keeps 16pt sides instead of 24.
  const narrow = signal(false);
  // The page rises in once, as every page does (DISTANCE.page); still under reduced motion.
  const motion = createMotion({ initial: reduceMotion() ? {} : { opacity: 0, translateY: DISTANCE.page } });
  if (!reduceMotion()) void motion.play(enterRise(DISTANCE.page));

  function go(id: SectionId) {
    current.set(id);
    refs[id]?.reveal({ vertical: "start" });
  }

  const railSections = SECTIONS.filter((s) => s.id !== "mailClient" || hasMailClient);
  // The rail is one Tab stop: Up / Down, Home / End move to a section and scroll to it.
  const rail = useRovingFocus({
    targets: () => railSections.map((s) => ({ key: s.id, opens: true, depth: 0, folds: false, expanded: false })),
    selectedKey: () => current(),
    open: (target) => go(target.key as SectionId),
    bindKeys: (keys) => pushKeyLayer(keys),
  });

  const ref = (id: SectionId) => (view: ViewRef) => {
    refs[id] = view;
  };

  // NsVim's settings layout (docs/DESIGN.md, "Visual language v2"): a 44pt
  // header across the page; under it the sections' rail on `muted` with a
  // hairline on its inner edge, and the rows in one scrolling column, px-6.
  return (
    <View testID="settings-page" class={cx("flex-1", appleLook() ? "bg-muted" : "bg-background")} onLayout={(e) => {
        wide.set(e.bounds.size.width >= scaled(760));
        narrow.set(e.bounds.size.width < scaled(560));
      }}>
      <If when={!props.titled}>
        <View class={cx(sizedBox("h-11", "h", 44), "flex-row items-center gap-3 px-4 border-b bg-background", LINE.divider)}>
          <If when={app.nav().length > 1}>
            <Button testID="settings-back" size={touchUI() ? "large" : "small"} variant="ghost" icon="arrow-left" label="Back" onPress={() => app.back()} />
          </If>
          <Text testID="settings-title" role="header" class={cx(TEXT.title, "flex-1 line-clamp-1")}>
            Settings
          </Text>
        </View>
      </If>
      <View class="flex-1 flex-row min-h-0">
        <If when={wide()}>
          <View
            class={cx(sizedBox("w-57.5", "w", 230), "pt-1.5 bg-muted border-r", LINE.divider)}
            role="navigation"
            accessibilityLabel="Settings sections"
          >
            <NavList accessibilityLabel="Sections" roving={rail} class="gap-0.5">
            <Each of={railSections} key={(s) => s.id}>
              {(section) => (
                <NavRow
                  testID={"settings-rail-" + section().id}
                  rovingKey={section().id}
                  label={section().title}
                  icon={appleLook() ? section().icon : undefined}
                  hue={section().hue}
                  selected={current() === section().id}
                  onPress={() => go(section().id)}
                />
              )}
            </Each>
            </NavList>
          </View>
        </If>
        <Scroll class="flex-1 min-w-0" contentClass={cx(narrow() ? "px-4" : "px-6", toolbarFloats() ? floatingBarRoom() : "pb-6")}>
          <View class={cx("w-full", sizedBox("max-w-[720px]", "max-w", 720))} style={motion.style}>
          <SettingSection testID="settings-section-general" title="General" {...glyphOf("general")} viewRef={ref("general")}>
            <GeneralSection />
          </SettingSection>
          <If when={hasMailClient}>
            <SettingSection testID="settings-section-mailClient" title="Default mail client" {...glyphOf("mailClient")} viewRef={ref("mailClient")}>
              <MailClientSection />
            </SettingSection>
          </If>
          <SettingSection testID="settings-section-appearance" title="Appearance" {...glyphOf("appearance")} viewRef={ref("appearance")}>
            <AppearanceSection />
          </SettingSection>
          <SettingSection testID="settings-section-reading" title="Reading" {...glyphOf("reading")} viewRef={ref("reading")}>
            <ReadingSection />
          </SettingSection>
          <SettingSection testID="settings-section-notifications" title="Notifications" {...glyphOf("notifications")} viewRef={ref("notifications")}>
            <NotificationsSection />
          </SettingSection>
          <SettingSection testID="settings-section-writing" title="Writing" {...glyphOf("writing")} viewRef={ref("writing")}>
            <UndoSendRow />
            <SignatureFields />
          </SettingSection>
          <SettingSection testID="settings-section-mailboxes" title="Mailboxes" {...glyphOf("mailboxes")} viewRef={ref("mailboxes")}>
            <IdentityFields />
            <MailboxList />
          </SettingSection>
          {/* The calendar's component brings its own headings; its top stands in for the rail, as in Qt. */}
          <View testID="settings-section-calendars" ref={ref("calendars")}>
            {/* Qt's "Advanced Google setup..." (clientSetupRequested) opened the Gmail setup. */}
            <CalendarSettings onClientSetup={() => openGoogleClientSetup()} />
          </View>
          <View testID="settings-section-contacts" ref={ref("contacts")}>
            <ContactsSettings />
          </View>
          <SettingSection testID="settings-section-oauth" title="Google OAuth client" {...glyphOf("oauth")} viewRef={ref("oauth")}>
            <GoogleClientSection />
          </SettingSection>
          <SettingSection testID="settings-section-ai" title="AI" {...glyphOf("ai")} viewRef={ref("ai")}>
            <AiSection />
          </SettingSection>
          <SettingSection testID="settings-section-privacy" title="Privacy" {...glyphOf("privacy")} viewRef={ref("privacy")}>
            <AnalyticsSetting />
          </SettingSection>
          <SettingSection testID="settings-section-keyboard" title="Keyboard" {...glyphOf("keyboard")} viewRef={ref("keyboard")}>
            <KeyboardSection />
          </SettingSection>
          </View>
        </Scroll>
      </View>
    </View>
  );
}
