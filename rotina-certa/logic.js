/* Regras do aplicativo sem dependência de tela: datas, recorrência, edição de séries e leitura de voz.
   Testadas por scripts/test-logic.mjs. */
const NO_REPEAT = "Não repetir";
const REPEAT_PRESETS = [NO_REPEAT, "Todos os dias", "Dias úteis", "Semanalmente", "Mensalmente", "Anualmente"];
const WEEK_DAYS = ["Seg", "Ter", "Qua", "Qui", "Sex", "Sáb", "Dom"];

function localDateString(date = new Date()) {
  return date.getFullYear() + "-" + String(date.getMonth() + 1).padStart(2, "0") + "-" + String(date.getDate()).padStart(2, "0");
}
function localTimeString(date = new Date()) {
  return String(date.getHours()).padStart(2, "0") + ":" + String(date.getMinutes()).padStart(2, "0");
}
function shiftDateByDays(value, days) {
  const d = new Date(value + "T12:00:00");
  d.setDate(d.getDate() + days);
  return localDateString(d);
}
function isTaskOverdue(t, now = new Date()) {
  if (t.done || !t.date) return false;
  const today = localDateString(now);
  return t.date < today || (t.date === today && !!t.time && t.time < localTimeString(now));
}
function hasRepeat(task) {
  return String(task?.repeat || NO_REPEAT).trim() !== NO_REPEAT;
}

function nextTaskOccurrenceDate(repeat, currentDate, anchorDate = currentDate) {
  const value = String(repeat || "").trim();
  if (!value || value === "Não repetir") return null;
  const [year, month, day] = String(currentDate).split("-").map(Number);
  if (!year || !month || !day) return null;
  const base = new Date(year, month - 1, day, 12, 0, 0),
    [anchorYear, anchorMonth, anchorDay] = String(anchorDate || currentDate)
      .split("-")
      .map(Number),
    addMonthsClamped = (date, n, wanted = day) => {
      const d = new Date(date);
      d.setDate(1);
      d.setMonth(d.getMonth() + n);
      const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
      d.setDate(Math.min(wanted, last));
      return d;
    },
    addYearsClamped = (date, n) => {
      const d = new Date(date);
      d.setDate(1);
      d.setFullYear(d.getFullYear() + n);
      d.setMonth((anchorMonth || month) - 1);
      const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
      d.setDate(Math.min(anchorDay || day, last));
      return d;
    };
  let next = null;
  if (value === "Todos os dias") {
    next = new Date(base);
    next.setDate(next.getDate() + 1);
  } else if (value === "Dias úteis") {
    next = new Date(base);
    do {
      next.setDate(next.getDate() + 1);
    } while (next.getDay() === 0 || next.getDay() === 6);
  } else if (value === "Semanalmente") {
    next = new Date(base);
    next.setDate(next.getDate() + 7);
  } else if (value === "Mensalmente") next = addMonthsClamped(base, 1, anchorDay || day);
  else if (value === "Anualmente") next = addYearsClamped(base, 1);
  else {
    const m = value.match(/^A cada\s+(\d+)\s+(dia\(s\)|semana\(s\)|mês\(es\)|ano\(s\))/i);
    if (!m) return null;
    const interval = Math.max(1, Math.min(365, Number(m[1]) || 1)),
      unit = m[2].toLowerCase();
    if (unit.startsWith("dia")) {
      next = new Date(base);
      next.setDate(next.getDate() + interval);
    } else if (unit.startsWith("mês")) next = addMonthsClamped(base, interval, anchorDay || day);
    else if (unit.startsWith("ano")) next = addYearsClamped(base, interval);
    else {
      const names = { dom: 0, seg: 1, ter: 2, qua: 3, qui: 4, sex: 5, sáb: 6, sab: 6 };
      const selected = (value.split(":")[1] || "")
        .split(",")
        .map((x) => x.trim().toLowerCase())
        .map((x) => Object.entries(names).find(([k]) => x.startsWith(k))?.[1])
        .filter((x) => x !== undefined);
      if (!selected.length) {
        next = new Date(base);
        next.setDate(next.getDate() + interval * 7);
      } else {
        const mondayOffset = (base.getDay() + 6) % 7,
          anchor = new Date(base);
        anchor.setDate(anchor.getDate() - mondayOffset);
        for (let i = 1; i <= interval * 7 + 7; i++) {
          const candidate = new Date(base);
          candidate.setDate(candidate.getDate() + i);
          const candidateMonday = new Date(candidate);
          candidateMonday.setDate(candidateMonday.getDate() - ((candidate.getDay() + 6) % 7));
          const weeks = Math.round((candidateMonday - anchor) / 604800000);
          if (weeks % interval === 0 && selected.includes(candidate.getDay())) {
            next = candidate;
            break;
          }
        }
      }
    }
  }
  if (!next) return null;
  const iso =
    next.getFullYear() + "-" + String(next.getMonth() + 1).padStart(2, "0") + "-" + String(next.getDate()).padStart(2, "0");
  const until = value.match(/até\s+(\d{4}-\d{2}-\d{2})/i)?.[1];
  if (until && iso > until) return null;
  return iso;
}

