const $ = (id) => document.getElementById(id);
const native = window.RotinaCertaAndroid;
const isWeb = !native;
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const plural = (n, one, many) => n + " " + (n === 1 ? one : many);
const sameId = (a, b) => String(a) === String(b);

/* ---------- Dados ---------- */
// Se a leitura falhar, nada é gravado: salvar listas vazias apagaria os dados que ainda estão no aparelho.
let loadFailed = false;
function readStored(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key) || "null") ?? fallback;
  } catch (_) {
    loadFailed = true;
    return fallback;
  }
}
function store(key, value) {
  if (loadFailed) return setTimeout(warnLoadFailed);
  localStorage.setItem(key, JSON.stringify(value));
}
const warnLoadFailed = () => toast("Não consegui ler seus dados, então nada será salvo. Feche e abra o aplicativo ou restaure um backup.");
const sessions = readStored("rotina-certa-sessions", []);
const tasks = readStored("rotina-certa-tasks", []);
let notes = readStored("rotina-certa-notes", []);
let alarmPrefs = readStored("rotina-certa-alarm-prefs", {});

let lastAlarmPayload = "";
function persistAppData() {
  store("rotina-certa-sessions", sessions);
  store("rotina-certa-tasks", tasks);
  syncAlarms();
  cloudSync.changed();
}
function syncAlarms() {
  if (loadFailed) return;
  const payload = JSON.stringify(tasks.filter((t) => !t.done && !onVacation(t)));
  if (payload !== lastAlarmPayload) {
    native?.syncTaskAlarms?.(payload);
    lastAlarmPayload = payload;
  }
}
const saveNotes = () => (store("rotina-certa-notes", notes), cloudSync.changed());
const findSession = (id) => sessions.find((s) => sameId(s.id, id));
const findTask = (id) => tasks.find((t) => sameId(t.id, id));
const onVacation = (t) => !!findSession(t.sessionId)?.vacation;
/* Passa as recorrentes esquecidas para a data atual. Espera se houver uma janela aberta, que pode estar editando uma delas. */
function rollTasks() {
  if (loadFailed || overlays.length) return false;
  return tasks.filter((t) => !onVacation(t) && rollForward(t)).length > 0;
}
const byDate = (a, b) => String(a.date || "9999").localeCompare(String(b.date || "9999")) || String(a.time || "99").localeCompare(String(b.time || "99"));
const newId = (prefix) => prefix + Date.now() + Math.random().toString(36).slice(2, 6);
function ensureRoutine(sessionName, routineName, icons) {
  let session = sessions.find((s) => s.name === sessionName);
  if (!session) sessions.push((session = { id: "s-" + sessionName, name: sessionName, icon: icons[0], vacation: false, routines: [] }));
  let routine = session.routines.find((r) => r.name === routineName);
  if (!routine) session.routines.push((routine = { id: "r-" + sessionName + "-" + routineName, name: routineName, description: "", icon: icons[1] }));
  return { session, routine };
}

/* ---------- Avisos e janelas ---------- */
let toastTimer;
function toast(message, action) {
  const el = $("toast");
  el.textContent = message;
  if (action) {
    const b = document.createElement("button");
    b.textContent = action.label;
    b.onclick = () => {
      el.classList.remove("show");
      action.run();
    };
    el.append(b);
  }
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), action ? 6000 : 3500);
}

const overlays = [];
/* Abre uma janela. beforeClose pode devolver false para impedir o fechamento (ex.: texto não salvo). */
function openSheet({ title, body, foot = "", actions = "", full = false, onOpen, beforeClose, onClose }) {
  const el = document.createElement("div");
  el.className = "overlay" + (full ? " full" : "");
  el.innerHTML = `<section class="sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}">
    <div class="sheet-head">${full ? `<button class="icon-btn" type="button" data-close aria-label="Voltar">${visualIcon("left")}</button>` : ""}<h2>${esc(title)}</h2>${actions}${full ? "" : `<button class="icon-btn" type="button" data-close aria-label="Fechar">${visualIcon("close")}</button>`}</div>
    <div class="sheet-body">${body}</div>${foot}</section>`;
  const sheet = {
    el,
    close() {
      const i = overlays.indexOf(sheet);
      if (i < 0) return;
      overlays.splice(i, 1);
      el.remove();
      onClose?.();
    },
    dismiss() {
      if (!beforeClose || beforeClose() !== false) sheet.close();
    },
  };
  el.addEventListener("click", (e) => {
    if (e.target === el || e.target.closest("[data-close]")) sheet.dismiss();
  });
  overlays.push(sheet);
  document.body.append(el);
  onOpen?.(el, sheet);
  return sheet;
}
function askConfirm(title, text, yes, run) {
  openSheet({
    title,
    body: `<p class="muted">${esc(text)}</p>`,
    foot: `<div class="sheet-foot"><button class="btn plain" type="button" data-close>Cancelar</button><button class="btn danger" type="button" data-yes>${esc(yes)}</button></div>`,
    onOpen: (el, sheet) => (el.querySelector("[data-yes]").onclick = () => (sheet.close(), run())),
  });
}
function openMenu(title, items) {
  items = items.filter(Boolean);
  openSheet({
    title,
    body: items
      .map((m, i) => `<button class="menu-item ${m.danger ? "danger" : ""}" type="button" data-i="${i}">${visualIcon(m.icon)}<span>${esc(m.label)}${m.detail ? `<small>${esc(m.detail)}</small>` : ""}</span></button>`)
      .join(""),
    onOpen: (el, sheet) => el.querySelectorAll("[data-i]").forEach((b) => (b.onclick = () => (sheet.close(), items[b.dataset.i].run()))),
  });
}

/* ---------- Navegação ---------- */
const TITLES = { today: "Hoje", overdue: "Atrasadas", sessions: "Sessões", calendar: "Calendário", completed: "Histórico", notes: "Notas", settings: "Ajustes" };
let current = "today",
  selectedSessionId = null,
  selectedDate = localDateString(),
  month = new Date(new Date().getFullYear(), new Date().getMonth(), 1),
  noteQuery = "";
const history_ = [];
function setView(view, sessionId = null) {
  if (view === current && sessionId === selectedSessionId) return render();
  if (current === "settings") native?.stopPreviewSound?.();
  history_.push([current, selectedSessionId]);
  if (history_.length > 30) history_.shift();
  current = view;
  selectedSessionId = sessionId;
  render();
  document.querySelector("main").scrollTop = 0;
}
function goBack() {
  if (overlays.length) {
    overlays[overlays.length - 1].dismiss();
    return true;
  }
  if (current === "today") return false;
  [current, selectedSessionId] = history_.pop() || ["today", null];
  render();
  return true;
}
window.RotinaCertaHandleBack = goBack;

/* ---------- Telas ---------- */
const shortDate = (d) => {
  const diff = Math.round((new Date(d + "T12:00:00") - new Date(localDateString() + "T12:00:00")) / 86400000);
  if (diff === 0) return "Hoje";
  if (diff === 1) return "Amanhã";
  if (diff === -1) return "Ontem";
  return new Date(d + "T12:00:00").toLocaleDateString("pt-BR", { weekday: "short", day: "numeric", month: "short", ...(Math.abs(diff) > 300 ? { year: "numeric" } : {}) }).replaceAll(".", "");
};
const longDate = (d) => {
  const s = new Date(d + "T12:00:00").toLocaleDateString("pt-BR", { weekday: "long", day: "numeric", month: "long" });
  return s.charAt(0).toUpperCase() + s.slice(1);
};
const noticeText = (t) => ({ "Apenas lembrete": "Lembrete", "Apenas alarme": "Alarme", "Lembrete e alarme": "Lembrete e alarme" })[t.notification];
const placeText = (t) => [findSession(t.sessionId)?.name, t.routine].filter((x, i, all) => x && all.indexOf(x) === i).join(" › ");
const smallIcon = (icon, label) => `<span class="mini" role="img" aria-label="${esc(label)}">${visualIcon(icon)}</span>`;
/* A linha mostra só o nome e a hora. O resto aparece ao tocar na tarefa. */
function taskRow(t, { showDate = false } = {}) {
  const late = isTaskOverdue(t) && !onVacation(t),
    when = [];
  if (t.done && t.completedAt) when.push("Feita às " + localTimeString(new Date(t.completedAt)));
  else {
    if (showDate && t.date) when.push(shortDate(t.date));
    if (t.time) when.push(t.time);
  }
  const icons = t.done ? "" : (noticeText(t) ? smallIcon(/alarme/i.test(t.notification) ? "alarm" : "bell", noticeText(t)) : "") + (hasRepeat(t) ? smallIcon("loop", describeRepeat(t.repeat)) : "");
  return `<div class="task ${t.done ? "done" : ""}">${
    t.projected ? `<span class="check">${visualIcon("loop")}</span>` : `<button class="check" type="button" role="checkbox" aria-checked="${!!t.done}" data-act="toggle" data-id="${esc(t.id)}" aria-label="${t.done ? "Reabrir" : "Concluir"} ${esc(t.name)}"><span>${visualIcon("tick")}</span></button>`
  }<button class="task-main" type="button" data-act="open-task" data-id="${esc(t.id)}"><b>${esc(t.name)}</b>${when.length || icons ? `<span class="meta"><span class="${late ? "late" : "time"}">${esc(when.join(", "))}</span>${icons}</span>` : ""}</button></div>`;
}
const taskCard = (list, options) => `<div class="card">${list.map((t) => taskRow(t, options)).join("")}</div>`;
const group = (title, list, options = {}) =>
  list.length ? `<section class="group"><div class="group-head ${options.late ? "late" : ""}"><h3>${esc(title)}</h3>${options.link || ""}</div>${taskCard(list, options)}</section>` : "";
