// A test entry: the image viewer alone, over one attachment picture whose
// read lands 300 ms after it starts, and one inline picture already here.
// Synthetic only; nothing reaches omamail-native.
import { mount, View } from "nsh";
import { Window } from "nsh/desktop";
import { Button } from "../../../ui";
import { ImageViewer, openViewer } from "../ImageViewer";
import { reader } from "../store";

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";
(reader as any).attachmentImage = () =>
  new Promise<{ source: string; problem: "" }>((resolve) => setTimeout(() => resolve({ source: PNG, problem: "" }), 300));

const entries = [
  { kind: "attachment", requested: "", source: "", name: "chart.png", number: 1, attachment: { attachmentId: "a1", filename: "chart.png", mimeType: "image/png", size: 70 } },
  { kind: "body", requested: PNG, source: PNG, name: "Image 2", number: 2 },
] as any[];

mount(() => (
  <Window id="main" title="Omamail">
    {() => (
      <View class="flex-1 bg-background gap-1">
        <Button testID="open-viewer" label="Open the viewer" onPress={() => openViewer(entries, 0)} />
        <ImageViewer />
      </View>
    )}
  </Window>
));