/* Primeira ocorrência que ainda não passou. Evita que concluir uma tarefa diária
   esquecida há uma semana gere outra tarefa que já nasce atrasada. */
function nextUpcomingDate(task, now = new Date()) {
  const anchor = task.recurrenceAnchorDate || task.date;
  let date = task.nextOccurrenceDateOverride || nextTaskOccurrenceDate(task.repeat, task.date, anchor);
  const time = task.seriesTemplate?.time ?? task.time;
  for (let i = 0; date && i < 20000 && isTaskOverdue({ date, time }, now); i++) {
    date = nextTaskOccurrenceDate(task.repeat, date, anchor);
  }
  return date;
}
/* Tarefa recorrente esquecida: continua atrasada até chegar a próxima vez dela, e aí passa para essa data.
   resumed (volta das férias): vai direto para a próxima data que ainda não passou.
   Não conta como feita. Devolve true se mudou a data. */
function rollForward(task, now = new Date(), resumed = false) {
  if (!hasRepeat(task) || !isTaskOverdue(task, now)) return false;
  const today = localDateString(now),
    anchor = task.recurrenceAnchorDate || task.date;
  let target = null;
  if (resumed) target = nextUpcomingDate(task, now);
  else {
    let date = task.nextOccurrenceDateOverride || nextTaskOccurrenceDate(task.repeat, task.date, anchor);
    for (let i = 0; date && date <= today && i < 20000; i++) {
      if (date > task.date) target = date;
      date = nextTaskOccurrenceDate(task.repeat, date, anchor);
    }
  }
  if (!target) return false;
  // Uma edição feita só naquela data não vale para a próxima.
  Object.assign(task, task.seriesTemplate || {}, { date: target, recurrenceAnchorDate: anchor, nextOccurrenceDateOverride: null, seriesTemplate: null });
  return true;
}
function repeatCountLimit(repeat) {
  const m = String(repeat || "").match(/por\s+(\d+)\s+ocorrências/i);
  return m ? Number(m[1]) : null;
}
function createNextTaskOccurrence(tasks, task, now = new Date()) {
  if (!hasRepeat(task)) return null;
  const count = (Number(task.occurrencesDone) || 0) + 1;
  task.occurrencesDone = count;
  const limit = repeatCountLimit(task.repeat);
  if (limit && count >= limit) return null;
  const date = nextUpcomingDate(task, now);
  if (!date) return null;
  // Mesmo nome em todo aparelho: concluir a tarefa em dois lugares não cria duas próximas.
  let id = (task.seriesId || task.id) + "@" + date;
  const same = tasks.find((x) => String(x.id) === id);
  if (same && !same.done && same !== task) return (task.generatedNextId = id), same;
  if (same) id += "-" + Date.now().toString(36);
  const next = {
    ...task,
    ...(task.seriesTemplate || {}),
    id,
    date,
    done: false,
    completedAt: null,
    seriesId: task.seriesId || task.id,
    recurrenceAnchorDate: task.recurrenceAnchorDate || task.date,
    occurrencesDone: count,
    generatedFromId: task.id,
    generatedNextId: null,
    nextOccurrenceDateOverride: null,
    seriesTemplate: null,
    editedAfterGeneration: false,
  };
  task.generatedNextId = id;
  tasks.push(next);
  return next;
}
function completeTaskOccurrence(tasks, task, now = new Date()) {
  task.done = true;
  task.completedAt = now.toISOString();
  return createNextTaskOccurrence(tasks, task, now);
}
function undoTaskCompletion(tasks, task) {
  const next = task.generatedNextId && tasks.find((x) => String(x.id) === String(task.generatedNextId));
  if (next && !next.done && !next.editedAfterGeneration) tasks.splice(tasks.indexOf(next), 1);
  task.done = false;
  task.completedAt = null;
  task.generatedNextId = null;
  task.occurrencesDone = Math.max(0, (Number(task.occurrencesDone) || 0) - 1);
}
function removeTask(tasks, task) {
  const i = tasks.indexOf(task);
  if (i >= 0) tasks.splice(i, 1);
}
function skipTaskOccurrence(tasks, task, now = new Date()) {
  const previous = tasks.find((x) => x.generatedNextId && String(x.generatedNextId) === String(task.id));
  const next = createNextTaskOccurrence(tasks, task, now);
  if (previous) previous.generatedNextId = next?.id || null;
  removeTask(tasks, task);
}
function endTaskSeries(tasks, task) {
  const sid = task.seriesId || task.id;
  for (let i = tasks.length - 1; i >= 0; i--) if ((tasks[i].seriesId || tasks[i].id) === sid && !tasks[i].done) tasks.splice(i, 1);
}
/* scope "occurrence": altera só esta data. scope "series": altera esta e as próximas, inclusive a regra de repetição. */
function applyTaskEdit(tasks, task, data, scope) {
  const oldRepeat = task.repeat || NO_REPEAT;
  if (scope === "occurrence" && hasRepeat(task)) {
    const { name, sessionId, routineId, routine, time, notification, advance, note } = task;
    if (!task.seriesTemplate) task.seriesTemplate = { name, sessionId, routineId, routine, time, notification, advance, note };
    if (task.date !== data.date && !task.nextOccurrenceDateOverride) {
      task.nextOccurrenceDateOverride = nextTaskOccurrenceDate(oldRepeat, task.date, task.recurrenceAnchorDate || task.date);
      task.recurrenceAnchorDate = task.recurrenceAnchorDate || task.date;
    }
    Object.assign(task, data, { repeat: oldRepeat, editedAfterGeneration: !!task.generatedFromId });
    return;
  }
  const dateOrRuleChanged = task.date !== data.date || oldRepeat !== data.repeat;
  Object.assign(task, data, { seriesTemplate: null, editedAfterGeneration: !!task.generatedFromId });
  if (dateOrRuleChanged) {
    task.recurrenceAnchorDate = data.date;
    task.nextOccurrenceDateOverride = null;
  }
  if (oldRepeat !== data.repeat) task.occurrencesDone = 0;
}
/* Datas futuras de uma tarefa recorrente dentro do intervalo, para o calendário. */
function projectedDates(task, from, to) {
  if (task.done || !task.date || !hasRepeat(task)) return [];
  const anchor = task.recurrenceAnchorDate || task.date,
    limit = repeatCountLimit(task.repeat),
    dates = [];
  let left = limit ? limit - (Number(task.occurrencesDone) || 0) - 1 : Infinity;
  let date = task.nextOccurrenceDateOverride || nextTaskOccurrenceDate(task.repeat, task.date, anchor);
  for (let i = 0; date && date <= to && left > 0 && i < 20000; i++, left--) {
    if (date >= from) dates.push(date);
    date = nextTaskOccurrenceDate(task.repeat, date, anchor);
  }
  return dates;
}