/* Grupo secundário: fica fechado até a pessoa tocar. */
const opened = new Set();
const fold = (key, title, list, options = {}) =>
  list.length
    ? `<section class="fold"><button type="button" data-act="fold" data-id="${key}" aria-expanded="${opened.has(key)}"><b>${title}</b><span>${list.length}</span>${visualIcon("down")}</button>${opened.has(key) ? taskCard(list, options) + (options.link || "") : ""}</section>`
    : "";
const empty = (icon, title, text, button = "") => `<div class="card empty">${visualIcon(icon)}<b>${esc(title)}</b>${esc(text)}${button ? "<br>" + button : ""}</div>`;
const overdueTasks = () => tasks.filter((t) => isTaskOverdue(t) && !onVacation(t)).sort(byDate);

const views = {
  today() {
    const today = localDateString(),
      active = tasks.filter((t) => !onVacation(t)),
      late = overdueTasks(),
      pending = active.filter((t) => !t.done && t.date === today && !isTaskOverdue(t)).sort(byDate),
      undated = active.filter((t) => !t.done && !t.date),
      done = tasks.filter((t) => t.done && t.completedAt && localDateString(new Date(t.completedAt)) === today),
      total = late.length + pending.length + done.length,
      next = active.filter((t) => !t.done && t.date > today).sort(byDate).slice(0, 5),
      problem = alarmProblem();
    return `${total ? `<div class="progress" role="img" aria-label="${done.length} de ${total} feitas"><span class="bar"><i style="width:${(done.length / total) * 100}%"></i></span><b>${done.length} de ${total}</b></div>` : ""}
      ${["available", "ready"].includes(update.state) ? `<button class="banner" type="button" data-act="view" data-view-name="settings">${visualIcon("download")}<b>Nova versão disponível</b>${visualIcon("right")}</button>` : ""}
      ${problem ? `<button class="banner warn" type="button" data-act="view" data-view-name="settings">${visualIcon("bell")}<b>${problem}</b>${visualIcon("right")}</button>` : ""}
      ${sessions.filter((s) => s.vacation).map((s) => `<button class="banner warn" type="button" data-act="open-session" data-id="${esc(s.id)}">${visualIcon("beach")}<b>${esc(s.name)} em férias</b>${visualIcon("right")}</button>`).join("")}
      ${group("Atrasadas", late.slice(0, 3), { late: true, showDate: true, link: late.length > 3 ? `<button class="link" type="button" data-act="view" data-view-name="overdue">Ver todas (${late.length})</button>` : "" })}
      ${late.length ? group("Para hoje", pending) : pending.length ? taskCard(pending) : ""}
      ${late.length || pending.length ? "" : done.length ? empty("check", "Tudo feito por hoje", "") : empty("sun", "Nada para hoje", "Toque em + para criar uma tarefa.")}
      <div class="folds">${fold("undated", "Sem data", undated)}${fold("next", "Próximos dias", next, { showDate: true })}${fold("done", "Feitas hoje", done, { link: `<button class="link" type="button" data-act="view" data-view-name="completed">Ver histórico</button>` })}</div>`;
  },
  overdue() {
    const late = overdueTasks();
    return late.length ? taskCard(late, { showDate: true }) : empty("check", "Tudo em dia", "Nenhuma tarefa atrasada.");
  },
  completed() {
    const groups = new Map();
    tasks
      .filter((t) => t.done)
      .sort((a, b) => String(b.completedAt || b.date || "").localeCompare(String(a.completedAt || a.date || "")))
      .forEach((t) => {
        const day = t.completedAt ? longDate(localDateString(new Date(t.completedAt))) : "Data não registrada";
        groups.set(day, [...(groups.get(day) || []), t]);
      });
    return [...groups].map(([day, list]) => group(day, list)).join("") || empty("check", "Nada concluído ainda", "As tarefas que você marcar como feitas aparecem aqui.");
  },
  calendar() {
    const y = month.getFullYear(),
      m = month.getMonth(),
      first = localDateString(month),
      last = localDateString(new Date(y, m + 1, 0)),
      items = {};
    const add = (date, t) => (items[date] = items[date] || []).push(t);
    tasks.forEach((t) => {
      const paused = onVacation(t);
      if (t.date >= first && t.date <= last && (t.done || !paused)) add(t.date, t);
      if (!paused) projectedDates(t, first, last).forEach((date) => add(date, { ...t, ...(t.seriesTemplate || {}), date, projected: true }));
    });
    const today = localDateString();
    let cells = "<span></span>".repeat(month.getDay());
    for (let d = 1; d <= new Date(y, m + 1, 0).getDate(); d++) {
      const date = localDateString(new Date(y, m, d)),
        list = items[date] || [];
      cells += `<button type="button" class="day ${date === today ? "today" : ""} ${date === selectedDate ? "selected" : ""}" data-act="pick-day" data-id="${date}" aria-label="${longDate(date)}, ${plural(list.length, "tarefa", "tarefas")}">${d}<span class="dots">${list.length ? `<i class="${list.some((t) => isTaskOverdue(t)) ? "late" : list.every((t) => t.done) ? "done" : ""}"></i>` : ""}</span></button>`;
    }
    const dayItems = (items[selectedDate] || []).sort(byDate);
    return `<div class="card"><div class="month"><button class="icon-btn" type="button" data-act="month" data-id="-1" aria-label="Mês anterior">${visualIcon("left")}</button><b>${month.toLocaleDateString("pt-BR", { month: "long", year: "numeric" })}</b><button class="icon-btn" type="button" data-act="month" data-id="1" aria-label="Próximo mês">${visualIcon("right")}</button></div>
      <div class="calendar">${["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"].map((d) => `<span>${d}</span>`).join("")}${cells}</div></div>
      <section class="group calendar-tasks"><div class="group-head"><h3>${longDate(selectedDate)}</h3></div>${
        dayItems.length
          ? taskCard(dayItems)
          : `<p class="muted none">Nenhuma tarefa neste dia.</p>`
      }</section>`;
  },
  sessions() {
    if (!sessions.length)
      return empty("grid", "Organize por sessões", "Uma sessão é uma área da sua vida, como Trabalho ou Casa. Dentro dela ficam as rotinas.", `<button class="btn" type="button" data-act="new-session">Criar sessão</button>`);
    return `<div class="card">${sessions
      .map((s) => {
        const open = tasks.filter((t) => !t.done && sameId(t.sessionId, s.id)).length;
        return `<button class="entity" type="button" data-act="open-session" data-id="${esc(s.id)}"><span class="symbol">${visualIcon(normalizeVisualIcon(s.icon, "sessão"))}</span><span class="entity-text"><b>${esc(s.name)}</b><small>${open ? plural(open, "tarefa aberta", "tarefas abertas") : "Nenhuma tarefa aberta"}</small></span>${s.vacation ? `<span class="tag">Férias</span>` : ""}${visualIcon("right")}</button>`;
      })
      .join("")}</div>`;
  },
  session() {
    const s = findSession(selectedSessionId),
      mine = tasks.filter((t) => !t.done && sameId(t.sessionId, s.id)).sort(byDate);
    return `${s.vacation ? `<button class="banner warn" type="button" data-act="vacation">${visualIcon("beach")}<b>Em férias: tarefas e alarmes pausados</b><span>Retomar</span></button>` : ""}
      <button class="btn soft wide top-action" type="button" data-act="new-routine">${visualIcon("plus")}Nova rotina</button>
      ${s.routines
        .map((r) => {
          const list = mine.filter((t) => sameId(t.routineId, r.id));
          return `<section class="group"><div class="group-head"><h3>${esc(r.name)}</h3><span class="head-actions"><button class="icon-btn" type="button" data-act="new-task" data-id="${esc(r.id)}" aria-label="Adicionar tarefa em ${esc(r.name)}">${visualIcon("plus")}</button><button class="icon-btn" type="button" data-act="routine-menu" data-id="${esc(r.id)}" aria-label="Opções da rotina ${esc(r.name)}">${visualIcon("more")}</button></span></div>
          ${list.length ? taskCard(list, { showDate: true }) : `<p class="muted none">${esc(r.description || "Nenhuma tarefa aberta.")}</p>`}</section>`;
        })
        .join("")}
      ${s.routines.length ? "" : empty("calendar", "Nenhuma rotina ainda", "Uma rotina agrupa as tarefas desta sessão.")}`;
  },
  notes() {
    if (!notes.length) return empty("note", "Nenhuma nota ainda", "Toque em + para escrever a primeira.");
    const q = noteQuery.toLocaleLowerCase("pt-BR");
    const list = notes
      .map((n) => ({ ...n, ...noteSummary(n) }))
      .filter((n) => !q || (n.heading + " " + n.text).toLocaleLowerCase("pt-BR").includes(q))
      .sort((a, b) => !!b.pinned - !!a.pinned || String(b.updatedAt).localeCompare(String(a.updatedAt)));
    return `${notes.length > 4 || noteQuery ? `<label class="search">${visualIcon("search")}<input id="noteSearch" type="search" placeholder="Buscar" aria-label="Buscar nas notas" value="${esc(noteQuery)}"></label>` : ""}${
      list.length
        ? `<div class="card">${list.map((n) => `<button class="note-row" type="button" data-act="open-note" data-id="${esc(n.id)}"><span class="note-top"><b>${esc(n.heading)}</b>${n.pinned ? smallIcon("tack", "Fixada") : ""}<small>${shortDate(localDateString(new Date(n.updatedAt)))}</small></span>${n.preview ? `<span class="note-preview">${esc(n.preview)}</span>` : ""}</button>`).join("")}</div>`
        : `<p class="muted none">Nenhuma nota encontrada.</p>`
    }`;
  },
  settings() {
    const p = permissions();
    const missing = [
      ["notifications", "Notificações", "Sem isso nenhum aviso aparece"],
      ["exact", "Horário exato", "Para tocar no minuto certo"],
      ["fullScreen", "Tela cheia", "Para abrir com a tela bloqueada"],
      ["battery", "Bateria sem restrição", "Evita que o celular segure os avisos"],
      ["volume", "Volume do alarme", "Está no zero"],
    ].filter(([key]) => !p[key]);
    const permissionRows = missing.length
      ? missing.map(([key, title, text]) => `<div class="setting"><div><b>${title}</b><small>${text}</small></div><button class="btn" type="button" data-act="permission" data-id="${key}">${key === "volume" ? "Aumentar" : "Liberar"}</button></div>`).join("")
      : `<div class="setting"><div><b>Tudo pronto para tocar</b><small>Permissões e volume conferidos</small></div><span class="ok-mark">${visualIcon("tick")}</span></div>`;
    const sound = (kind, title) =>
      `<div class="setting"><div><b>${title}</b><small>${esc(alarmPrefs[kind + "SoundName"] || "Som padrão do aparelho")}</small></div><button class="icon-btn" type="button" data-act="preview" data-id="${kind}" aria-label="Ouvir ${title.toLowerCase()}">${visualIcon("play")}</button><button class="btn soft" type="button" data-act="sound" data-id="${kind}">Trocar</button></div>`;
    const account = `<section class="group"><div class="group-head"><h3>Conta</h3></div><div class="card account">${accountCard()}</div></section>`;
    const phone = `<section class="group"><div class="group-head"><h3>Atualização</h3></div><div class="card update">${updateCard()}</div></section>
      <section class="group"><div class="group-head"><h3>Alarmes e lembretes</h3></div><div class="card">
      ${permissionRows}
      ${sound("alarm", "Toque do alarme")}${sound("notification", "Som do lembrete")}
      <div class="setting"><div><b>Testar alarme</b><small>Toca em 10 segundos. Bloqueie a tela para conferir.</small></div><button class="btn soft" type="button" data-act="test-alarm">Testar</button></div></div></section>`;
    return `${account}${isWeb ? `<p class="muted none phone-only">Alarmes e lembretes tocam no celular.</p>` : phone}
      <section class="group"><div class="group-head"><h3>Geral</h3></div><div class="card">
      <div class="setting"><div><b>Tema escuro</b></div><button class="switch" type="button" role="switch" aria-checked="${document.body.classList.contains("dark")}" data-act="theme" aria-label="Tema escuro"></button></div>
      <button class="setting" type="button" data-act="view" data-view-name="completed"><div><b>Histórico de tarefas feitas</b></div>${visualIcon("right")}</button></div></section>
      <section class="group"><div class="group-head"><h3>Cópia de segurança</h3></div><div class="card">
      <div class="setting"><div><b>Salvar backup</b><small>Guarda tudo em um arquivo</small></div><button class="btn soft" type="button" data-act="backup">Salvar</button></div>
      <div class="setting"><div><b>Restaurar backup</b><small>Substitui os dados atuais pelos do arquivo</small></div><button class="btn plain" type="button" data-act="restore">Escolher</button></div></div><input type="file" id="backupFile" accept="application/json,.json" hidden></section>`;
  },
};
/* ---------- Conta ---------- */
function accountCard() {
  const a = cloudSync.info();
  if (!a.email)
    return `<div class="setting"><div><b>${a.expired ? "Entre de novo na sua conta" : "Usar também no computador"}</b><small>${a.expired ? "As alterações deste aparelho estão guardadas" : "Entre para guardar tudo na sua conta"}</small></div><button class="btn" type="button" data-act="login">Entrar</button></div>`;
  const text = a.failed || (!a.online ? "Sem internet. Envio quando voltar." : !a.ready ? "Conectando…" : a.pending ? "Enviando…" : "Tudo sincronizado");
  return `<div class="setting"><div><b class="email">${esc(a.email)}</b><small role="status">${esc(text)}</small></div><button class="btn plain" type="button" data-act="logout">Sair</button></div>`;
}
const loginForm = () => `<form id="loginForm" novalidate><label class="field"><span>E-mail</span><input id="aEmail" type="email" autocomplete="username" inputmode="email" autocapitalize="none"></label>
  <label class="field"><span>Senha</span><input id="aPassword" type="password" autocomplete="current-password"></label><p class="hint warn" id="aError" role="alert" hidden></p>
  <button class="btn wide" type="submit">Entrar</button><button class="btn soft wide" type="button" data-sign="signUp">Criar conta</button><button class="link center" type="button" data-sign="reset">Esqueci a senha</button></form>`;
