// A strip of 64 pt miniatures for the message's picture attachments, above the
// attachment list. A click opens the picture in the viewer (or in another
// application when the viewer cannot draw it, as the list does).
//
// A miniature is drawn only from bytes the backend prepares out of the message
// it already downloaded: opening a message never fetches an attachment for a
// thumbnail. Larger files (> 4 MiB), formats the viewer cannot draw (HEIC) and
// messages whose download carries only part locators show a file-type tile.
import { cleanup, effect, Image, Scroll, signal, Text, untracked, View } from "nsh";
import { cx, FILL, Icon, LINE, RADIUS, scaled, TEXT, Tooltip } from "../../ui";
import * as Images from "../../mail/message/images";
import { reader } from "./store";

function ThumbnailTile(props: {
  file: Images.Attachment;
  index: number;
  onOpen: (attachment: Images.Attachment) => void;
}) {
  const picture = signal("");
  const failed = signal(false);

  effect(() => {
    const file = props.file;
    let alive = true;
    cleanup(() => {
      alive = false;
    });
    untracked(() => {
      picture.set("");
      failed.set(false);
      if (!Images.thumbnailable(file)) return;
      void reader.attachmentThumbnail(file).then((data) => {
        if (alive && data !== "") picture.set(data);
      });
    });
  });

  const name = () => String(props.file.filename || "attachment");
  const size = () => scaled(64);

  return (
    <View
      testID={"attachment-thumbnail-" + props.index}
      role="button"
      accessibilityLabel={name()}
      tooltip={<Tooltip label={name()} />}
      onPress={() => props.onOpen(props.file)}
      class={cx("items-center justify-center overflow-hidden", RADIUS, FILL.surface, LINE.border, FILL.hover, FILL.pressed)}
      style={{ width: size(), height: size() }}
    >
      <If
        when={picture() !== "" && !failed()}
        else={
          <View testID={"attachment-thumbnail-type-" + props.index} class="items-center justify-center gap-0.5">
            <Icon name="image" size={16} class={TEXT.secondary} />
            <Text class={cx(TEXT.caption, TEXT.secondary)}>{Images.typeLabel(props.file)}</Text>
          </View>
        }
      >
        <Image
          testID={"attachment-thumbnail-image-" + props.index}
          src={picture()}
          accessibilityLabel={name()}
          onError={() => failed.set(true)}
          style={{ width: Math.max(1, size() - 2), height: Math.max(1, size() - 2) }}
        />
      </If>
    </View>
  );
}

export function AttachmentThumbnails(props: {
  attachments: readonly Images.Attachment[];
  onOpen: (attachment: Images.Attachment) => void;
}) {
  const pictures = () => Images.thumbnailAttachments(props.attachments);
  return (
    <If when={pictures().length > 0}>
      <Scroll horizontal testID="attachment-thumbnails" contentClass="flex-row gap-1.5">
        <Each of={pictures()} key={(f, i) => String(f.attachmentId || i)}>
          {(file, i) => <ThumbnailTile file={file()} index={i()} onOpen={props.onOpen} />}
        </Each>
      </Scroll>
    </If>
  );
}
