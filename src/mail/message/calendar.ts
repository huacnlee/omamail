// Port of omarchy/ui/message/Calendar.js: calendar invitations (iCalendar)
// read out of a message, and the answer to one. Translated function by
// function; the comments are the original's.
/* eslint-disable */
import * as Mail from "./mime";
import { resolveTimeZone } from "../../backend/client";
import { formatTime, type HourCycle } from "../calendar/format";
// A meeting invitation, out of the message that carried it.
//
// Google Calendar does not send a special kind of mail. It sends an ordinary
// one with a `text/calendar` part beside the HTML, and every calendar that
// speaks RFC 5545 does the same — which is why this reads the part rather than
// the sender, and works for Outlook, Fastmail and a self-hosted CalDAV server
// without knowing that any of them exist.
//
// Answering one is a mail too: an RFC 5546 REPLY, addressed to the organiser,
// carrying the same UID with this account's ATTENDEE line rewritten. That is
// the whole protocol, and it is why RSVP needs no calendar API, no second
// OAuth scope, and works the same on IMAP as on Gmail.

export var MAX_ICS_BYTES: any = 512 * 1024
export var MAX_COMPONENT_DEPTH: any = 8

// --------------------------------------------------------------- unfolding

// A long property is split across lines with a leading space or tab, and the
// break can fall anywhere — including between the two halves of a UTF-8
// character or in the middle of an escape. Rejoining before anything else
// looks at the text is what keeps every parse below reading whole values.
export function unfoldLines(text?: any): any {
  var joined: any = String(text || "").replace(/\r\n[ \t]|\n[ \t]|\r[ \t]/g, "")
  var lines: any = joined.split(/\r\n|\n|\r/)
  var out: any = []
  for (var i: any = 0; i < lines.length; i++) {
    if (lines[i] !== "") out.push(lines[i])
  }
  return out
}

// ------------------------------------------------------------------ values

export function unescapeText(value?: any): any {
  var input: any = String(value === undefined || value === null ? "" : value)
  var out: any = ""
  for (var i: any = 0; i < input.length; i++) {
    var character: any = input.charAt(i)
    if (character !== "\\") {
      out += character
      continue
    }
    var next: any = input.charAt(i + 1)
    if (next === "n" || next === "N") out += "\n"
    else if (next === "\\" || next === ";" || next === "," || next === ":") out += next
    else if (next === "") out += character
    else out += next
    i++
  }
  return out
}

export function escapeText(value?: any): any {
  return String(value === undefined || value === null ? "" : value)
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r\n|\n|\r/g, "\\n")
}

// ------------------------------------------------------------- one property
//
// The colon that ends the name and its parameters is not the first colon in
// the line: a parameter value may be quoted and hold one, and every value that
// names a person holds "mailto:". So the head is scanned rather than split.

export function parseProperty(line?: any): any {
  var text: any = String(line || "")
  var quoted: any = false
  var cut: any = -1
  for (var i: any = 0; i < text.length; i++) {
    var character: any = text.charAt(i)
    if (character === "\"") quoted = !quoted
    else if (character === ":" && !quoted) { cut = i; break }
  }
  if (cut < 0) return null

  var head: any = text.substring(0, cut)
  var value: any = text.substring(cut + 1)

  var pieces: any = splitOutsideQuotes(head, ";")
  var name: any = String(pieces.length > 0 ? pieces[0] : "").toUpperCase().trim()
  if (name === "") return null

  var params: any = {}
  for (var j: any = 1; j < pieces.length; j++) {
    var equals: any = pieces[j].indexOf("=")
    if (equals < 0) continue
    var key: any = pieces[j].substring(0, equals).toUpperCase().trim()
    var raw: any = pieces[j].substring(equals + 1).trim()
    if (key !== "") params[key] = stripQuotes(raw)
  }

  return { name: name, params: params, value: value, raw: text }
}

export function splitOutsideQuotes(text?: any, separator?: any): any {
  var input: any = String(text || "")
  var out: any = []
  var current: any = ""
  var quoted: any = false
  for (var i: any = 0; i < input.length; i++) {
    var character: any = input.charAt(i)
    if (character === "\"") {
      quoted = !quoted
      current += character
      continue
    }
    if (character === separator && !quoted) {
      out.push(current)
      current = ""
      continue
    }
    current += character
  }
  out.push(current)
  return out
}

export function stripQuotes(value?: any): any {
  var text: any = String(value || "").trim()
  if (text.length >= 2 && text.charAt(0) === "\"" && text.charAt(text.length - 1) === "\"")
    return text.substring(1, text.length - 1)
  return text
}

// ------------------------------------------------------------- the document
//
// A component keeps its own source lines as well as its parsed properties. A
// REPLY has to hand the organiser's server back a DTSTART it recognises, and
// the faithful one is the line that arrived rather than one rebuilt out of a
// time this parser may have had to guess at.

export function parse(text?: any): any {
  var source: any = String(text || "")
  if (source.length > MAX_ICS_BYTES) return null
  var lines: any = unfoldLines(source)
  var root: any = null
  var stack: any = []

  for (var i: any = 0; i < lines.length; i++) {
    var property: any = parseProperty(lines[i])
    if (!property) continue
    var open: any = stack.length > 0 ? stack[stack.length - 1] : null

    if (property.name === "BEGIN") {
      if (stack.length >= MAX_COMPONENT_DEPTH) continue
      var child: any = {
        name: String(property.value || "").toUpperCase().trim(),
        properties: [],
        children: [],
        lines: []
      }
      if (open) {
        open.children.push(child)
      } else if (root === null) {
        root = child
      } else {
        continue
      }
      stack.push(child)
      continue
    }

    if (property.name === "END") {
      if (stack.length === 0) continue
      var closing: any = stack.pop()
      var parent: any = stack.length > 0 ? stack[stack.length - 1] : null
      // The whole of the child, not the line that closed it. A component's
      // `lines` has to be its complete source or the VTIMEZONE a reply carries
      // back is a header with its rules missing — which is a reply the
      // organiser's server cannot place in time.
      if (parent) {
        parent.lines = parent.lines
          .concat(["BEGIN:" + closing.name], closing.lines, ["END:" + closing.name])
      }
      if (closing !== root && stack.length === 0) break
      continue
    }

    if (!open) continue
    open.properties.push(property)
    open.lines.push(lines[i])
  }

  return root
}

