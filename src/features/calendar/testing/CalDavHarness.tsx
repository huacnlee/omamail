import { useMemoryCalendarConfig } from "../controller";
import { mountCalendar } from "./mountCalendar";

useMemoryCalendarConfig(JSON.stringify({ sources: [
  { id: "work", kind: "caldav", name: "Work", url: "https://dav.example.org/work/", username: "jane" },
] }));
mountCalendar();