function setupLogin(done) {
  const form = $("loginForm");
  const fail = (message) => (($("aError").textContent = message), ($("aError").hidden = !message));
  const submit = async (action) => {
    const email = $("aEmail").value.trim(),
      password = $("aPassword").value;
    if (!email) return fail("Escreva o seu e-mail"), $("aEmail").focus();
    if (action !== "resetPassword" && !password) return fail("Escreva a senha"), $("aPassword").focus();
    fail("");
    form.querySelectorAll("button").forEach((b) => (b.disabled = true));
    const problem = await cloudSync.run(action, ...(action === "resetPassword" ? [email] : [email, password]));
    if (form.isConnected) form.querySelectorAll("button").forEach((b) => (b.disabled = false));
    if (problem) return form.isConnected && fail(problem);
    if (action === "resetPassword") return toast("Se houver conta com esse e-mail, o link para trocar a senha chega em instantes");
    done?.();
  };
  form.onsubmit = (e) => (e.preventDefault(), submit("signIn"));
  form.querySelector("[data-sign=signUp]").onclick = () => submit("signUp");
  form.querySelector("[data-sign=reset]").onclick = () => submit("resetPassword");
}
/* Na web os dados vêm da conta, então ela é a porta de entrada. */
function webGate() {
  const a = cloudSync.info(),
    closed = isWeb && !a.email;
  document.body.classList.toggle("gate", closed);
  if (!closed) return false;
  if (a.known && !$("loginForm")) {
    $("view").innerHTML = `<div class="login"><h2>Rotina Certa</h2><p class="muted">Entre com a mesma conta do celular.</p>${loginForm()}</div>`;
    setupLogin();
  } else if (!a.known) $("view").innerHTML = `<p class="muted none">Carregando…</p>`;
  return true;
}

function render() {
  if (webGate()) return;
  if (current === "session" && !findSession(selectedSessionId)) [current, selectedSessionId] = ["sessions", null];
  const top = ["today", "calendar", "sessions", "notes"].includes(current);
  $("title").textContent = current === "session" ? findSession(selectedSessionId).name : TITLES[current];
  $("subtitle").textContent = current === "today" ? longDate(localDateString()) : "";
  $("view").innerHTML = views[current]();
  const tab = current === "session" ? "sessions" : current;
  document.querySelectorAll("[data-view]").forEach((b) => b.classList.toggle("active", b.dataset.view === tab));
  $("backButton").hidden = top;
  $("settingsButton").hidden = !top;
  $("sessionButton").hidden = current !== "session";
  const fab = { today: "Nova tarefa", calendar: "Nova tarefa", sessions: sessions.length ? "Nova sessão" : "", notes: "Nova nota" }[current];
  $("fab").hidden = !fab;
  $("fab").setAttribute("aria-label", fab || "");
  $("updateBadge").hidden = !["available", "ready"].includes(update.state);
}
const commit = () => (persistAppData(), render());