function parseRepeat(value) {
  const repeat = String(value || NO_REPEAT).trim();
  if (REPEAT_PRESETS.includes(repeat)) return { preset: repeat };
  const m = /^A cada\s+(\d+)\s+(dia|semana|mês|ano)/i.exec(repeat);
  if (!m) return { preset: NO_REPEAT };
  const daysText = (repeat.split(":")[1] || "").replace(/\s+(até|por)\s.*$/i, "");
  return {
    preset: "Personalizada",
    interval: Number(m[1]) || 1,
    unit: { dia: "dia", semana: "semana", "mês": "mes", ano: "ano" }[m[2].toLowerCase()],
    days: WEEK_DAYS.filter((d) => daysText.split(",").some((x) => x.trim() === d)),
    until: /até\s+(\d{4}-\d{2}-\d{2})/i.exec(repeat)?.[1] || null,
    count: repeatCountLimit(repeat),
  };
}
function buildRepeat({ interval, unit, days, until, count }) {
  const n = Math.max(1, Math.min(365, Math.floor(Number(interval)) || 1));
  let value = "A cada " + n + " " + { dia: "dia(s)", semana: "semana(s)", mes: "mês(es)", ano: "ano(s)" }[unit];
  if (unit === "semana" && days?.length) value += ": " + days.join(", ");
  if (until) value += " até " + until;
  if (count) value += " por " + count + " ocorrências";
  return value;
}
function describeRepeat(value) {
  const r = parseRepeat(value);
  if (r.preset !== "Personalizada") return r.preset;
  const names = { dia: ["dia", "dias"], semana: ["semana", "semanas"], mes: ["mês", "meses"], ano: ["ano", "anos"] }[r.unit];
  let text = r.interval === 1 ? (r.unit === "semana" ? "Toda semana" : "Todo " + names[0]) : "A cada " + r.interval + " " + names[1];
  if (r.days.length) text += ": " + r.days.join(", ");
  if (r.until) text += " até " + r.until.split("-").reverse().join("/");
  if (r.count) text += ", " + r.count + (r.count === 1 ? " vez" : " vezes");
  return text;
}

