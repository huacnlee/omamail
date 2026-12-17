//! A UID is meaningful only in one mailbox and one UIDVALIDITY generation.
use super::*;

pub(crate) struct MessageId<'a> {
    pub folder: &'a str,
    pub validity: u32,
    pub uid: u32,
}

fn positive_number(value: &str) -> Option<u32> {
    if !value.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    value.parse().ok().filter(|n| *n > 0)
}

pub(crate) fn message_id(id: &str) -> Result<MessageId<'_>> {
    let (numbers, folder) = id.split_once(':').ok_or("invalid_params")?;
    if folder.is_empty() || !safe(folder) {
        return Err("invalid_params");
    }
    let Some((validity, uid)) = numbers.split_once('.') else {
        return Err(if positive_number(numbers).is_some() {
            "imap_message_expired"
        } else {
            "invalid_params"
        });
    };
    Ok(MessageId {
        folder,
        validity: positive_number(validity).ok_or("invalid_params")?,
        uid: positive_number(uid).ok_or("invalid_params")?,
    })
}

pub(super) fn format_id(validity: u32, uid: u32, folder: &str) -> String {
    format!("{validity}.{uid}:{folder}")
}

pub(super) struct Selection {
    pub validity: u32,
    pub uid_next: Option<u32>,
}

pub(super) async fn select(w: &mut Wire, folder: &str) -> Result<Selection> {
    write(w, format!("O1 SELECT {}\r\n", quote(folder)?).as_bytes()).await?;
    let mut validity = None;
    let mut uid_next = None;
    response_each(w, "O1", false, |record| {
        // Only a response code at the start of an untagged OK record counts.
        // Literal octets and free text can contain arbitrary lookalike lines.
        let Some((prefix, rest)) = record.split_at_checked(6) else {
            return Ok(());
        };
        if !prefix.eq_ignore_ascii_case(b"* OK [") {
            return Ok(());
        }
        let name_end = rest
            .iter()
            .position(|b| matches!(b, b' ' | b']' | b'\r' | b'\n'))
            .unwrap_or(rest.len());
        let target = if rest[..name_end].eq_ignore_ascii_case(b"UIDVALIDITY") {
            &mut validity
        } else if rest[..name_end].eq_ignore_ascii_case(b"UIDNEXT") {
            &mut uid_next
        } else {
            return Ok(());
        };
        let number = rest[name_end..]
            .strip_prefix(b" ")
            .and_then(|bytes| {
                bytes
                    .iter()
                    .position(|&b| b == b']')
                    .map(|end| &bytes[..end])
            })
            .and_then(|bytes| std::str::from_utf8(bytes).ok())
            .and_then(positive_number)
            .ok_or("imap_invalid_response")?;
        if target
            .replace(number)
            .is_some_and(|previous| previous != number)
        {
            return Err("imap_invalid_response");
        }
        Ok(())
    })
    .await?;
    Ok(Selection {
        validity: validity.ok_or("imap_invalid_response")?,
        uid_next,
    })
}

pub(super) async fn select_current(w: &mut Wire, folder: &str, validity: u32) -> Result<()> {
    if select(w, folder).await?.validity != validity {
        return Err("imap_message_expired");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn only_an_unambiguous_generation_from_the_select_response_can_authorize_a_uid() {
        for (reply, result) in [
            ("* ok [uidvalidity 42] selected\r\n", Ok(())),
            ("* OK [UIDVALIDITY 41] old\r\n", Err("imap_message_expired")),
            (
                "* OK [UIDVALIDITY 0] invalid\r\n",
                Err("imap_invalid_response"),
            ),
            (
                "* OK [UIDVALIDITY +42] invalid\r\n",
                Err("imap_invalid_response"),
            ),
            (
                "* OK [UIDVALIDITY 4294967296] invalid\r\n",
                Err("imap_invalid_response"),
            ),
            (
                "* OK [UIDVALIDITY 42] one\r\n* OK [UIDVALIDITY 43] two\r\n",
                Err("imap_invalid_response"),
            ),
            ("* OK UIDVALIDITY 42\r\n", Err("imap_invalid_response")),
            (
                "* 1 FETCH (BODY[] {28}\r\n* OK [UIDVALIDITY 42] test\r\n)\r\n",
                Err("imap_invalid_response"),
            ),
        ] {
            let (client, server) = tokio::io::duplex(2048);
            let mut w: Wire = BufReader::new(Box::new(client));
            let peer = tokio::spawn(async move {
                let mut wire: Wire = BufReader::new(Box::new(server));
                assert_eq!(line(&mut wire).await.unwrap(), b"O1 SELECT \"box\"\r\n");
                write(&mut wire, format!("{reply}O1 OK selected\r\n").as_bytes())
                    .await
                    .unwrap();
            });
            assert_eq!(select_current(&mut w, "box", 42).await, result);
            peer.await.unwrap();
        }
    }

    #[test]
    fn legacy_uids_and_folder_colons_are_unambiguous() {
        assert!(matches!(
            message_id("42:17:Archive"),
            Err("imap_message_expired")
        ));
        let id = message_id("4294967295.00042:17:Archive").unwrap();
        assert_eq!(
            (id.validity, id.uid, id.folder),
            (u32::MAX, 42, "17:Archive")
        );
    }
}