/* ---------- Tarefas ---------- */
function toggleTask(t) {
  if (t.done) undoTaskCompletion(tasks, t);
  else {
    const next = completeTaskOccurrence(tasks, t);
    toast(next ? "Feita! Próxima: " + shortDate(next.date).toLowerCase() : "Tarefa concluída", {
      label: "Desfazer",
      run: () => (undoTaskCompletion(tasks, t), commit()),
    });
  }
  commit();
}
function deleteTask(t) {
  const undoable = (run) => {
    const before = JSON.stringify(tasks);
    run();
    commit();
    toast("Tarefa excluída", { label: "Desfazer", run: () => (tasks.splice(0, tasks.length, ...JSON.parse(before)), commit()) });
  };
  if (t.done || !hasRepeat(t)) return undoable(() => removeTask(tasks, t));
  openMenu("Excluir tarefa que se repete", [
    { icon: "calendar", label: "Só desta vez", detail: "As próximas continuam", run: () => undoable(() => skipTaskOccurrence(tasks, t)) },
    { icon: "trash", danger: true, label: "Esta e todas as próximas", detail: "Encerra a repetição", run: () => undoable(() => endTaskSeries(tasks, t)) },
  ]);
}
function openTask(t) {
  const tomorrow = shiftDateByDays(localDateString(), 1),
    lines = [
      ["calendar", t.date ? shortDate(t.date) + (t.time ? ", " + t.time : "") : "Sem data"],
      noticeText(t) && [/alarme/i.test(t.notification) ? "alarm" : "bell", noticeText(t) + (t.advance && t.advance !== "No horário" ? ", " + t.advance : "")],
      hasRepeat(t) && ["loop", describeRepeat(t.repeat)],
      placeText(t) && ["grid", placeText(t)],
      t.note && ["note", t.note],
    ].filter(Boolean);
  openSheet({
    title: t.name,
    body: `<ul class="details">${lines.map(([icon, text]) => `<li>${visualIcon(icon)}<span>${esc(text)}</span></li>`).join("")}</ul>`,
    foot: `<div class="sheet-foot"><button class="btn danger shrink" type="button" data-do="delete" aria-label="Excluir tarefa">${visualIcon("trash")}</button>${!t.done && t.date !== tomorrow ? `<button class="btn plain" type="button" data-do="tomorrow">Amanhã</button>` : ""}<button class="btn" type="button" data-do="edit">Editar</button></div>`,
    onOpen: (el, sheet) =>
      el.querySelectorAll("[data-do]").forEach(
        (b) =>
          (b.onclick = () => {
            sheet.close();
            if (b.dataset.do === "edit") openTaskForm({ task: t });
            else if (b.dataset.do === "delete") deleteTask(t);
            else (applyTaskEdit(tasks, t, { date: tomorrow, repeat: t.repeat }, "occurrence"), commit(), toast("Tarefa passada para amanhã"));
          }),
      ),
  });
}
const option = (value, label, selected) => `<option value="${esc(value)}" ${sameId(value, selected) ? "selected" : ""}>${esc(label)}</option>`;
const micButton = (id, label) => (native?.startSpeechRecognition ? `<button class="mic" type="button" id="${id}" aria-label="${label}">${visualIcon("mic")}</button>` : "");
function openTaskForm({ task = null, sessionId = null, routineId = null, date = null } = {}) {
  const today = localDateString(),
    soon = new Date(Date.now() + 3600000);
  const t = task || {
    name: "",
    sessionId: sessionId ?? sessions[0]?.id,
    routineId,
    date: date || today,
    time: date && date !== today ? "08:00" : localDateString(soon) === today ? localTimeString(soon).slice(0, 2) + ":00" : "",
    notification: "Apenas lembrete",
    advance: "No horário",
    repeat: NO_REPEAT,
    note: "",
  };
  const r = parseRepeat(t.repeat),
    units = { dia: "Dia", semana: "Semana", mes: "Mês", ano: "Ano" };
  const tomorrow = shiftDateByDays(today, 1),
    chip = (kind, value, label, on) => `<button class="chip" type="button" data-${kind}="${esc(value)}" aria-pressed="${!!on}">${label}</button>`,
    dateKind = !t.date ? "none" : t.date === today ? "today" : t.date === tomorrow ? "tomorrow" : "pick";
  let si = sessions.findIndex((s) => sameId(s.id, t.sessionId));
  if (si < 0 && sessions.length) si = 0;
  const ri = Math.max(0, sessions[si]?.routines.findIndex((x) => sameId(x.id, t.routineId)) ?? 0);
  const body = `<form id="taskForm" novalidate>
    <div class="with-mic"><textarea class="big-input" id="fName" rows="1" maxlength="200" aria-label="Nome da tarefa" placeholder="O que precisa fazer?">${esc(t.name)}</textarea>${micButton("micName", "Ditar nome")}</div>
    <section class="block"><span class="label">Quando</span><div class="chips">${chip("date", "today", "Hoje", dateKind === "today")}${chip("date", "tomorrow", "Amanhã", dateKind === "tomorrow")}${chip("date", "pick", "Outro dia", dateKind === "pick")}${chip("date", "none", "Sem data", dateKind === "none")}</div>
      <div class="when"><label class="field" id="dateField"><span>Dia</span><input id="fDate" type="date" value="${esc(t.date || "")}"></label><label class="field" id="timeField"><span>Horário</span><input id="fTime" type="time" value="${esc(t.time || "")}"></label></div></section>
    <section class="block" id="notifyBlock"><span class="label">Avisar</span><input type="hidden" id="fNotify" value="${esc(t.notification || "Nenhuma")}"><div class="chips">${[["Nenhuma", "Não"], ["Apenas lembrete", "Lembrete"], ["Apenas alarme", "Alarme"], ["Lembrete e alarme", "Os dois"]].map(([v, l]) => chip("notify", v, l, v === (t.notification || "Nenhuma"))).join("")}</div>
      <label class="field" id="advanceField"><select id="fAdvance" aria-label="Quando avisar">${["No horário", "5 minutos antes", "15 minutos antes", "30 minutos antes", "1 hora antes"].map((v) => option(v, v, t.advance)).join("")}</select></label></section>
    <p class="hint" id="timeHint" hidden></p>
    <section class="block" id="repeatBlock"><label class="field"><span>Repetir</span><select id="fRepeat">${[...REPEAT_PRESETS, "Personalizada"].map((v) => option(v, v, r.preset)).join("")}</select></label>
    <div class="subpanel" id="custom"><div class="cols"><label class="field"><span>A cada</span><input id="fInterval" type="number" inputmode="numeric" min="1" max="365" value="${r.interval || 1}"></label><label class="field"><span>Período</span><select id="fUnit">${Object.entries(units).map(([v, l]) => option(v, l, r.unit || "semana")).join("")}</select></label></div>
      <div id="daysField"><span class="label">Dias da semana</span><div class="chips days">${WEEK_DAYS.map((d) => chip("day", d, d, r.days?.includes(d))).join("")}</div></div>
      <label class="field"><span>Termina</span><select id="fEnd">${[["never", "Nunca"], ["date", "Em uma data"], ["count", "Depois de algumas vezes"]].map(([v, l]) => option(v, l, r.until ? "date" : r.count ? "count" : "never")).join("")}</select></label>
      <label class="field" id="untilField"><span>Data final</span><input id="fUntil" type="date" value="${r.until || ""}"></label><label class="field" id="countField"><span>Quantas vezes</span><input id="fCount" type="number" inputmode="numeric" min="1" max="999" value="${r.count || 10}"></label>
      <p class="summary" id="repeatSummary"></p></div></section>
    <details class="block more-options" ${t.note ? "open" : ""}><summary><span>Mais opções</span><small id="placeSummary"></small>${visualIcon("down")}</summary>
      <label class="field"><span>Sessão e rotina</span><select id="fPlace">${sessions.length ? sessions.map((s, i) => `<optgroup label="${esc(s.name)}">${(s.routines.length ? s.routines : [{ name: "Geral" }]).map((x, j) => option(i + ":" + j, x.name, si + ":" + ri)).join("")}</optgroup>`).join("") : option("", "Geral", "")}</select></label>
      <div class="field"><span>Observações</span><div class="with-mic"><textarea id="fNote" rows="3" aria-label="Observações" placeholder="Opcional">${esc(t.note || "")}</textarea>${micButton("micNote", "Ditar observações")}</div></div></details></form>`;
  const snapshot = () => JSON.stringify([...document.querySelectorAll("#taskForm input,#taskForm select,#taskForm textarea")].map((x) => x.value).concat(pressedDays(), selectedDateKind()));
  const selectedDateKind = () => document.querySelector("#taskForm [data-date][aria-pressed=true]").dataset.date;
  const pressedDays = () => [...document.querySelectorAll("#taskForm [data-day][aria-pressed=true]")].map((b) => b.dataset.day);
  let initial;
  openSheet({
    title: task ? "Editar tarefa" : "Nova tarefa",
    full: true,
    body,
    foot: `<div class="sheet-foot"><button class="btn" type="submit" form="taskForm">${task ? "Salvar alterações" : "Criar tarefa"}</button></div>`,
    beforeClose() {
      if (snapshot() === initial) return true;
      askConfirm("Descartar alterações?", "O que você preencheu não será salvo.", "Descartar", () => sheet.close());
      return false;
    },
  });
  const sheet = overlays[overlays.length - 1];
  const readDate = () => ({ today, tomorrow, none: null, pick: $("fDate").value || null })[selectedDateKind()];
  const readRepeat = () =>
    $("fRepeat").value !== "Personalizada"
      ? $("fRepeat").value
      : buildRepeat({
          interval: $("fInterval").value,
          unit: $("fUnit").value,
          days: pressedDays(),
          until: $("fEnd").value === "date" ? $("fUntil").value : null,
          count: $("fEnd").value === "count" ? Math.max(1, Math.floor(Number($("fCount").value)) || 1) : null,
        });
  const refresh = () => {
    $("custom").hidden = $("fRepeat").value !== "Personalizada";
    $("daysField").hidden = $("fUnit").value !== "semana";
    $("untilField").hidden = $("fEnd").value !== "date";
    $("countField").hidden = $("fEnd").value !== "count";
    const kind = selectedDateKind(),
      time = kind === "none" ? "" : $("fTime").value,
      date = readDate();
    $("dateField").hidden = kind !== "pick";
    $("timeField").hidden = $("repeatBlock").hidden = kind === "none";
    $("notifyBlock").hidden = !time;
    $("advanceField").hidden = $("fNotify").value === "Nenhuma";
    const past = time && $("fNotify").value !== "Nenhuma" && $("fRepeat").value === NO_REPEAT && date && isTaskOverdue({ date, time });
    const hint = past ? "Esse horário já passou, então o aviso não vai tocar." : !time && kind !== "none" ? "Escolha um horário para poder receber aviso." : "";
    $("timeHint").hidden = !hint;
    $("timeHint").textContent = hint;
    $("timeHint").classList.toggle("warn", !!past);
    $("placeSummary").textContent = [$("fPlace").selectedOptions[0]?.parentNode.label, $("fPlace").selectedOptions[0]?.textContent].filter(Boolean).join(" › ");
    $("fName").style.height = "auto";
    $("fName").style.height = $("fName").scrollHeight + "px";
    $("repeatSummary").textContent = describeRepeat(readRepeat());
  };
  refresh();
  initial = snapshot();
  const form = $("taskForm");
  form.addEventListener("input", refresh);
  form.addEventListener("change", refresh);
  const single = (kind, after) => {
    const all = [...form.querySelectorAll("[data-" + kind + "]")];
    all.forEach((b) => (b.onclick = () => (all.forEach((x) => x.setAttribute("aria-pressed", x === b)), after(b.dataset[kind]), refresh())));
  };
  single("date", (kind) => {
    if (kind === "pick") setTimeout(() => $("fDate").showPicker?.());
  });
  single("notify", (value) => ($("fNotify").value = value));
  // Enter confirma em vez de pular linha: o nome é uma linha só que cresce.
  $("fName").onkeydown = (e) => {
    if (e.key === "Enter") (e.preventDefault(), $("fName").blur());
  };
  if (!task && !native) $("fName").focus();
  form.querySelectorAll("[data-day]").forEach((b) => (b.onclick = () => (b.setAttribute("aria-pressed", b.getAttribute("aria-pressed") !== "true"), refresh())));
  setupMic("micName", $("fName"));
  setupMic("micNote", $("fNote"));
  form.onsubmit = (e) => {
    e.preventDefault();
    const name = $("fName").value.replace(/\s+/g, " ").trim(),
      custom = selectedDateKind() !== "none" && $("fRepeat").value === "Personalizada",
      date = readDate(),
      repeat = date || selectedDateKind() === "pick" ? readRepeat() : NO_REPEAT,
      time = (date && $("fTime").value) || null,
      notification = time ? $("fNotify").value : "Nenhuma";
    const problem = (message, id) => (toast(message), $(id)?.focus());
    if (!name) return problem("Escreva o nome da tarefa", "fName");
    if (selectedDateKind() === "pick" && !date) return problem("Escolha o dia", "fDate");
    if (custom && $("fUnit").value === "semana" && !pressedDays().length) return problem("Escolha pelo menos um dia da semana");
    if (custom && $("fEnd").value === "date" && !$("fUntil").value) return problem("Escolha a data final da repetição", "fUntil");
    if (custom && $("fEnd").value === "date" && $("fUntil").value < date) return problem("A data final não pode ser antes da primeira data", "fUntil");
    const [i, j] = $("fPlace").value.split(":");
    let session = sessions[i],
      routine = session?.routines[j];
    if (!session) ({ session, routine } = ensureRoutine("Geral", "Geral", ["home", "check"]));
    else if (!routine) session.routines.push((routine = { id: newId("r"), name: "Geral", description: "", icon: "check" }));
    const data = { name, sessionId: session.id, routineId: routine.id, routine: routine.name, date, time, notification, advance: $("fAdvance").value, note: $("fNote").value.trim(), repeat };
    const save = (scope) => {
      if (task) {
        // Foi excluída em outro aparelho enquanto era editada aqui: a edição vale.
        if (!tasks.includes(task)) tasks.push(task);
        applyTaskEdit(tasks, task, data, scope);
      }
      else tasks.push({ id: newId("task-"), ...data, done: false, completedAt: null });
      sheet.close();
      commit();
      toast(task ? "Alterações salvas" : data.date && data.date !== today ? "Tarefa criada para " + shortDate(data.date).toLowerCase() : "Tarefa criada");
      if (data.notification !== "Nenhuma" && alarmsBlocked()) askAlarmPermission();
    };
    if (task && !task.done && hasRepeat(task) && repeat === task.repeat)
      openMenu("Aplicar alterações", [
        { icon: "calendar", label: "Só nesta data", detail: "As próximas continuam como estavam", run: () => save("occurrence") },
        { icon: "loop", label: "Nesta e nas próximas", detail: "Muda a tarefa daqui para frente", run: () => save("series") },
      ]);
    else save("series");
  };
}

