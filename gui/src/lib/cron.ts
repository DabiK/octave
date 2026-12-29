// Une expression cron, et la phrase simple qui dit la même chose. Une expression que ces choix ne savent pas dire reste telle quelle.
import { Cron } from "croner";

export type Rhythm =
  | { every: "hours"; step: number; minute: number }
  | { every: "day"; time: string }
  | { every: "weekdays"; time: string }
  /** 0 pour dimanche. */
  | { every: "week"; days: number[]; time: string }
  | { every: "month"; day: number; time: string };

export const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const STEPS = [1, 2, 3, 4, 6, 8, 12];

const whole = (text: string, min: number, max: number) => /^\d{1,2}$/.test(text) && Number(text) >= min && Number(text) <= max ? Number(text) : undefined;
const two = (value: number) => String(value).padStart(2, "0");

export function readCron(expression: string): Rhythm | undefined {
  const fields = expression.trim().split(/\s+/), [m, h, date, month, weekday] = fields;
  const minute = whole(m ?? "", 0, 59);
  if (fields.length !== 5 || minute === undefined || month !== "*") return undefined;
  const step = h === "*" ? 1 : /^\*\/(\d+)$/.exec(h!)?.[1], everyDay = date === "*" && weekday === "*";
  if (step !== undefined) return everyDay && STEPS.includes(Number(step)) ? { every: "hours", step: Number(step), minute } : undefined;
  const hour = whole(h!, 0, 23);
  if (hour === undefined) return undefined;
  const time = `${two(hour)}:${two(minute)}`;
  if (everyDay) return { every: "day", time };
  if (date === "*") {
    if (weekday === "1-5") return { every: "weekdays", time };
    const days = weekday!.split(",").map(item => whole(item, 0, 7));
    return days.every(item => item !== undefined) ? { every: "week", days: [...new Set(days.map(item => item! % 7))].sort(), time } : undefined;
  }
  const on = whole(date!, 1, 31);
  return weekday === "*" && on ? { every: "month", day: on, time } : undefined;
}

export function writeCron(rhythm: Rhythm): string {
  if (rhythm.every === "hours") return `${rhythm.minute} ${rhythm.step === 1 ? "*" : `*/${rhythm.step}`} * * *`;
  const [hour, minute] = rhythm.time.split(":").map(Number), at = `${minute} ${hour}`;
  if (rhythm.every === "month") return `${at} ${rhythm.day} * *`;
  return `${at} * * ${rhythm.every === "week" ? rhythm.days.join(",") : rhythm.every === "day" ? "*" : "1-5"}`;
}

const list = (words: string[]) => words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
export function sayCron(expression: string): string {
  const rhythm = readCron(expression);
  if (!rhythm) return `On the schedule ${expression}`;
  switch (rhythm.every) {
    case "hours": return `Every ${rhythm.step === 1 ? "hour" : `${rhythm.step} hours`}${rhythm.minute ? ` at minute ${rhythm.minute}` : ""}`;
    case "day": return `Every day at ${rhythm.time}`;
    case "weekdays": return `Every weekday at ${rhythm.time}`;
    case "week": return `Every ${list(rhythm.days.map(day => DAYS[day]!))} at ${rhythm.time}`;
    case "month": return `Every month on day ${rhythm.day} at ${rhythm.time}`;
  }
}

/** Les prochains passages, calculés comme le service (src/schedules.ts), ou pourquoi l'expression est refusée. */
export function nextRuns(expression: string, timezone: string, count: number, from = new Date()): { runs: Date[] } | { error: string } {
  try {
    const runs = new Cron(expression.trim(), { timezone, mode: "5-part", fixedTimeRule: "no-wildcard", paused: true }).nextRuns(count, from);
    return runs.length ? { runs } : { error: "This expression never matches a date." };
  } catch (cause) { return { error: `Invalid expression. ${cause instanceof Error ? cause.message.replace(/^CronPattern: /, "") : ""}`.trim() }; }
}