function cleanSpeech(text) {
  const t = String(text || "").replace(/\s+/g, " ").trim();
  return t.charAt(0).toLocaleUpperCase("pt-BR") + t.slice(1);
}
/* Separa data, horário e nome de uma frase como "Quarta-feira, às 16 horas, cortar o cabelo". */
function parseSpokenTask(spoken, now = new Date()) {
  // Versão sem acento com exatamente os mesmos índices do texto original.
  const plain = (s) => Array.from({ length: s.length }, (_, i) => (s[i].normalize("NFD")[0] || s[i]).toLowerCase()).join("");
  let text = String(spoken || "").normalize("NFC");
  const take = (regex) => {
    const m = regex.exec(plain(text));
    if (m) text = text.slice(0, m.index) + " " + text.slice(m.index + m[0].length);
    return m;
  };
  const at = (y, m, d) => new Date(y, m, d, 12);
  const valid = (d, month, day) => d.getMonth() === month && d.getDate() === day;
  const today = at(now.getFullYear(), now.getMonth(), now.getDate());
  const months = ["janeiro", "fevereiro", "marco", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
  const pre = "(?:\\b(?:(?:para|pra|ate|em)\\s+)?(?:(?:o|no|na|a)\\s+)?(?:(?:proxim[oa])\\s+)?(?:dia\\s+)?)?";
  let date = null,
    time = null,
    m;

  if ((m = take(new RegExp(pre + "\\b(\\d{1,2})\\s+de\\s+(" + months.join("|") + ")(?:\\s+de\\s+(\\d{4}))?\\b"))) ||
      (m = take(new RegExp(pre + "\\b(\\d{1,2})[/.-](\\d{1,2})(?:[/.-](\\d{2,4}))?\\b")))) {
    const day = Number(m[1]),
      month = months.includes(m[2]) ? months.indexOf(m[2]) : Number(m[2]) - 1;
    let year = m[3] ? Number(m[3]) : now.getFullYear();
    if (year < 100) year += 2000;
    let d = at(year, month, day);
    if (!m[3] && d < today) d = at(year + 1, month, day);
    if (valid(d, month, day)) date = localDateString(d);
  } else if ((m = take(new RegExp(pre + "\\b(hoje|depois de amanha|amanha)\\b")))) {
    date = shiftDateByDays(localDateString(now), { hoje: 0, amanha: 1, "depois de amanha": 2 }[m[1]]);
  } else if ((m = take(new RegExp(pre + "\\b(domingo|segunda|terca|quarta|quinta|sexta|sabado)(?:[- ]feira)?\\b")))) {
    const target = ["domingo", "segunda", "terca", "quarta", "quinta", "sexta", "sabado"].indexOf(m[1]);
    date = shiftDateByDays(localDateString(now), (target - now.getDay() + 7) % 7 || 7);
  } else if ((m = take(/\b(?:(?:para|pra|ate)\s+)?(?:(?:o|no)\s+)?dia\s+(\d{1,2})\b(?!\s*(?:h|:))/))) {
    const day = Number(m[1]);
    for (let i = 0; i < 12 && !date; i++) {
      const d = at(now.getFullYear(), now.getMonth() + i, day);
      if (d.getDate() === day && d >= today) date = localDateString(d);
    }
  }

  const period = "(?:\\s+(?:da|de)\\s+(manha|tarde|noite|madrugada))?";
  if ((m = take(/\b(?:(?:ao|a|as|o)\s+)?(meio[- ]dia|meia[- ]noite)(\s+e\s+meia)?\b/))) {
    time = (m[1].startsWith("meio") ? "12" : "00") + (m[2] ? ":30" : ":00");
  } else if (
    (m = take(new RegExp("(?:\\b(?:as|a|pelas|das)\\s+)?\\b(\\d{1,2})(?::|\\s*h\\s*)(\\d{2})\\b(?:\\s*(?:h|min|minutos))?" + period))) ||
    (m = take(new RegExp("(?:\\b(?:as|a|pelas|das)\\s+)?\\b(\\d{1,2})\\s*h(?:oras?)?\\b(?:\\s+e\\s+(\\d{1,2}|meia)\\b(?:\\s+minutos?)?)?" + period))) ||
    (m = take(new RegExp("\\b(?:as|pelas)\\s+(\\d{1,2})\\b(?:\\s+e\\s+(\\d{1,2}|meia)\\b)?" + period)))
  ) {
    let hour = Number(m[1]);
    const minute = m[2] === "meia" ? 30 : Number(m[2] || 0);
    if ((m[3] === "tarde" || m[3] === "noite") && hour < 12) hour += 12;
    if (hour <= 23 && minute <= 59) time = String(hour).padStart(2, "0") + ":" + String(minute).padStart(2, "0");
  }
  if (time && !date) {
    const t = localDateString(now);
    date = time > localTimeString(now) ? t : shiftDateByDays(t, 1);
  }
  const name = text.replace(/\s+([,.;!?])/g, "$1").replace(/([,;])(?:\s*[,;.])+/g, "$1").replace(/^[\s,.;:!?-]+|[\s,;:.-]+$/g, "");
  return { name: cleanSpeech(name) || cleanSpeech(spoken), date, time };
}

if (typeof module !== "undefined") {
  module.exports = {
    localDateString, shiftDateByDays, isTaskOverdue, nextTaskOccurrenceDate, nextUpcomingDate, rollForward, completeTaskOccurrence, undoTaskCompletion,
    skipTaskOccurrence, endTaskSeries, applyTaskEdit, projectedDates, parseRepeat, buildRepeat, describeRepeat, parseSpokenTask,
  };
}