/* ---------- Sessões e rotinas ---------- */
function openEntityForm({ kind, title, name = "", description = "", icon, save }) {
  let selected = normalizeVisualIcon(icon, kind);
  const seen = new Set();
  // Vários nomes antigos apontam para o mesmo desenho: mostra cada desenho uma vez só.
  const groups = ICON_CATEGORIES.map((c) => ({ title: c.title, icons: c.icons.filter((k) => VISUAL_ICONS[k] && !seen.has(VISUAL_ICONS[k]) && seen.add(VISUAL_ICONS[k])) })).filter((c) => c.icons.length);
  const isSelected = (k) => VISUAL_ICONS[k] === VISUAL_ICONS[selected];
  openSheet({
    title,
    body: `<form id="entityForm" novalidate><label class="field"><span>Nome</span><input id="eName" maxlength="80" placeholder="${kind === "sessão" ? "Ex.: Trabalho" : "Ex.: Abertura da loja"}" value="${esc(name)}"></label>
      ${kind === "rotina" ? `<label class="field"><span>Descrição</span><input id="eDescription" maxlength="240" placeholder="Opcional" value="${esc(description)}"></label>` : ""}
      ${groups.map((c) => `<p class="icon-title">${esc(c.title)}</p><div class="icon-grid">${c.icons.map((k) => `<button type="button" data-k="${k}" aria-pressed="${isSelected(k)}" aria-label="${esc(ICON_LABELS[k] || k)}">${visualIcon(k)}</button>`).join("")}</div>`).join("")}</form>`,
    foot: `<div class="sheet-foot"><button class="btn" type="submit" form="entityForm">Salvar</button></div>`,
    onOpen(el, sheet) {
      el.querySelectorAll("[data-k]").forEach((b) => (b.onclick = () => ((selected = b.dataset.k), el.querySelectorAll("[data-k]").forEach((x) => x.setAttribute("aria-pressed", isSelected(x.dataset.k))))));
      $("entityForm").onsubmit = (e) => {
        e.preventDefault();
        const clean = $("eName").value.trim();
        if (!clean) return toast("Escreva um nome"), $("eName").focus();
        const data = { name: clean, icon: selected, ...(kind === "rotina" ? { description: $("eDescription").value.trim() } : {}) };
        sheet.close();
        save(data);
        commit();
      };
    },
  });
}
const newSession = () =>
  openEntityForm({
    kind: "sessão",
    title: "Nova sessão",
    icon: "user",
    save(data) {
      const session = { id: newId("s"), vacation: false, routines: [], ...data };
      sessions.push(session);
      setView("session", session.id);
    },
  });
const newRoutine = (session) =>
  openEntityForm({
    kind: "rotina",
    title: "Nova rotina",
    icon: "calendar",
    save(data) {
      const id = newId("r");
      session.routines.push({ id, ...data });
      // Ela entra no fim da lista: leva a tela até ela.
      setTimeout(() => document.querySelector(`[data-act="routine-menu"][data-id="${id}"]`)?.scrollIntoView({ block: "center" }));
    },
  });