// Replace selected top-level properties in the one VEVENT named by UID while
// leaving every other line alone. CalDAV PUT replaces the whole resource, so
// rebuilding a small event from parsed fields would erase alarms, attendees,
// timezone definitions and server extensions the editor never showed. Nested
// components such as VALARM are deliberately outside the replacement depth.
export function rewriteEvent(text?: any, uid?: any, replacementLines?: any, propertyNames?: any): any {
  var lines: any = unfoldLines(text)
  var wantedUid: any = String(uid || "")
  var matches: any = []
  var start: any = -1
  var depth: any = 0
  var foundUid: any = ""
  for (var i: any = 0; i < lines.length; i++) {
    var parsed: any = parseProperty(lines[i])
    if (!parsed) continue
    if (start < 0 && parsed.name === "BEGIN"
        && String(parsed.value || "").toUpperCase() === "VEVENT") {
      start = i
      depth = 1
      foundUid = ""
      continue
    }
    if (start < 0) continue
    if (parsed.name === "BEGIN") { depth++; continue }
    if (parsed.name === "END") {
      if (depth === 1 && String(parsed.value || "").toUpperCase() === "VEVENT") {
        if (foundUid === wantedUid) matches.push({ start: start, end: i })
        start = -1
        depth = 0
        foundUid = ""
      } else {
        depth--
      }
      continue
    }
    if (depth === 1 && parsed.name === "UID") foundUid = unescapeText(parsed.value).trim()
  }
  if (matches.length !== 1) return ""

  var replace: any = {}
  var names: any = Array.isArray(propertyNames) ? propertyNames : []
  for (var n: any = 0; n < names.length; n++) replace[String(names[n]).toUpperCase()] = true
  var target: any = matches[0]
  var out: any = lines.slice(0, target.start + 1)
  depth = 1
  for (var lineIndex: any = target.start + 1; lineIndex < target.end; lineIndex++) {
    var property: any = parseProperty(lines[lineIndex])
    if (property && property.name === "BEGIN") depth++
    if (!(property && depth === 1 && replace[property.name] === true))
      out.push(lines[lineIndex])
    if (property && property.name === "END") depth--
  }
  var additions: any = Array.isArray(replacementLines) ? replacementLines : []
  for (var addition: any = 0; addition < additions.length; addition++) out.push(additions[addition])
  out.push(lines[target.end])
  return out.concat(lines.slice(target.end + 1)).join("\r\n") + "\r\n"
}

export function childNamed(component?: any, name?: any): any {
  var children: any = component && Array.isArray(component.children) ? component.children : []
  var wanted: any = String(name || "").toUpperCase()
  for (var i: any = 0; i < children.length; i++) {
    if (children[i].name === wanted) return children[i]
  }
  return null
}

export function childrenNamed(component?: any, name?: any): any {
  var children: any = component && Array.isArray(component.children) ? component.children : []
  var wanted: any = String(name || "").toUpperCase()
  var out: any = []
  for (var i: any = 0; i < children.length; i++) {
    if (children[i].name === wanted) out.push(children[i])
  }
  return out
}

export function property(component?: any, name?: any): any {
  var list: any = component && Array.isArray(component.properties) ? component.properties : []
  var wanted: any = String(name || "").toUpperCase()
  for (var i: any = 0; i < list.length; i++) {
    if (list[i].name === wanted) return list[i]
  }
  return null
}

export function properties(component?: any, name?: any): any {
  var list: any = component && Array.isArray(component.properties) ? component.properties : []
  var wanted: any = String(name || "").toUpperCase()
  var out: any = []
  for (var i: any = 0; i < list.length; i++) {
    if (list[i].name === wanted) out.push(list[i])
  }
  return out
}

export function textOf(component?: any, name?: any): any {
  var found: any = property(component, name)
  return found ? unescapeText(found.value).trim() : ""
}

// ------------------------------------------------------------------- times

export function twoDigits(value?: any): any {
  var number: any = Math.floor(Number(value) || 0)
  return (number < 10 ? "0" : "") + number
}

// "20260821", "20260821T140000" or "20260821T140000Z". Anything else is not a
// date this can be sure about, and a wrong meeting time is worse than none.
export function parseDateValue(value?: any): any {
  var text: any = String(value || "").trim()
  var match: any = text.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/)
  if (!match) return null
  var fields: any = {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
    hour: Number(match[4] || 0),
    minute: Number(match[5] || 0),
    second: Number(match[6] || 0),
    utc: match[7] === "Z",
    dateOnly: match[4] === undefined
  }
  if (fields.month < 1 || fields.month > 12 || fields.day < 1 || fields.day > 31) return null
  if (fields.hour > 23 || fields.minute > 59 || fields.second > 60) return null
  return fields
}

export function parseOffsetMinutes(value?: any): any {
  var match: any = String(value || "").trim().match(/^([+-])(\d{2})(\d{2})(\d{2})?$/)
  if (!match) return null
  var minutes: any = Number(match[2]) * 60 + Number(match[3])
  return match[1] === "-" ? -minutes : minutes
}

// The naive local time as a number that sorts: comparing two of these compares
// the wall clocks they read, which is the only comparison a timezone rule is
// written in terms of.
export function naiveKey(fields?: any): any {
  return Date.UTC(fields.year, fields.month - 1, fields.day,
    fields.hour, fields.minute, fields.second)
}

