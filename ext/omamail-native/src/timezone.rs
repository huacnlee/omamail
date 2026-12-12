use chrono::{DateTime, Local, Offset, TimeZone};
use chrono_tz::{GapInfo, Tz};

pub fn local_time(tzid: &str, wall_ms: f64) -> Option<DateTime<Local>> {
    let zone = tzid.parse::<Tz>().ok()?;
    if wall_ms.fract() != 0.0 {
        return None;
    }
    let wall = DateTime::from_timestamp_millis(wall_ms as i64)?.naive_utc();
    // RFC 5545 section 3.3.5 uses the first occurrence of a repeated hour
    // and the offset before the jump for a time in a spring gap.
    let offset = match zone.offset_from_local_datetime(&wall).earliest() {
        Some(offset) => offset,
        None => GapInfo::new(&wall, &zone)?.begin?.1,
    };
    let time = offset.fix().from_local_datetime(&wall).single()?;
    Some(time.with_timezone(&Local))
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Utc;

    fn resolve(zone: &str, written: &str) -> Option<String> {
        let wall = written.parse::<DateTime<Utc>>().unwrap();
        local_time(zone, wall.timestamp_millis() as f64).map(|time| time.to_utc().to_rfc3339())
    }

    #[test]
    fn berlin_uses_the_offset_on_the_invited_date() {
        for (month, hour) in [("11", "16"), ("07", "15")] {
            let wall = format!("2026-{month}-05T17:00:12Z");
            let expected = format!("2026-{month}-05T{hour}:00:12+00:00");
            assert_eq!(resolve("Europe/Berlin", &wall), Some(expected));
        }
    }

    #[test]
    fn skipped_and_repeated_times_use_the_pre_transition_offset() {
        assert_eq!(
            resolve("America/Los_Angeles", "2026-03-08T02:45:00Z").as_deref(),
            Some("2026-03-08T10:45:00+00:00")
        );
        assert_eq!(
            resolve("America/Los_Angeles", "2026-11-01T01:45:00Z").as_deref(),
            Some("2026-11-01T08:45:00+00:00")
        );
    }

    #[test]
    fn unknown_names_and_invalid_readings_have_no_instant() {
        assert!(local_time("Private/Meeting Room", 0.0).is_none());
        for invalid in [f64::NAN, f64::INFINITY, f64::MAX, 0.5] {
            assert!(local_time("Europe/Berlin", invalid).is_none());
        }
    }
}