function sessionMenu(s) {
  openMenu(s.name, [
    { icon: "beach", label: s.vacation ? "Sair das férias" : "Entrar em férias", detail: s.vacation ? "Volta a mostrar as tarefas e tocar os alarmes" : "Pausa as tarefas e os alarmes", run: actions.vacation },
    { icon: "edit", label: "Editar nome e ícone", run: () => openEntityForm({ kind: "sessão", title: "Editar sessão", ...s, save: (data) => Object.assign(s, data) }) },
    {
      icon: "trash",
      danger: true,
      label: "Excluir sessão",
      run: () =>
        askConfirm("Excluir " + s.name + "?", "As rotinas e tarefas desta sessão também serão apagadas. Não dá para desfazer.", "Excluir", () => {
          for (let i = tasks.length - 1; i >= 0; i--) if (sameId(tasks[i].sessionId, s.id)) tasks.splice(i, 1);
          sessions.splice(sessions.indexOf(s), 1);
          persistAppData();
          goBack();
        }),
    },
  ]);
}
function routineMenu(s, r) {
  openMenu(r.name, [
    {
      icon: "edit",
      label: "Editar",
      run: () =>
        openEntityForm({
          kind: "rotina",
          title: "Editar rotina",
          ...r,
          save(data) {
            Object.assign(r, data);
            tasks.forEach((t) => {
              if (sameId(t.routineId, r.id)) t.routine = r.name;
              if (t.seriesTemplate && sameId(t.seriesTemplate.routineId, r.id)) t.seriesTemplate.routine = r.name;
            });
          },
        }),
    },
    {
      icon: "trash",
      danger: true,
      label: "Excluir rotina",
      run: () =>
        askConfirm("Excluir " + r.name + "?", "As tarefas desta rotina também serão apagadas. Não dá para desfazer.", "Excluir", () => {
          s.routines.splice(s.routines.indexOf(r), 1);
          for (let i = tasks.length - 1; i >= 0; i--) if (sameId(tasks[i].routineId, r.id)) tasks.splice(i, 1);
          commit();
        }),
    },
  ]);
}

/* ---------- Notas ---------- */
function plainText(html) {
  const doc = new DOMParser().parseFromString(String(html || "").replace(/<(\/p|\/h\d|\/li|\/div|br)[^>]*>/gi, " $&"), "text/html");
  return doc.body.textContent.replace(/\s+/g, " ").trim();
}
/* Remove scripts e eventos de textos vindos de um arquivo de backup. */
function safeHtml(html) {
  const doc = new DOMParser().parseFromString(String(html || ""), "text/html");
  doc.querySelectorAll("script,style,iframe,object,embed,link,meta,form,input,button,svg,img,video,audio").forEach((n) => n.remove());
  doc.body.querySelectorAll("*").forEach((n) => [...n.attributes].forEach((a) => !["style", "color", "align", "data-list", "data-done"].includes(a.name) && n.removeAttribute(a.name)));
  return doc.body.innerHTML;
}
function noteSummary(n) {
  const doc = new DOMParser().parseFromString(String(n.body || ""), "text/html"),
    items = [...doc.querySelectorAll("[data-list=check] > li")],
    text = plainText(n.body),
    heading = n.title || text.slice(0, 60) || "Sem título";
  const rest = n.title ? text : text.slice(60);
  return { heading, text, preview: (items.length ? items.filter((x) => x.dataset.done).length + " de " + items.length + " feitos: " : "") + rest.slice(0, 120) };
}
/* A nota é salva sozinha enquanto a pessoa escreve. */
function openNote(id = null) {
  let note = id == null ? null : notes.find((n) => sameId(n.id, id)),
    range = null,
    timer,
    removed = false;
  const tool = (cmd, label, content, value = "") => `<button type="button" data-cmd="${cmd}" data-value="${value}" aria-label="${label}">${content}</button>`;
  const sheet = openSheet({
    title: "",
    full: true,
    actions: `<span class="saved" id="nSaved" role="status"></span><button class="icon-btn" type="button" id="nPin" aria-label="Fixar no topo" aria-pressed="${!!note?.pinned}">${visualIcon("tack")}</button><button class="icon-btn" type="button" id="nDelete" aria-label="Excluir nota">${visualIcon("trash")}</button>`,
    body: `<input class="note-title" id="nTitle" maxlength="120" placeholder="Título" aria-label="Título" value="${esc(note?.title || "")}"><div class="note-body" id="nBody" contenteditable="true" role="textbox" aria-multiline="true" aria-label="Texto da nota"></div>`,
    foot: `<div class="note-tools extra" id="nFormat" hidden role="toolbar" aria-label="Mais formatação">${tool("formatBlock", "Subtítulo", "<b>T</b>", "h2")}${tool("formatBlock", "Texto normal", "t", "p")}${tool("italic", "Itálico", "<i>I</i>")}${tool("underline", "Sublinhado", "<u>U</u>")}${tool("strikeThrough", "Riscado", "<s>S</s>")}${tool("insertOrderedList", "Lista numerada", visualIcon("numbers"))}${[["#c8323f", "vermelho"], ["#1f8a5f", "verde"], ["#3a78d8", "azul"]].map(([c, l]) => `<button type="button" class="swatch" style="--c:${c}" data-cmd="foreColor" data-value="${c}" aria-label="Texto ${l}"></button>`).join("")}${tool("removeFormat", "Limpar formatação", visualIcon("close"))}</div>
      <div class="note-tools" role="toolbar" aria-label="Formatação"><button type="button" id="nMore" aria-label="Mais formatação" aria-expanded="false">Aa</button>${tool("check", "Lista de tarefas", visualIcon("tasks"))}${tool("insertUnorderedList", "Lista", visualIcon("bullets"))}${tool("bold", "Negrito", "<b>B</b>")}${tool("undo", "Desfazer", visualIcon("undo"))}${native?.startSpeechRecognition ? `<button type="button" class="tool-mic" id="micBody" aria-label="Ditar texto">${visualIcon("mic")}</button>` : ""}</div>`,
    onClose() {
      clearTimeout(timer);
      document.removeEventListener("selectionchange", onSelection);
      document.removeEventListener("visibilitychange", save);
      if (!removed) save();
      if (note && !removed && !title.value.trim() && !body.textContent.trim()) {
        notes = notes.filter((n) => n !== note);
        saveNotes();
      }
      render();
    },
  });
  const title = $("nTitle"),
    body = $("nBody"),
    label = $("nSaved"),
    pin = $("nPin");
  body.innerHTML = safeHtml(note?.body);
  const state = () => title.value + "\n" + body.innerHTML;
  let last = state();
  function save() {
    if (state() === last || (!note && !title.value.trim() && !body.textContent.trim())) return;
    last = state();
    const data = { title: title.value.trim(), body: body.innerHTML, updatedAt: new Date().toISOString() };
    if (note) {
      Object.assign(note, data);
      if (!notes.includes(note)) notes.unshift(note);
    }
    else notes.unshift((note = { id: Date.now(), pinned: pin.getAttribute("aria-pressed") === "true", ...data }));
    saveNotes();
    label.textContent = loadFailed ? "" : "Salvo";
  }
  const changed = () => {
    label.textContent = "";
    clearTimeout(timer);
    timer = setTimeout(save, 500);
  };
  const currentList = () => {
    const sel = getSelection();
    let at = sel.anchorNode;
    // Em uma nota vazia o cursor fica na caixa de texto, e não dentro da lista recém-criada.
    if (at === body) at = body.childNodes[sel.anchorOffset] || body.lastChild || body;
    return body.contains(at) ? (at.nodeType === 1 ? at : at.parentElement).closest("ul,ol") : null;
  };
  function onSelection() {
    const sel = getSelection();
    if (!sel.rangeCount || !body.contains(sel.anchorNode)) return;
    range = sel.getRangeAt(0).cloneRange();
    const list = currentList(),
      check = list?.dataset.list === "check";
    sheet.el.querySelectorAll("[data-cmd]").forEach((b) => {
      const cmd = b.dataset.cmd;
      const on = cmd === "check" ? check : cmd === "insertUnorderedList" ? list?.tagName === "UL" && !check : ["bold", "italic", "underline", "strikeThrough", "insertOrderedList"].includes(cmd) && document.queryCommandState(cmd);
      b.setAttribute("aria-pressed", !!on);
    });
  }
  function run(cmd, value) {
    body.focus();
    if (range && body.contains(range.commonAncestorContainer)) {
      getSelection().removeAllRanges();
      getSelection().addRange(range);
    }
    const list = currentList(),
      isCheck = list?.dataset.list === "check";
    if (cmd === "check" && list?.tagName === "UL" && !isCheck) list.dataset.list = "check";
    else if (cmd === "insertUnorderedList" && isCheck) {
      delete list.dataset.list;
      list.querySelectorAll("li").forEach((li) => delete li.dataset.done);
    } else {
      document.execCommand(cmd === "check" ? "insertUnorderedList" : cmd, false, value || null);
      if (cmd === "check" && currentList()) currentList().dataset.list = "check";
    }
    changed();
    onSelection();
  }
  document.execCommand("defaultParagraphSeparator", false, "p");
  document.addEventListener("selectionchange", onSelection);
  document.addEventListener("visibilitychange", save);
  title.addEventListener("input", changed);
  title.addEventListener("keydown", (e) => e.key === "Enter" && (e.preventDefault(), body.focus()));
  body.addEventListener("input", (e) => {
    // Ao quebrar a linha, o item novo nasce desmarcado.
    if (e.inputType === "insertParagraph") {
      const at = getSelection().anchorNode,
        li = (at?.nodeType === 1 ? at : at?.parentElement)?.closest("li");
      if (li && !li.textContent.trim()) delete li.dataset.done;
    }
    changed();
  });
  body.addEventListener("pointerdown", (e) => {
    const li = e.target.closest?.("[data-list=check] > li");
    if (!li || e.clientX - li.getBoundingClientRect().left > 36) return;
    e.preventDefault();
  });
  body.addEventListener("click", (e) => {
    const li = e.target.closest?.("[data-list=check] > li");
    if (!li || e.clientX - li.getBoundingClientRect().left > 36) return;
    if (li.dataset.done) delete li.dataset.done;
    else li.dataset.done = "1";
    changed();
  });
  body.addEventListener("paste", (e) => {
    e.preventDefault();
    document.execCommand("insertText", false, e.clipboardData.getData("text/plain"));
  });
  sheet.el.querySelectorAll(".note-tools button").forEach((b) => (b.onpointerdown = (e) => e.preventDefault()));
  sheet.el.querySelectorAll("[data-cmd]").forEach((b) => (b.onclick = () => run(b.dataset.cmd, b.dataset.value)));
  $("nMore").onclick = () => {
    $("nFormat").hidden = !$("nFormat").hidden;
    $("nMore").setAttribute("aria-expanded", !$("nFormat").hidden);
  };
  setupMic("micBody", body, () => range);
  pin.onclick = () => {
    const on = pin.getAttribute("aria-pressed") !== "true";
    pin.setAttribute("aria-pressed", on);
    save();
    if (note) {
      note.pinned = on;
      saveNotes();
    }
    toast(on ? "Nota fixada no topo" : "Nota solta do topo");
  };
  $("nDelete").onclick = () => {
    save();
    removed = true;
    const gone = note;
    notes = notes.filter((n) => n !== gone);
    if (gone) saveNotes();
    sheet.close();
    if (gone) toast("Nota excluída", { label: "Desfazer", run: () => (notes.unshift(gone), saveNotes(), render()) });
  };
  if (!note) body.focus();
}