export function daysInMonth(year?: any, month?: any): any {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

// "the second Sunday in March", "the last Sunday in October". Ordinal 0 means
// the caller had a BYDAY with no number, which for a timezone rule is always
// the first one.
export function nthWeekdayOfMonth(year?: any, month?: any, weekday?: any, ordinal?: any): any {
  var total: any = daysInMonth(year, month)
  if (ordinal < 0) {
    for (var back: any = total; back >= 1; back--) {
      if (new Date(Date.UTC(year, month - 1, back)).getUTCDay() === weekday) {
        var skipped: any = -ordinal - 1
        var day: any = back - skipped * 7
        return day >= 1 ? day : 0
      }
    }
    return 0
  }
  var wanted: any = ordinal < 1 ? 1 : ordinal
  var seen: any = 0
  for (var forward: any = 1; forward <= total; forward++) {
    if (new Date(Date.UTC(year, month - 1, forward)).getUTCDay() !== weekday) continue
    seen++
    if (seen === wanted) return forward
  }
  return 0
}

export var WEEKDAY_CODES: any = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"]

export function weekdayIndex(code?: any): any {
  return WEEKDAY_CODES.indexOf(String(code || "").toUpperCase())
}

export function parseRuleParts(value?: any): any {
  var parts: any = {}
  var pieces: any = String(value || "").split(";")
  for (var i: any = 0; i < pieces.length; i++) {
    var equals: any = pieces[i].indexOf("=")
    if (equals < 0) continue
    parts[pieces[i].substring(0, equals).toUpperCase().trim()] =
      pieces[i].substring(equals + 1).trim()
  }
  return parts
}

// A VTIMEZONE's sub-components, read once. Recurrence expansion asks for an
// offset on every day of a series and an invitation can carry thousands of
// RDATEs, so nothing below re-reads a property after this. The plan lives on
// the parsed zone, so a zone timezoneDocument reuses is read only once.
//
// STANDARD first, and that ordering is load-bearing: a zone whose rules this
// cannot place — a lone pair of bare dates outside the years looked at, which
// is what an Exchange zone looks like from here — falls back to rules[0], and
// being an hour behind in winter is a better wrong answer than being an hour
// ahead all year.
export function zonePlan(timezone?: any): any {
  if (timezone.transitionPlan) return timezone.transitionPlan
  var rules: any = []
  var kinds: any = ["STANDARD", "DAYLIGHT"]
  for (var k: any = 0; k < kinds.length; k++) {
    var found: any = childrenNamed(timezone, kinds[k])
    for (var i: any = 0; i < found.length; i++) {
      var offset: any = parseOffsetMinutes(textOf(found[i], "TZOFFSETTO"))
      if (offset === null) continue
      rules.push(zoneRule(found[i], offset))
    }
  }
  // A zone that carries its history — retired rules, RDATE lists, more than
  // one standard/daylight pair — is also asked about each rule's final year,
  // so one that has given up summer time stays where its last transition left
  // it. A lone pair of bare dates is the Exchange case above and keeps its
  // fallback.
  var history: any = rules.length > 2
  for (var q: any = 0; q < rules.length && !history; q++) {
    if (rules[q].until || rules[q].listed) history = true
  }
  timezone.transitionPlan = { rules: rules, history: history, byYear: {} }
  return timezone.transitionPlan
}

// One STANDARD or DAYLIGHT block. A recurring one keeps its parsed RRULE; one
// without keeps every date it takes effect on — its DTSTART and each RDATE,
// which is how iCloud gathers a zone's one-off transitions, so the last of
// them can sit in an RDATE decades after the DTSTART — grouped by year.
export function zoneRule(component?: any, offset?: any): any {
  var rule: any = {
    offset: offset,
    from: parseOffsetMinutes(textOf(component, "TZOFFSETFROM")),
    start: parseDateValue(textOf(component, "DTSTART")),
    parts: null, until: null, dates: {}, dateYears: [], listed: false, lastYear: null
  }
  if (!rule.start) return rule
  var recurrence: any = property(component, "RRULE")
  if (recurrence) {
    rule.parts = parseRuleParts(recurrence.value)
    rule.until = rule.parts.UNTIL ? parseDateValue(rule.parts.UNTIL) : null
    rule.lastYear = rule.until ? rule.until.year : null
    return rule
  }
  var dates: any = [rule.start]
  var extra: any = properties(component, "RDATE")
  rule.listed = extra.length > 0
  for (var i: any = 0; i < extra.length; i++) {
    var values: any = String(extra[i].value || "").split(",")
    for (var j: any = 0; j < values.length; j++) {
      var value: any = parseDateValue(values[j])
      if (value) dates.push(value)
    }
  }
  for (var d: any = 0; d < dates.length; d++) {
    var year: any = dates[d].year
    if (!rule.dates[year]) {
      rule.dates[year] = []
      rule.dateYears.push(year)
    }
    rule.dates[year].push(naiveKey(dates[d]))
    if (rule.lastYear === null || year > rule.lastYear) rule.lastYear = year
  }
  rule.dateYears.sort(function(a: any, b: any) { return a - b })
  return rule
}

// When one of a VTIMEZONE's rules takes effect, in the year asked about. The
// rules that matter are the ones real zones are written with: a yearly BYMONTH
// with an ordinal BYDAY, a yearly BYMONTH with a BYMONTHDAY, or no rule at all
// — dated transitions, one for a fixed-offset zone, a list for a history.
export function transitionsIn(rule?: any, year?: any): any {
  if (!rule.start) return []
  if (!rule.parts) return rule.dates[year] || []
  var at: any = recurringTransition(rule, year)
  return at === null ? [] : [at]
}

export function recurringTransition(rule?: any, year?: any): any {
  var start: any = rule.start
  var parts: any = rule.parts
  var until: any = rule.until
  if (String(parts.FREQ || "").toUpperCase() !== "YEARLY") return null
  if (until && year > until.year + 1) return null
  var month: any = Math.floor(Number(parts.BYMONTH) || start.month)
  if (month < 1 || month > 12) return null

  var day: any = 0
  if (parts.BYDAY) {
    var match: any = String(parts.BYDAY).split(",")[0].match(/^([+-]?\d+)?([A-Za-z]{2})$/)
    if (!match) return null
    var index: any = weekdayIndex(match[2])
    if (index < 0) return null
    day = nthWeekdayOfMonth(year, month, index, Number(match[1] || 0))
  } else if (parts.BYMONTHDAY) {
    day = Math.floor(Number(String(parts.BYMONTHDAY).split(",")[0]) || 0)
    if (day < 0) day = daysInMonth(year, month) + day + 1
  } else {
    day = start.day
  }
  if (day < 1 || day > daysInMonth(year, month)) return null

  var at: any = Date.UTC(year, month - 1, day, start.hour, start.minute, start.second)
  // A rule stops at its UNTIL. Zones keep their retired rules — iCloud ships
  // Vienna's 1981–1995 late-September fall-back to this day — and without
  // this one of those wins every autumn. UNTIL is normally UTC while `at` is
  // the wall clock the rule left behind, so it is moved to UTC by the offset
  // in force before the transition; compared naively, the last transition a
  // zone east of UTC made under the rule would fall after its own UNTIL. A
  // bare date includes its whole day.
  if (until) {
    var reading: any = until.utc && rule.from !== null ? at - rule.from * 60000 : at
    var limit: any = naiveKey(until) + (until.dateOnly ? 86400000 - 1 : 0)
    if (reading > limit) return null
  }
  return at
}

// The transitions a reading in `year` has to choose between. Every one from
// an earlier year is behind the reading, so of those only the latest is kept;
// the year's own follow it. Listed histories use the nearest occupied past
// year. Recurring rules use the year before and, for a zone with a history,
// their final year and the ones either side — UNTIL
// is UTC, so the last transition can sit in the year before or after the one
// UNTIL names. Later years cannot be behind a reading in this one.
export function transitionsAround(plan?: any, year?: any): any {
  if (plan.byYear[year]) return plan.byYear[year]
  var latest: any = null
  var within: any = []
  for (var r: any = 0; r < plan.rules.length; r++) {
    var rule: any = plan.rules[r]
    var years: any = [year - 1]
    // Listed histories can have decades between dates and more dates still
    // ahead. Find the latest occupied year before this one, not merely the
    // previous year or the final year in the list. The parsed year index is
    // sorted once; repeated recurrence lookups need only a binary search.
    if (plan.history && !rule.parts) {
      var low: any = 0
      var high: any = rule.dateYears.length
      while (low < high) {
        var middle: any = Math.floor((low + high) / 2)
        if (rule.dateYears[middle] < year) low = middle + 1
        else high = middle
      }
      years = low > 0 ? [rule.dateYears[low - 1]] : []
    }
    var last: any = plan.history ? rule.lastYear : null
    if (rule.parts && last !== null && last < year - 1) years.push(last - 1, last, last + 1)
    for (var y: any = 0; y < years.length; y++) {
      var earlier: any = transitionsIn(rule, years[y])
      for (var e: any = 0; e < earlier.length; e++) {
        if (latest === null || earlier[e] >= latest.at) latest = { at: earlier[e], offset: rule.offset }
      }
    }
    var found: any = transitionsIn(rule, year)
    for (var f: any = 0; f < found.length; f++) within.push({ at: found[f], offset: rule.offset })
  }
  plan.byYear[year] = latest ? [latest].concat(within) : within
  return plan.byYear[year]
}

// The offset a zone was on at a given wall-clock reading.
//
// This is not a timezone database and does not try to be one. It reads the
// VTIMEZONE the sender shipped in the same file, which is what the standard
// asks a sender to include for exactly this reason, and picks the rule whose
// most recent transition is behind the time being asked about. The hour a
// clock goes back is genuinely ambiguous and is resolved to the later offset;
// no reading of that hour is more correct than another.
export function zoneOffsetMinutes(timezone?: any, fields?: any): any {
  if (!timezone) return null
  var plan: any = zonePlan(timezone)
  var rules: any = plan.rules
  if (rules.length === 0) return null
  if (rules.length === 1) return rules[0].offset

  var wanted: any = naiveKey(fields)
  var best: any = null
  var candidates: any = transitionsAround(plan, fields.year)
  for (var c: any = 0; c < candidates.length; c++) {
    if (candidates[c].at > wanted) continue
    if (best === null || candidates[c].at >= best.at) best = candidates[c]
  }
  if (best) return best.offset

  // Before every transition this file describes. The offset in force then is
  // the one the earliest transition moved away from.
  var earliest: any = null
  for (var s: any = 0; s < rules.length; s++) {
    var openings: any = transitionsIn(rules[s], fields.year - 1)
    for (var o: any = 0; o < openings.length; o++) {
      if (earliest === null || openings[o] < earliest.at) {
        earliest = { at: openings[o], offset: rules[s].from }
      }
    }
  }
  return earliest && earliest.offset !== null ? earliest.offset : rules[0].offset
}

export function timezoneFor(calendar?: any, tzid?: any): any {
  var wanted: any = String(tzid || "").trim()
  if (wanted === "") return null
  var zones: any = childrenNamed(calendar, "VTIMEZONE")
  for (var i: any = 0; i < zones.length; i++) {
    if (textOf(zones[i], "TZID") === wanted) return zones[i]
  }
  return null
}

export var timezoneDocumentCache: any = {}
export var timezoneDocumentKeys: any = []

export function timezoneDocument(blocks?: any): any {
  var values: any = Array.isArray(blocks) ? blocks : []
  if (values.length === 0) return null
  var key: any = values.join("\r\n")
  if (timezoneDocumentCache[key]) return timezoneDocumentCache[key]
  var document: any = parse(["BEGIN:VCALENDAR"].concat(values, ["END:VCALENDAR"]).join("\r\n"))
  if (!document) return null
  timezoneDocumentCache[key] = document
  timezoneDocumentKeys.push(key)
  if (timezoneDocumentKeys.length > 16) {
    var oldest: any = timezoneDocumentKeys.shift()
    delete timezoneDocumentCache[oldest]
  }
  return document
}

export function dateFieldsFromLine(line?: any): any {
  var found: any = parseProperty(line)
  return found ? parseDateValue(found.value) : null
}

// A sender can supply custom rules even for a name in the IANA database.
function zonedTime(fields: any, tzid: string, calendar: any) {
  const wall = naiveKey(fields)
  const offset = zoneOffsetMinutes(timezoneFor(calendar, tzid), fields)
  const ms = offset === null ? resolveTimeZone(tzid, wall) : wall - offset * 60000
  return { ms: ms ?? wall, resolved: ms != null }
}

export function timeInZone(fields?: any, tzid?: any, blocks?: any): any {
  return zonedTime(fields, tzid, timezoneDocument(blocks))
}

// A moment, and how sure this is of it. `resolved` false means the wall clock
// is right and the zone is a guess — which the card says out loud rather than
// showing a converted time it cannot stand behind.
export function resolveTime(found?: any, calendar?: any): any {
  if (!found) return null
  var fields: any = parseDateValue(found.value)
  if (!fields) return null
  var tzid: any = String(found.params && found.params.TZID ? found.params.TZID : "").trim()

  if (fields.dateOnly) {
    return {
      ms: new Date(fields.year, fields.month - 1, fields.day).getTime(),
      allDay: true, tzid: "", resolved: true
    }
  }
  if (fields.utc) {
    return { ms: naiveKey(fields), allDay: false, tzid: "", resolved: true }
  }
  if (tzid !== "") {
    if (/^(UTC|GMT|Z|Etc\/UTC|Etc\/GMT)$/i.test(tzid))
      return { ms: naiveKey(fields), allDay: false, tzid: "", resolved: true }
    return { ...zonedTime(fields, tzid, calendar), allDay: false, tzid }
  }
  // Floating: the standard says this is local time wherever it is read.
  return {
    ms: new Date(fields.year, fields.month - 1, fields.day,
      fields.hour, fields.minute, fields.second).getTime(),
    allDay: false, tzid: "", resolved: true
  }
}

// "PT1H30M", "P2D", "P1W". Returns milliseconds, or 0 for anything unreadable.
export function parseDuration(value?: any): any {
  var text: any = String(value || "").trim().toUpperCase()
  var match: any = text.match(/^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/)
  if (!match) return 0
  var total: any = Number(match[2] || 0) * 604800000
    + Number(match[3] || 0) * 86400000
    + Number(match[4] || 0) * 3600000
    + Number(match[5] || 0) * 60000
    + Number(match[6] || 0) * 1000
  return match[1] === "-" ? -total : total
}

// -------------------------------------------------------------- recurrence

export var WEEKDAY_NAMES: any = {
  SU: "Sun", MO: "Mon", TU: "Tue", WE: "Wed", TH: "Thu", FR: "Fri", SA: "Sat"
}

export var FREQUENCY_NAMES: any = {
  DAILY: ["Daily", "days"],
  WEEKLY: ["Weekly", "weeks"],
  MONTHLY: ["Monthly", "months"],
  YEARLY: ["Yearly", "years"]
}

// A sentence for the card, not a full RRULE expansion. It covers what a person
// actually schedules — every week on two days, every other Tuesday, ten times,
// until a date — and says "Repeats" for anything more elaborate rather than
// describing it wrongly.
export function describeRecurrence(value?: any): any {
  var text: any = String(value || "").trim()
  if (text === "") return ""
  var parts: any = parseRuleParts(text)
  var frequency: any = String(parts.FREQ || "").toUpperCase()
  var names: any = FREQUENCY_NAMES[frequency]
  if (!names) return "Repeats"

  var interval: any = Math.floor(Number(parts.INTERVAL) || 1)
  var sentence: any = interval > 1 ? "Every " + interval + " " + names[1] : names[0]

  if (parts.BYDAY && (frequency === "WEEKLY" || frequency === "MONTHLY")) {
    var codes: any = String(parts.BYDAY).split(",")
    var days: any = []
    for (var i: any = 0; i < codes.length; i++) {
      var match: any = codes[i].trim().match(/^([+-]?\d+)?([A-Za-z]{2})$/)
      if (!match) continue
      var name: any = WEEKDAY_NAMES[match[2].toUpperCase()]
      if (name) days.push(name)
    }
    if (days.length > 0) sentence += " on " + days.join(", ")
  }

  if (parts.COUNT) {
    var count: any = Math.floor(Number(parts.COUNT) || 0)
    if (count > 0) sentence += ", " + count + " times"
  } else if (parts.UNTIL) {
    var end: any = parseDateValue(parts.UNTIL)
    if (end) {
      sentence += ", until " + Mail.MONTHS[end.month - 1] + " " + end.day + ", " + end.year
    }
  }
  return sentence
}

// -------------------------------------------------------------- addressing

export function calendarAddress(found?: any): any {
  if (!found) return null
  var params: any = found.params || {}
  var email: any = String(found.value || "").replace(/^mailto:/i, "").trim()
  var name: any = unescapeText(params.CN || "").trim()
  return {
    name: name !== "" ? name : email,
    email: email,
    partstat: String(params.PARTSTAT || "").toUpperCase(),
    role: String(params.ROLE || "").toUpperCase(),
    optional: String(params.ROLE || "").toUpperCase() === "OPT-PARTICIPANT",
    resource: String(params.CUTYPE || "").toUpperCase() === "RESOURCE"
  }
}

export function sameAddress(left?: any, right?: any): any {
  return String(left || "").trim().toLowerCase() === String(right || "").trim().toLowerCase()
}

// Which of the attendee lines is this account, and what it last said. An
// invitation forwarded to an alias has no line naming the reader at all, which
// is a real state and not an error: the card still shows the meeting, and
// answering it speaks for the address the mail is being read from.
export function attendeeFor(invite?: any, address?: any): any {
  var list: any = invite && Array.isArray(invite.attendees) ? invite.attendees : []
  for (var i: any = 0; i < list.length; i++) {
    if (sameAddress(list[i].email, address)) return list[i]
  }
  return null
}

export function responseOf(invite?: any, address?: any): any {
  var attendee: any = attendeeFor(invite, address)
  if (!attendee) return ""
  if (attendee.partstat === "ACCEPTED") return "accepted"
  if (attendee.partstat === "DECLINED") return "declined"
  if (attendee.partstat === "TENTATIVE") return "tentative"
  return ""
}

// ------------------------------------------------------------- conferencing

export var MEET_URL: any = /https:\/\/meet\.google\.com\/[a-z0-9-]+/i
export var CONFERENCE_URL: any = /https:\/\/(?:[a-z0-9-]+\.)*(?:zoom\.us|teams\.microsoft\.com|teams\.live\.com|meet\.google\.com|whereby\.com|webex\.com|chime\.aws)\/[^\s<>"]+/i

// Google puts the Meet link in a property of its own; everyone else leaves it
// in the location or somewhere in the description. Looked for in that order,
// because the property is the only one of the three that cannot be a sentence
// about a link rather than the link itself.
export function conferenceLink(event?: any): any {
  var declared: any = textOf(event, "X-GOOGLE-CONFERENCE")
  if (MEET_URL.test(declared)) return declared.match(MEET_URL)[0]

  var fields: any = [textOf(event, "LOCATION"), textOf(event, "DESCRIPTION")]
  for (var i: any = 0; i < fields.length; i++) {
    var meet: any = fields[i].match(MEET_URL)
    if (meet) return meet[0]
  }
  for (var j: any = 0; j < fields.length; j++) {
    var other: any = fields[j].match(CONFERENCE_URL)
    if (other) return other[0]
  }
  return ""
}

// ---------------------------------------------------------- the invitation

export var METHODS: any = ["REQUEST", "REPLY", "CANCEL", "PUBLISH", "COUNTER", "REFRESH", "ADD", "DECLINECOUNTER"]

export function normalizedMethod(value?: any): any {
  var text: any = String(value || "").toUpperCase().trim()
  return METHODS.indexOf(text) >= 0 ? text : ""
}

// The MIME part carrying the invitation, if the message has one.
//
// Preferred in the order that gets a usable one: a part that came with its own
// octets first, because the whole invitation is already here. A part that came
// as an id is the fallback, and not a rare one — Gmail withholds the octets of
// every part the sender named, and Google Calendar names both of the two it
// sends, so on Gmail this is how a Google invitation always arrives.
export function calendarPart(payload?: any): any {
  var carried: any = null
  var promised: any = null

  function walk(part?: any, depth?: any): any {
    if (!part || depth > 12) return
    var mimeType: any = String(part.mimeType || "").split(";")[0].trim().toLowerCase()
    var filename: any = String(part.filename || "")
    var isCalendar: any = mimeType === "text/calendar" || mimeType === "application/ics"
      || (mimeType === "application/octet-stream" && /\.ics$/i.test(filename))
    var data: any = part.body && part.body.data ? String(part.body.data) : ""
    var attachmentId: any = part.body && part.body.attachmentId
      ? String(part.body.attachmentId) : ""
    // Measured before it is decoded, not after. This runs on the thread that
    // draws the whole desktop, and a part that would be refused for its size
    // anyway should not be turned into five megabytes of string first.
    var size: any = Math.max(Math.floor(Number(part.body && part.body.size) || 0),
      Math.floor(data.length * 3 / 4))
    if (isCalendar && size <= MAX_ICS_BYTES) {
      if (data !== "") {
        if (carried === null) carried = part
      } else if (attachmentId !== "" && promised === null) promised = part
    }
    var children: any = Array.isArray(part.parts) ? part.parts : []
    for (var i: any = 0; i < children.length; i++) walk(children[i], depth + 1)
  }

  walk(payload, 0)
  return carried !== null ? carried : promised
}

// The Content-Type of the part states the method too, and it is the one a
// server that rewrote the body may have kept. The property inside the file
// wins, because it is the one the organiser's calendar wrote.
export function partMethod(part?: any): any {
  if (!part) return ""
  var declared: any = Mail.contentTypeParam(String(part.mimeType || ""), "method")
  if (declared === "") {
    var headers: any = part && Array.isArray(part.headers) ? part.headers : []
    for (var i: any = 0; i < headers.length; i++) {
      if (String(headers[i].name || "").toLowerCase() !== "content-type") continue
      declared = Mail.contentTypeParam(headers[i].value, "method")
      if (declared !== "") break
    }
  }
  return normalizedMethod(declared)
}

// Everything the card draws and everything a reply needs, out of one parse.
export function invitationFrom(text?: any, fallbackMethod?: any): any {
  var calendar: any = parse(text)
  if (!calendar || calendar.name !== "VCALENDAR") return null
  var event: any = childNamed(calendar, "VEVENT")
  if (!event) return null

  return eventFromComponent(calendar, event, fallbackMethod)
}

// Calendar feeds may carry more than one VEVENT. Keep their conversion on the
// same path as invitations so a time zone or all-day event cannot mean one
// thing in mail and another thing in the calendar view.
export function eventsFrom(text?: any, fallbackMethod?: any): any {
  var calendar: any = parse(text)
  if (!calendar || calendar.name !== "VCALENDAR") return []
  var components: any = childrenNamed(calendar, "VEVENT")
  var events: any = []
  for (var i: any = 0; i < components.length; i++) {
    var event: any = eventFromComponent(calendar, components[i], fallbackMethod)
    if (!event) continue
    // A skipped start can move past its end. Use the written span for
    // calendar layout only. Invitation import must reject the invalid pair.
    if (event.start?.tzid && event.end?.tzid === event.start.tzid && event.end.ms <= event.start.ms) {
      const written = naiveKey(dateFieldsFromLine(event.source.dtend)) - naiveKey(dateFieldsFromLine(event.source.dtstart))
      if (written > 0) event.end.ms = event.start.ms + written
    }
    events.push(event)
  }
  return events
}

export function eventFromComponent(calendar?: any, event?: any, fallbackMethod?: any): any {

  var uid: any = textOf(event, "UID")
  if (uid === "") return null

  var start: any = resolveTime(property(event, "DTSTART"), calendar)
  var end: any = resolveTime(property(event, "DTEND"), calendar)
  if (!end && start) {
    var span: any = parseDuration(textOf(event, "DURATION"))
    if (span > 0) end = { ms: start.ms + span, allDay: start.allDay, tzid: start.tzid, resolved: start.resolved }
  }

  var attendees: any = []
  var lines: any = properties(event, "ATTENDEE")
  for (var i: any = 0; i < lines.length; i++) {
    var attendee: any = calendarAddress(lines[i])
    if (attendee && attendee.email !== "") attendees.push(attendee)
  }

  var recurrence: any = property(event, "RRULE")
  var recurrenceId: any = resolveTime(property(event, "RECURRENCE-ID"), calendar)
  var excluded: any = []
  const excludedZones: Record<number, string> = {}
  var exclusionLines: any = properties(event, "EXDATE")
  for (var exclusionIndex: any = 0; exclusionIndex < exclusionLines.length; exclusionIndex++) {
    var values: any = String(exclusionLines[exclusionIndex].value || "").split(",")
    for (var valueIndex: any = 0; valueIndex < values.length; valueIndex++) {
      var excludedAt: any = resolveTime({
        name: "EXDATE", params: exclusionLines[exclusionIndex].params,
        value: values[valueIndex], raw: exclusionLines[exclusionIndex].raw
      }, calendar)
      if (!excludedAt) continue
      if (!excludedAt.resolved) excludedZones[excluded.length] = excludedAt.tzid
      excluded.push(excludedAt.ms)
    }
  }

  return {
    method: normalizedMethod(textOf(calendar, "METHOD")) || normalizedMethod(fallbackMethod),
    uid: uid,
    sequence: Math.max(0, Math.floor(Number(textOf(event, "SEQUENCE")) || 0)),
    summary: textOf(event, "SUMMARY"),
    description: textOf(event, "DESCRIPTION"),
    location: textOf(event, "LOCATION"),
    status: String(textOf(event, "STATUS")).toUpperCase(),
    organizer: calendarAddress(property(event, "ORGANIZER")),
    attendees: attendees,
    start: start,
    end: end,
    recurrence: recurrence ? describeRecurrence(recurrence.value) : "",
    recurrenceRule: recurrence ? String(recurrence.value || "") : "",
    recurrenceIdMs: recurrenceId ? recurrenceId.ms : 0,
    excludedMs: excluded,
    ...(recurrenceId && !recurrenceId.resolved ? { recurrenceIdZone: recurrenceId.tzid } : {}),
    ...(Object.keys(excludedZones).length ? { excludedZones } : {}),
    meetLink: conferenceLink(event),
    // Kept verbatim for the reply. A DTSTART rebuilt out of the moment this
    // parser settled on would answer a question the organiser did not ask; the
    // line that arrived is the one their server matches against.
    source: {
      dtstart: rawLine(event, "DTSTART"),
      dtend: rawLine(event, "DTEND"),
      duration: rawLine(event, "DURATION"),
      recurrenceId: rawLine(event, "RECURRENCE-ID"),
      timezones: timezoneBlocks(calendar)
    }
  }
}

export function rawLine(component?: any, name?: any): any {
  var found: any = property(component, name)
  return found ? String(found.raw || "") : ""
}

export function timezoneBlocks(calendar?: any): any {
  var zones: any = childrenNamed(calendar, "VTIMEZONE")
  var out: any = []
  for (var i: any = 0; i < zones.length; i++) {
    out.push(["BEGIN:VTIMEZONE"].concat(zones[i].lines, ["END:VTIMEZONE"]).join("\r\n"))
  }
  return out
}

// The first call the reader makes. Null when the message carried no
// invitation, which is almost every message — and null too when it carried one
// the server did not send the octets of, which `pendingPart` below is for.
export function fromPayload(payload?: any): any {
  return fromPart(calendarPart(payload))
}

export function fromPart(part?: any): any {
  if (!part) return null
  var text: any = Mail.decodePart(part)
  if (String(text || "").indexOf("BEGIN:VCALENDAR") < 0) return null
  return invitationFrom(text, partMethod(part))
}

// The part the reader has to ask for before there is anything to draw: a
// calendar part described but not sent. Null when the message either carried
// its invitation or carried none, so the second request is only ever made for
// a message that has an invitation in it.
export function pendingPart(payload?: any): any {
  var part: any = calendarPart(payload)
  if (!part) return null
  return part.body && part.body.data ? null : part
}

// The same part, now that the octets it named have arrived. Read through the
// part rather than on its own so the charset the sender declared still decides
// how the file is read — an invitation whose SUMMARY is not ASCII is the
// ordinary case, not the exotic one.
export function fromAttachment(part?: any, data?: any): any {
  if (!part) return null
  return fromPart({
    mimeType: part.mimeType,
    filename: part.filename,
    headers: part.headers,
    body: { data: String(data || "") }
  })
}

// ------------------------------------------------------------- formatting

export function clockOf(ms?: any, utc?: any, cycle: HourCycle | string = "h23"): any {
  // Unresolved zones carry wall components in UTC, not a local instant.
  return formatTime(new Date(ms), cycle, Boolean(utc))
}

export function dayOf(ms?: any, utc?: any): any {
  var at: any = new Date(ms)
  var day: any = utc ? at.getUTCDay() : at.getDay()
  var month: any = utc ? at.getUTCMonth() : at.getMonth()
  var date: any = utc ? at.getUTCDate() : at.getDate()
  var year: any = utc ? at.getUTCFullYear() : at.getFullYear()
  return Mail.WEEKDAYS[day] + ", " + Mail.MONTHS[month] + " " + date + ", " + year
}

export function sameDay(first?: any, second?: any, utc?: any): any {
  var left: any = new Date(first)
  var right: any = new Date(second)
  return (utc ? left.getUTCFullYear() : left.getFullYear())
      === (utc ? right.getUTCFullYear() : right.getFullYear())
    && (utc ? left.getUTCMonth() : left.getMonth())
      === (utc ? right.getUTCMonth() : right.getMonth())
    && (utc ? left.getUTCDate() : left.getDate())
      === (utc ? right.getUTCDate() : right.getDate())
}

// "Fri, Aug 21, 2026 · 14:00 – 15:00", and the honest variants of it: an
// all-day event has no clock to show, a meeting that runs past midnight names
// the second day, and one whose zone could not be resolved says which zone the
// clock belongs to instead of pretending it is this one.
export function formatWhen(invite?: any, cycle: HourCycle | string = "h23"): any {
  var start: any = invite && invite.start ? invite.start : null
  if (!start) return ""
  var end: any = invite && invite.end ? invite.end : null
  var unresolved: any = !start.resolved && start.tzid !== ""

  if (start.allDay) {
    // An all-day DTEND is the first day *after* the event, so a one-day
    // meeting shown from its raw end date reads as two.
    if (end && end.ms - start.ms > 86400000) {
      return dayOf(start.ms) + " – " + dayOf(end.ms - 86400000)
    }
    return dayOf(start.ms) + " · all day"
  }

  var text: any = dayOf(start.ms, unresolved) + " · " + clockOf(start.ms, unresolved, cycle)
  if (end && end.ms > start.ms) {
    text += sameDay(start.ms, end.ms, unresolved)
      ? " – " + clockOf(end.ms, unresolved, cycle)
      : " – " + dayOf(end.ms, unresolved) + " " + clockOf(end.ms, unresolved, cycle)
  }
  if (unresolved) text += " (" + start.tzid + ")"
  return text
}

// How long it runs, for the line under the date. Left empty rather than shown
// as "0 minutes" when the invitation gave no end and no duration.
export function formatDuration(invite?: any): any {
  var start: any = invite && invite.start ? invite.start : null
  var end: any = invite && invite.end ? invite.end : null
  if (!start || !end) return ""
  var minutes: any = Math.round((end.ms - start.ms) / 60000)
  if (minutes <= 0) return ""
  if (start.allDay) {
    var days: any = Math.round(minutes / 1440)
    return days <= 1 ? "" : days + " days"
  }
  if (minutes < 60) return minutes + " min"
  var hours: any = Math.floor(minutes / 60)
  var rest: any = minutes % 60
  var text: any = hours + (hours === 1 ? " hour" : " hours")
  return rest === 0 ? text : text + " " + rest + " min"
}

// Who is coming, as a count rather than a list the card has no room for.
export function attendeeSummary(invite?: any): any {
  var list: any = invite && Array.isArray(invite.attendees) ? invite.attendees : []
  if (list.length === 0) return ""
  var yes: any = 0
  var no: any = 0
  var maybe: any = 0
  var awaiting: any = 0
  for (var i: any = 0; i < list.length; i++) {
    if (list[i].partstat === "ACCEPTED") yes++
    else if (list[i].partstat === "DECLINED") no++
    else if (list[i].partstat === "TENTATIVE") maybe++
    else awaiting++
  }
  var pieces: any = []
  if (yes > 0) pieces.push(yes + " yes")
  if (maybe > 0) pieces.push(maybe + " maybe")
  if (no > 0) pieces.push(no + " no")
  if (awaiting > 0) pieces.push(awaiting + " awaiting")
  var count: any = list.length + (list.length === 1 ? " guest" : " guests")
  return count + (pieces.length > 0 ? " · " + pieces.join(", ") : "")
}

// What this card is, in the two words above the meeting's name. A cancellation
// and an update are the two the reader most needs to be told apart from a
// first invitation, because both arrive looking exactly like one.
export function headline(invite?: any): any {
  if (!invite) return ""
  if (invite.method === "CANCEL" || String(invite.status || "") === "CANCELLED")
    return "Cancelled event"
  if (invite.method === "REPLY") return "Reply to an invitation"
  if (invite.method === "COUNTER") return "Proposed new time"
  if (invite.method === "REQUEST")
    return invite.sequence > 0 ? "Updated invitation" : "Invitation"
  return "Event"
}

// One guest's answer, in the same word the buttons use. "Awaiting" rather than
// an empty cell: not having answered is a state, and a blank reads as missing
// data about them.
export function partstatLabel(partstat?: any): any {
  var value: any = String(partstat || "").toUpperCase()
  if (value === "ACCEPTED") return "Yes"
  if (value === "DECLINED") return "No"
  if (value === "TENTATIVE") return "Maybe"
  if (value === "DELEGATED") return "Delegated"
  return "Awaiting"
}

// ------------------------------------------------------------------- reply

export var PARTSTATS: any = {
  accepted: "ACCEPTED",
  declined: "DECLINED",
  tentative: "TENTATIVE"
}

export var REPLY_WORDS: any = {
  accepted: "Accepted",
  declined: "Declined",
  tentative: "Tentative"
}

// The account being answered for, given either as its address or as the object
// the panel carries. Written out rather than folded into one expression: the
// obvious "me.email or me" shorthand is correct until me.email is the empty
// string — an account whose profile has not loaded — and then it is the object
// itself, which stringifies into the ATTENDEE line as "[object Object]".
export function addressOf(me?: any): any {
  if (!me) return ""
  if (typeof me === "string") return me.trim()
  return String(me.email || "").trim()
}

export function displayNameOf(me?: any): any {
  if (!me || typeof me === "string") return ""
  return String(me.name || "").trim()
}

export function normalizedResponse(value?: any): any {
  var text: any = String(value || "").toLowerCase().trim()
  return PARTSTATS[text] ? text : ""
}

// RFC 5545 folds at 75 octets. Folded on characters here, at 72, which is
// short enough that the multi-byte ones this counts as single cannot push a
// line past the limit.
export function foldIcsLine(line?: any): any {
  var text: any = String(line || "")
  if (text.length <= 72) return text
  var out: any = text.substring(0, 72)
  var rest: any = text.substring(72)
  while (rest.length > 71) {
    out += "\r\n " + rest.substring(0, 71)
    rest = rest.substring(71)
  }
  return rest === "" ? out : out + "\r\n " + rest
}

export function icsTimestamp(ms?: any): any {
  var at: any = new Date(Number(ms) || 0)
  return String(at.getUTCFullYear())
    + twoDigits(at.getUTCMonth() + 1) + twoDigits(at.getUTCDate()) + "T"
    + twoDigits(at.getUTCHours()) + twoDigits(at.getUTCMinutes())
    + twoDigits(at.getUTCSeconds()) + "Z"
}

// The RFC 5546 answer to an invitation: the same UID and SEQUENCE, one
// ATTENDEE line — this account's — and nobody else's, because a reply speaks
// only for the person sending it.
export function buildReply(invite?: any, me?: any, response?: any, nowMs?: any): any {
  var answer: any = normalizedResponse(response)
  if (!invite || answer === "") return ""
  var address: any = addressOf(me)
  if (address === "") return ""
  var name: any = displayNameOf(me)

  var lines: any = ["BEGIN:VCALENDAR", "PRODID:-//Omamail//Omamail//EN", "VERSION:2.0", "METHOD:REPLY"]

  var zones: any = invite.source && Array.isArray(invite.source.timezones) ? invite.source.timezones : []
  for (var z: any = 0; z < zones.length; z++) lines = lines.concat(zones[z].split("\r\n"))

  lines.push("BEGIN:VEVENT")
  lines.push("UID:" + escapeText(invite.uid))
  lines.push("SEQUENCE:" + Math.max(0, Math.floor(Number(invite.sequence) || 0)))
  lines.push("DTSTAMP:" + icsTimestamp(nowMs === undefined ? Date.now() : nowMs))
  if (invite.organizer && invite.organizer.email !== "")
    lines.push("ORGANIZER:mailto:" + invite.organizer.email)
  lines.push("ATTENDEE;PARTSTAT=" + PARTSTATS[answer]
    + (name !== "" ? ";CN=" + quoteParam(name) : "")
    + ":mailto:" + address)
  if (invite.summary !== "") lines.push("SUMMARY:" + escapeText(invite.summary))

  var source: any = invite.source || {}
  if (source.recurrenceId) lines.push(source.recurrenceId)
  if (source.dtstart) lines.push(source.dtstart)
  if (source.dtend) lines.push(source.dtend)
  else if (source.duration) lines.push(source.duration)

  lines.push("REQUEST-STATUS:2.0;Success")
  lines.push("END:VEVENT")
  lines.push("END:VCALENDAR")

  var folded: any = []
  for (var i: any = 0; i < lines.length; i++) {
    if (String(lines[i] || "").trim() !== "") folded.push(foldIcsLine(lines[i]))
  }
  return folded.join("\r\n") + "\r\n"
}

// A parameter value may not carry a quote, a colon or a semicolon unquoted,
// and there is no escape for a quote inside one — so a display name holding
// one loses it rather than ending the value early.
export function quoteParam(value?: any): any {
  return "\"" + String(value || "").replace(/["\r\n]/g, "") + "\""
}

// Who the answer goes to. The organiser, and nobody else: a reply copied to
// every attendee is how one accepted meeting becomes forty mails.
export function replyRecipient(invite?: any): any {
  return invite && invite.organizer ? String(invite.organizer.email || "") : ""
}

export function replySubject(invite?: any, response?: any): any {
  var answer: any = normalizedResponse(response)
  if (answer === "") return ""
  var summary: any = String(invite && invite.summary ? invite.summary : "").trim()
  return REPLY_WORDS[answer] + ": " + (summary !== "" ? summary : "(no subject)")
}

// The text part beside the calendar one. A calendar reads the attachment; a
// person reading the reply in a client that does not gets a sentence.
export function replyBody(invite?: any, me?: any, response?: any): any {
  var answer: any = normalizedResponse(response)
  if (answer === "") return ""
  var who: any = displayNameOf(me)
  if (who === "") who = addressOf(me)
  var word: any = answer === "accepted" ? "accepted" : (answer === "declined" ? "declined" : "tentatively accepted")
  return who + " has " + word + " this invitation."
}

// Everything `send` needs for one RSVP, or null when this invitation cannot be
// answered — no organiser to answer, or not a request in the first place.
export function replyFields(invite?: any, me?: any, response?: any, nowMs?: any): any {
  var answer: any = normalizedResponse(response)
  if (!invite || answer === "") return null
  var to: any = replyRecipient(invite)
  if (to === "") return null
  var calendar: any = buildReply(invite, me, answer, nowMs)
  if (calendar === "") return null
  return {
    to: to,
    subject: replySubject(invite, answer),
    body: replyBody(invite, me, answer),
    calendar: { method: "REPLY", text: calendar }
  }
}

// The same invitation with this account's answer written into it.
//
// Needed because the answer is not in the file: the `text/calendar` part is
// the organiser's document and an RSVP does not rewrite it, so a message
// reopened tomorrow would show its buttons unanswered — after the answer had
// been sent, and had worked. This is what goes back into the body cache.
//
// An address with no ATTENDEE line of its own gets one. That is the forwarded
// invitation, where a reply is still the right thing to have sent and the file
// is still the wrong place to learn it from.
export function withResponse(invite?: any, address?: any, response?: any): any {
  var answer: any = normalizedResponse(response)
  if (!invite || answer === "") return invite
  var wanted: any = String(address || "").trim()
  if (wanted === "") return invite

  var list: any = Array.isArray(invite.attendees) ? invite.attendees : []
  var updated: any = []
  var found: any = false
  for (var i: any = 0; i < list.length; i++) {
    if (!sameAddress(list[i].email, wanted)) {
      updated.push(list[i])
      continue
    }
    found = true
    updated.push({
      name: list[i].name, email: list[i].email,
      partstat: PARTSTATS[answer], role: list[i].role,
      optional: list[i].optional, resource: list[i].resource
    })
  }
  if (!found) {
    updated.push({
      name: wanted, email: wanted, partstat: PARTSTATS[answer],
      role: "REQ-PARTICIPANT", optional: false, resource: false
    })
  }

  // A shallow copy with one field replaced. Rebuilt field by field rather than
  // mutated, because the object handed in is the one the card is bound to and
  // a QML binding does not notice a property of an object changing under it.
  var copy: any = {}
  for (var key in invite) copy[key] = invite[key]
  copy.attendees = updated
  return copy
}

// Whether the panel may draw the buttons at all. A cancellation and a reply
// somebody else sent are both invitations worth showing and neither is one to
// answer, and an organiser cannot RSVP to their own meeting.
export function canRespond(invite?: any, address?: any): any {
  if (!invite || invite.method !== "REQUEST") return false
  if (String(invite.status || "") === "CANCELLED") return false
  if (replyRecipient(invite) === "") return false
  return !sameAddress(replyRecipient(invite), address)
}
