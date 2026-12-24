// =============================================================================
// SYNWAVE - src/noticeText.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The words of a notice that a person reads, in eight languages. A notice says
// the unit, the alarm, its severity and its times: no reading and no address.
import { FAULT_SPECS } from "./catalog.ts";
import type { Language } from "./noticeConfig.ts";

export type Kind = "raised" | "cleared" | "escalated" | "test";

export interface NoticeBody {
  kind: Kind;
  event_id: string;
  alarm_id?: string;
  code?: string;
  severity: string;
  started_at?: string;
  at: string;
  /** Everything this server reads comes from the simulator. */
  simulated: true;
  /** Notices that were dropped since the last one that arrived. */
  omitted?: number;
}

interface Words {
  raised: string;
  cleared: string;
  escalated: string;
  test: string;
  simulated: string;
  code: string;
  severity: string;
  since: string;
  time: string;
  omitted: string;
}

const WORDS: Record<Language, Words> = {
  en: { raised: "Alarm", cleared: "Alarm ended", escalated: "Alarm not acknowledged", test: "Test notice", simulated: "simulated", code: "Code", severity: "Severity", since: "Since", time: "Time", omitted: "Notices omitted" },
  es: { raised: "Alarma", cleared: "Alarma terminada", escalated: "Alarma sin reconocer", test: "Aviso de prueba", simulated: "simulado", code: "Código", severity: "Gravedad", since: "Desde", time: "Hora", omitted: "Avisos omitidos" },
  de: { raised: "Alarm", cleared: "Alarm beendet", escalated: "Alarm nicht quittiert", test: "Testmeldung", simulated: "simuliert", code: "Code", severity: "Schweregrad", since: "Seit", time: "Zeit", omitted: "Ausgelassene Meldungen" },
  fr: { raised: "Alarme", cleared: "Alarme terminée", escalated: "Alarme non acquittée", test: "Avis d'essai", simulated: "simulé", code: "Code", severity: "Gravité", since: "Depuis", time: "Heure", omitted: "Avis omis" },
  it: { raised: "Allarme", cleared: "Allarme terminato", escalated: "Allarme non riconosciuto", test: "Avviso di prova", simulated: "simulato", code: "Codice", severity: "Gravità", since: "Dalle", time: "Ora", omitted: "Avvisi omessi" },
  ja: { raised: "アラーム", cleared: "アラーム解除", escalated: "未確認のアラーム", test: "テスト通知", simulated: "模擬", code: "コード", severity: "重大度", since: "発生時刻", time: "時刻", omitted: "省略された通知" },
  zh: { raised: "告警", cleared: "告警结束", escalated: "告警未确认", test: "测试通知", simulated: "模拟", code: "代码", severity: "严重程度", since: "开始时间", time: "时间", omitted: "省略的通知" },
  pt: { raised: "Alarme", cleared: "Alarme terminado", escalated: "Alarme por reconhecer", test: "Aviso de teste", simulated: "simulado", code: "Código", severity: "Gravidade", since: "Desde", time: "Hora", omitted: "Avisos omitidos" },
};

export function textOf(body: NoticeBody, unit: string, language: Language): { subject: string; text: string } {
  const words = WORDS[language];
  const what = body.code === undefined ? "" : `: ${FAULT_SPECS.get(body.code)?.names?.[language] ?? body.code} (${body.severity})`;
  const subject = `[${unit}] ${words[body.kind]}${what} [${words.simulated}]`;
  const lines = [subject];
  if (body.code !== undefined) lines.push(`${words.code}: ${body.code}`, `${words.severity}: ${body.severity}`);
  if (body.started_at !== undefined) lines.push(`${words.since}: ${body.started_at}`);
  lines.push(`${words.time}: ${body.at}`);
  if (body.omitted !== undefined) lines.push(`${words.omitted}: ${body.omitted}`);
  return { subject, text: lines.join("\n") };
}