/* ---------- Voz ---------- */
const voiceTargets = {};
function listen(key, onText) {
  const button = $(key);
  voiceTargets[key] = onText;
  button?.classList.add("listening");
  native.startSpeechRecognition(key);
}
const stopListening = (key) => $(key)?.classList.remove("listening");
function setupMic(buttonId, field, getRange) {
  const button = $(buttonId);
  if (!button) return;
  button.onclick = () =>
    listen(buttonId, (spoken) => {
      const text = cleanSpeech(spoken);
      if (!field.isConnected || !text) return;
      if (!field.isContentEditable) {
        const start = field.value.slice(0, field.selectionStart ?? field.value.length).trimEnd(),
          end = field.value.slice(field.selectionEnd ?? field.value.length).trimStart();
        field.value = [start, text, end].filter(Boolean).join(" ");
        field.dispatchEvent(new Event("input", { bubbles: true }));
        return;
      }
      let range = getRange?.();
      if (!range || !field.contains(range.commonAncestorContainer)) {
        range = document.createRange();
        range.selectNodeContents(field);
        range.collapse(false);
      }
      range.deleteContents();
      range.insertNode(document.createTextNode((field.textContent.trim() ? " " : "") + text));
      range.collapse(false);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
}
window.onNativeSpeechResult = (key, text) => voiceTargets[key]?.(text);
window.onNativeSpeechStopped = stopListening;
window.onNativeSpeechError = (key, message) => {
  stopListening(key);
  if (message) toast(message);
};
function openVoiceTask() {
  openSheet({
    title: "Nova tarefa por voz",
    body: `<p class="muted">Fale o dia, a hora e o que precisa fazer. Exemplo: “Quarta-feira, às 16 horas, cortar o cabelo”.</p><label class="field"><span>Tarefa</span><textarea id="vText" rows="3"></textarea></label><p class="summary" id="vSummary" hidden></p>
      <p style="display:flex;justify-content:center;margin-top:14px">${micButton("micVoice", "Falar tarefa")}</p>`,
    foot: `<div class="sheet-foot"><button class="btn" type="button" id="vSave">Adicionar tarefa</button></div>`,
    onOpen(el, sheet) {
      const refresh = () => {
        const p = parseSpokenTask($("vText").value);
        $("vSummary").hidden = !p.name;
        $("vSummary").textContent = p.name + ", " + (p.date ? shortDate(p.date).toLowerCase() : "sem data") + (p.time ? " às " + p.time : "");
      };
      $("vText").oninput = refresh;
      const speak = () => listen("micVoice", (text) => $("vText") && (($("vText").value = text), refresh()));
      if ($("micVoice")) $("micVoice").onclick = speak;
      $("vSave").onclick = () => {
        const p = parseSpokenTask($("vText").value);
        if (!p.name) return toast("Fale ou escreva a tarefa antes de adicionar");
        const { session, routine } = ensureRoutine("Extras", "Tarefas faladas", ["sparkles", "mic"]);
        tasks.push({ id: newId("voice-"), ...p, sessionId: session.id, routineId: routine.id, routine: routine.name, notification: p.time ? "Apenas lembrete" : "Nenhuma", advance: "No horário", note: "", repeat: NO_REPEAT, done: false, completedAt: null, voiceAdded: true });
        sheet.close();
        commit();
        toast("Tarefa adicionada" + (p.date ? " para " + shortDate(p.date).toLowerCase() : ", sem data"));
      };
    },
  });
  if ($("micVoice")) $("micVoice").click();
}
window.RotinaCertaOpenVoiceTask = openVoiceTask;
window.RotinaCertaOpenNewTask = () => openTaskForm();

/* ---------- Permissões e sons ---------- */
function permissions() {
  const ask = (name, fallback = true) => (native?.[name] ? !!native[name]() : fallback);
  return { exact: ask("exactAlarmsAllowed"), notifications: ask("notificationsAllowed"), fullScreen: ask("fullScreenIntentAllowed"), battery: ask("batteryUnrestricted"), volume: !ask("alarmVolumeOff", false) };
}
const alarmsBlocked = () => !permissions().notifications || !permissions().exact;
function alarmProblem() {
  const active = tasks.filter((t) => !t.done && noticeText(t));
  if (!active.length) return "";
  if (alarmsBlocked()) return "Seus avisos podem não tocar";
  return !permissions().volume && active.some((t) => /alarme/i.test(t.notification)) ? "O volume do alarme está no zero" : "";
}
function askAlarmPermission() {
  openSheet({
    title: "Permitir avisos",
    body: `<p class="muted">Para o aviso chegar na hora certa, o Android precisa da sua autorização.</p>`,
    foot: `<div class="sheet-foot"><button class="btn plain" type="button" data-close>Agora não</button><button class="btn" type="button" data-yes>Permitir</button></div>`,
    onOpen: (el, sheet) => (el.querySelector("[data-yes]").onclick = () => (sheet.close(), native.requestAlarmPermissions())),
  });
}
window.RotinaCertaRefreshAlarmSettings = () => {
  if (!overlays.length) render();
};
window.onNativePermissionDenied = () => toast("Sem essa permissão os avisos não aparecem");
window.onNativeSoundSelected = (kind, name) => {
  alarmPrefs[kind + "SoundName"] = name;
  store("rotina-certa-alarm-prefs", alarmPrefs);
  render();
};
window.onNativeMessage = toast;

/* ---------- Atualização ---------- */
let update = { state: "idle" };
const appVersion = () => native?.appVersion?.() || "de teste";
function updateCard() {
  const u = update,
    head = (icon, title, text) => `<div class="update-head"><span class="symbol">${visualIcon(icon)}</span><div><b>${esc(title)}</b><span class="muted">${esc(text)}</span></div></div>`,
    installed = "Instalada: " + appVersion();
  const check = (label = "Procurar atualização") => `<button class="btn soft wide" type="button" data-act="check-update">${visualIcon("loop")}${label}</button>`;
  const install = (label) => `<button class="btn wide" type="button" data-act="install-update">${visualIcon("download")}${label}</button>`;
  switch (u.state) {
    case "checking":
      return head("loop", "Procurando…", installed) + `<button class="btn soft wide" disabled>Aguarde</button>`;
    case "current":
      return head("check", "Você está na última versão", installed) + check("Procurar de novo");
    case "available":
      return head("download", "Versão " + u.version + " disponível", installed) + (u.notes ? `<p>${esc(u.notes)}</p>` : "") + install("Atualizar agora");
    case "downloading":
      return head("download", "Baixando a versão " + u.version, "Pode continuar usando o aplicativo") + `<div class="bar"><i style="width:${u.progress || 0}%"></i></div><span class="muted">${u.progress || 0}%</span>`;
    case "permission":
      return head("download", "Falta uma autorização", "Permita que o Rotina Certa instale atualizações e volte para cá") + install("Abrir autorização");
    case "ready":
      return head("download", "Versão " + u.version + " baixada", "Confirme a instalação na tela do Android. Seus dados são mantidos.") + install("Instalar");
    case "error":
      return head("loop", "Não deu certo", u.message || "Tente de novo daqui a pouco") + check("Tentar de novo");
    default:
      return head("check", "Rotina Certa", installed) + check();
  }
}
window.onNativeUpdate = (next) => {
  const wasKnown = update.state;
  update = { ...update, ...next };
  if (current === "settings") {
    const card = document.querySelector(".update");
    if (card) card.innerHTML = updateCard();
    $("updateBadge").hidden = !["available", "ready"].includes(update.state);
  } else if (update.state !== wasKnown && !overlays.length) render();
};

/* ---------- Backup ---------- */
function createBackup() {
  const appStorage = {};
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key !== null) appStorage[key] = localStorage.getItem(key);
  }
  let nativeSounds = {};
  try {
    nativeSounds = JSON.parse(native?.getSoundBackup?.() || "{}");
  } catch (_) {}
  const payload = JSON.stringify({ app: "Rotina Certa", formatVersion: 3, createdAt: new Date().toISOString(), sessions, tasks, notes, alarmPrefs, theme: localStorage.getItem("rotina-certa-theme") || "light", appStorage, nativeSounds }, null, 2);
  if (native?.saveBackup) return native.saveBackup(payload);
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([payload], { type: "application/json" }));
  a.download = "rotina-certa-backup-" + localDateString() + ".json";
  a.click();
}
window.onNativeBackupSaved = (ok) => toast(ok ? "Backup salvo" : "O backup não foi salvo");
async function restoreBackup(file) {
  let text = null;
  try {
    text = await file.text();
  } catch (_) {}
  readBackupText(text, file.name);
}
window.onNativeBackupText = (text, name) => readBackupText(text, name);
function readBackupText(text, name) {
  const isObject = (x) => x && typeof x === "object" && !Array.isArray(x);
  // Diz o que aconteceu de verdade, para dar para resolver.
  const refuse = (reason) => openSheet({ title: "Não deu para restaurar", body: `<p>${esc(reason)}</p>${name ? `<p class="muted email">Arquivo escolhido: ${esc(name)}</p>` : ""}`, foot: `<div class="sheet-foot"><button class="btn" type="button" data-close>Entendi</button></div>` });
  if (text === null) return refuse("O celular não deixou ler esse arquivo. Salve ele na pasta Downloads e tente de novo.");
  text = text.replace(/^\uFEFF/, "").trim();
  if (!text) return refuse("Esse arquivo está vazio. Se ele está no Drive, baixe para o celular antes.");
  let data;
  try {
    data = JSON.parse(text);
  } catch (_) {
    return refuse("Esse arquivo não é um backup, ou foi salvo pela metade.");
  }
  if (!isObject(data) || data.app !== "Rotina Certa") return refuse("Esse arquivo é de outro programa. O backup do Rotina Certa termina em .json e tem suas tarefas dentro.");
  // Tarefas faladas podem não ter data, então só o nome é obrigatório.
  if (!Array.isArray(data.tasks) || !Array.isArray(data.sessions) || data.tasks.some((t) => !isObject(t) || !t.name) || data.sessions.some((s) => !isObject(s) || !s.id || !Array.isArray(s.routines)))
    return refuse("O backup está com uma parte danificada.");
  if (Number(data.formatVersion || 1) > 3) return toast("Este backup é de uma versão mais nova. Atualize o aplicativo primeiro.");
  askConfirm("Restaurar este backup?", `O arquivo tem ${plural(data.tasks.length, "tarefa", "tarefas")} e ${plural((data.notes || []).length, "nota", "notas")}. Os dados atuais serão substituídos${cloudSync.info().email ? " em todos os aparelhos da conta" : ""}.`, "Restaurar", () => {
    loadFailed = false;
    sessions.splice(0, sessions.length, ...data.sessions);
    tasks.splice(0, tasks.length, ...data.tasks.map((t, i) => ({ ...t, id: t.id ?? newId("task-" + i) })));
    notes = Array.isArray(data.notes) ? data.notes : [];
    alarmPrefs = isObject(data.alarmPrefs) ? data.alarmPrefs : {};
    saveNotes();
    store("rotina-certa-alarm-prefs", alarmPrefs);
    if (data.theme) applyTheme(data.theme === "dark", true);
    if (data.nativeSounds) native?.restoreSoundBackup?.(JSON.stringify(data.nativeSounds));
    tasks.filter((t) => !onVacation(t)).forEach((t) => rollForward(t));
    persistAppData();
    setView("today");
    toast("Backup restaurado");
  });
}

