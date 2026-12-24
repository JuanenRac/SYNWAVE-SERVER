// =============================================================================
// SYNWAVE - src/rdsPlaceholders.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The placeholders of the texts of RDS: station, clock and calendar, frequency.
import { localText } from "./programme/time.ts";

/** The languages whose day and month names RDS can carry. */
export const STATION_LANGUAGES = ["en", "es", "de", "fr", "it", "pt"] as const;
export type StationLanguage = (typeof STATION_LANGUAGES)[number];

const words = (text: string) => text.split(" ");
/** Days from Sunday, their short forms and the months, without accents. */
const NAMES: Record<StationLanguage, [string[], string[], string[]]> = {
  en: [words("SUNDAY MONDAY TUESDAY WEDNESDAY THURSDAY FRIDAY SATURDAY"), words("SUN MON TUE WED THU FRI SAT"), words("JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC")],
  es: [words("DOMINGO LUNES MARTES MIERCOLES JUEVES VIERNES SABADO"), words("DOM LUN MAR MIE JUE VIE SAB"), words("ENE FEB MAR ABR MAY JUN JUL AGO SEP OCT NOV DIC")],
  de: [words("SONNTAG MONTAG DIENSTAG MITTWOCH DONNERSTAG FREITAG SAMSTAG"), words("SO MO DI MI DO FR SA"), words("JAN FEB MRZ APR MAI JUN JUL AUG SEP OKT NOV DEZ")],
  fr: [words("DIMANCHE LUNDI MARDI MERCREDI JEUDI VENDREDI SAMEDI"), words("DIM LUN MAR MER JEU VEN SAM"), words("JAN FEV MAR AVR MAI JUN JUL AOU SEP OCT NOV DEC")],
  it: [words("DOMENICA LUNEDI MARTEDI MERCOLEDI GIOVEDI VENERDI SABATO"), words("DOM LUN MAR MER GIO VEN SAB"), words("GEN FEB MAR APR MAG GIU LUG AGO SET OTT NOV DIC")],
  pt: [words("DOMINGO SEGUNDA TERCA QUARTA QUINTA SEXTA SABADO"), words("DOM SEG TER QUA QUI SEX SAB"), words("JAN FEV MAR ABR MAI JUN JUL AGO SET OUT NOV DEZ")],
};

/** What the placeholders stand for. */
export interface When {
  station: string;
  timeZone: string;
  instant: number;
  language: StationLanguage;
  /** false while the clock cannot be trusted: nothing of date or time is shown then. */
  synced: boolean;
  /** The FM frequency in MHz; null when it is not known. */
  frequency: number | null;
  /** The data sources to use; empty for all of them. */
  sources?: string[];
}

const CLOCKED = /\{(date|time|weekday|wd|day_month)\}/;
const TUNED = /\{(freq|freq_fm|freqfm|fm_freq|freq_mhz)\}/;

/**
 * {station}; {time}, {date} (day-month), {weekday}, {wd} (short) and {day_month}; the frequency as {freq}, {freq_fm},
 * {freqfm}, {fm_freq} and {freq_mhz}, with a decimal comma outside English. Any other text between braces stays as
 * written. null when the text needs a clock that is not synchronised or a frequency that is not known.
 */
export function fillPlaceholders(text: string, when: When): string | null {
  if (!text.includes("{")) return text;
  if ((!when.synced && CLOCKED.test(text)) || (when.frequency === null && TUNED.test(text))) return null;
  const local = localText(when.timeZone, when.instant);
  const [days, short, months] = NAMES[when.language];
  const day = new Date(`${local.slice(0, 10)}T00:00:00Z`).getUTCDay();
  const freq = when.frequency === null ? "" : when.frequency.toFixed(1).replace(".", when.language === "en" ? "." : ",");
  const known: Record<string, string> = {
    station: when.station, time: local.slice(11), date: `${local.slice(8, 10)}-${local.slice(5, 7)}`, weekday: days[day] as string,
    wd: short[day] as string, day_month: `${Number(local.slice(8, 10))} ${months[Number(local.slice(5, 7)) - 1]}`,
    freq, freq_fm: `${freq} FM`, freqfm: `${freq}FM`, fm_freq: `FM ${freq}`, freq_mhz: `${freq}MHZ`,
  };
  return text.replace(/\{(station|time|date|weekday|wd|day_month|freq|freq_fm|freqfm|fm_freq|freq_mhz)\}/g, (_, name: string) => known[name] as string);
}