/* ---------- Tema ---------- */
function applyTheme(dark, save = false) {
  document.body.classList.toggle("dark", dark);
  if (save) localStorage.setItem("rotina-certa-theme", dark ? "dark" : "light");
  native?.setDarkTheme?.(dark);
}

/* ---------- Eventos ---------- */
const actions = {
  login: () => openSheet({ title: "Entrar na conta", body: `<p class="muted">Use a mesma conta no celular e no computador.</p>${loginForm()}`, onOpen: (_, sheet) => setTimeout(() => setupLogin(() => (sheet.close(), toast("Conta conectada")))) }),
  logout: () =>
    askConfirm("Sair da conta?", "Seus dados continuam guardados na conta, mas saem deste aparelho" + (isWeb ? "." : ", e os alarmes param de tocar aqui."), "Sair", async () => {
      const problem = await cloudSync.leave();
      if (problem) toast(problem);
    }),
  toggle: (id) => toggleTask(findTask(id)),
  "open-task": (id) => openTask(findTask(id)),
  fold: (id) => (opened.delete(id) || opened.add(id), render()),
  theme: () => (applyTheme(!document.body.classList.contains("dark"), true), render()),
  "new-task": (id) => openTaskForm({ sessionId: selectedSessionId, routineId: id }),
  "new-session": newSession,
  "open-session": (id) => setView("session", id),
  "new-routine": () => newRoutine(findSession(selectedSessionId)),
  "routine-menu": (id) => {
    const s = findSession(selectedSessionId);
    routineMenu(s, s.routines.find((r) => sameId(r.id, id)));
  },
  vacation: () => {
    const s = findSession(selectedSessionId);
    s.vacation = !s.vacation;
    if (!s.vacation) {
      tasks.filter((t) => sameId(t.sessionId, s.id)).forEach((t) => rollForward(t, new Date(), true));
      toast("Férias encerradas. As tarefas e os alarmes voltaram.");
    }
    commit();
  },
  "pick-day": (id) => ((selectedDate = id), render()),
  month: (id) => {
    month = new Date(month.getFullYear(), month.getMonth() + Number(id), 1);
    selectedDate = localDateString().startsWith(localDateString(month).slice(0, 7)) ? localDateString() : localDateString(month);
    render();
  },
  "open-note": (id) => openNote(id),
  permission: (id) => native[{ fullScreen: "openFullScreenAlarmSettings", exact: "openExactAlarmPermission", battery: "openBatteryPermission", volume: "openVolumeSettings", notifications: "requestAlarmPermissions" }[id]](),
  sound: (id) => (native ? native.chooseSound(id) : toast("Disponível no celular")),
  preview: (id) => (native ? native.previewSound(id) : toast("Disponível no celular")),
  "test-alarm": () => {
    if (!native) return toast("Disponível no celular");
    if (!permissions().notifications) return toast("Libere as notificações primeiro");
    native.testAlarm();
    toast("O alarme toca em 10 segundos");
  },
  backup: createBackup,
  restore: () => (native?.openBackup ? native.openBackup() : $("backupFile").click()),
  "check-update": () => (native ? native.checkUpdate() : toast("Disponível no celular")),
  "install-update": () => native.installUpdate(),
};
document.addEventListener("click", (e) => {
  const el = e.target.closest("[data-act]");
  if (!el) return;
  if (el.dataset.act === "view") setView(el.dataset.viewName);
  else actions[el.dataset.act](el.dataset.id);
});
document.addEventListener("input", (e) => {
  if (e.target.id !== "noteSearch") return;
  noteQuery = e.target.value;
  const at = e.target.selectionStart;
  render();
  $("noteSearch").focus();
  $("noteSearch").setSelectionRange(at, at);
});
document.addEventListener("change", (e) => {
  if (e.target.id !== "backupFile" || !e.target.files[0]) return;
  restoreBackup(e.target.files[0]);
  e.target.value = "";
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") goBack();
});
document.querySelectorAll("[data-icon]").forEach((el) => (el.innerHTML = visualIcon(el.dataset.icon)));
document.querySelectorAll("[data-view]").forEach((b) => (b.onclick = () => setView(b.dataset.view)));
$("backButton").onclick = goBack;
$("settingsButton").onclick = () => setView("settings");
$("sessionButton").onclick = () => sessionMenu(findSession(selectedSessionId));
$("fab").onclick = () => (current === "sessions" ? newSession() : current === "notes" ? openNote() : openTaskForm({ date: current === "calendar" ? selectedDate : null }));

applyTheme(localStorage.getItem("rotina-certa-theme") === "dark");
if (rollTasks()) persistAppData();
else syncAlarms();
render();
if (loadFailed) warnLoadFailed();
cloudSync.start();
window.RotinaCertaReload = cloudSync.reload;
// Atualiza atrasos e a virada do dia sem atrapalhar quem está preenchendo algo.
setInterval(() => {
  if (rollTasks()) persistAppData();
  if (!document.hidden && !overlays.length && ["today", "overdue"].includes(current)) render();
}, 30000);
