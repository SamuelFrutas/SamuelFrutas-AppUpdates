/* Sincronização com a conta. O aparelho continua funcionando com os dados locais; aqui só se trocam as diferenças.
   Para cada item guardamos a última versão combinada com o servidor ("base"). Comparar local, base e remoto
   diz quem mudou o quê, inclusive exclusões e edições feitas sem internet. */
const FIREBASE_CONFIG = { apiKey: "AIzaSyCvvPahG3dXVmpsKfw0dBZsgS9InGjYZAQ", authDomain: "rotina-certa-15896.firebaseapp.com", projectId: "rotina-certa-15896", messagingSenderId: "820479306932", appId: "1:820479306932:web:51b2df0d3336fcbc2efbe1" };

/* JSON com as chaves em ordem, para o mesmo conteúdo gerar sempre o mesmo texto. */
function canon(value) {
  return JSON.stringify(value, (_, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v));
}
/* Recebe textos canônicos ou null (não existe) e devolve o que deve ficar no aparelho. */
function mergeItem(local, base, remote) {
  if (local === remote || local === base) return remote;
  if (remote === base) return local;
  // Uma edição vale mais que uma exclusão: é melhor sobrar do que perder.
  if (local === null) return remote;
  if (remote === null) return local;
  const l = JSON.parse(local),
    r = JSON.parse(remote);
  if (base === null) return l.updatedAt && r.updatedAt && l.updatedAt > r.updatedAt ? local : remote;
  const b = JSON.parse(base),
    out = {};
  for (const k of new Set([...Object.keys(l), ...Object.keys(r)])) out[k] = canon(l[k]) === canon(b[k]) ? r[k] : l[k];
  return canon(out);
}
if (typeof module !== "undefined") module.exports = { canon, mergeItem };

const cloudSync = (() => {
  if (typeof document === "undefined") return null;
  const META = "rotina-certa-sync",
    DIRTY = "rotina-certa-sync-dirty",
    OVERLAP = 120000;
  const emptyMeta = (uid = null) => ({ uid, cursor: 0, base: {} });
  let cloud = null,
    meta = emptyMeta(),
    user = null,
    known = false, // já sabemos se existe alguém conectado
    ready = false, // já recebemos o estado do servidor
    failed = "",
    pushing = false,
    stop = null,
    timer;
  const sending = new Map();
  const KINDS = { tasks: () => tasks, sessions: () => sessions, notes: () => notes };

  function loadMeta() {
    meta = { ...emptyMeta(), ...readStored(META, {}) };
    // Se uma lista sumiu do armazenamento, baixa de novo em vez de entender como "tudo excluído".
    if (["tasks", "sessions"].some((k) => localStorage.getItem("rotina-certa-" + k) === null) && Object.keys(meta.base).length) meta = emptyMeta(meta.uid);
  }
  const saveMeta = () => {
    store(META, meta);
    store(DIRTY, dirty().map(([key]) => key));
  };
  function collect() {
    const all = new Map();
    for (const [kind, list] of Object.entries(KINDS)) list().forEach((x) => all.set(kind + "/" + x.id, canon(x)));
    return all;
  }
  function dirty() {
    if (!meta.uid) return [];
    const local = collect(),
      out = [];
    local.forEach((json, key) => json !== meta.base[key] && out.push([key, json]));
    Object.keys(meta.base).forEach((key) => local.has(key) || out.push([key, null]));
    return out;
  }
  /* Altera o objeto existente, sem trocar por outro: um formulário aberto pode estar usando ele. */
  function apply(key, json) {
    const at = key.indexOf("/"),
      list = KINDS[key.slice(0, at)]?.(),
      id = key.slice(at + 1);
    if (!list) return;
    const i = list.findIndex((x) => sameId(x.id, id));
    if (json === null) return void (i >= 0 && list.splice(i, 1));
    const value = JSON.parse(json);
    if (i < 0) return void list.push(value);
    Object.keys(list[i]).forEach((k) => k in value || delete list[i][k]);
    Object.assign(list[i], value);
  }
  /* Passar sozinha para a data atual não é uma edição da pessoa: não pode desfazer uma exclusão feita em outro aparelho. */
  function onlyRolled(mine, base) {
    if (!mine || !base || mine === base) return false;
    const task = JSON.parse(base);
    return rollForward(task) && canon(task) === mine;
  }
  function refresh() {
    syncAlarms();
    if (document.activeElement?.id !== "noteSearch") render();
  }
  function setBase(key, json) {
    if (json === null) delete meta.base[key];
    else meta.base[key] = json;
  }
  function saveLocal() {
    store("rotina-certa-sessions", sessions);
    store("rotina-certa-tasks", tasks);
    store("rotina-certa-notes", notes);
    saveMeta(); // por último: se parar no meio, o item é só conferido de novo
  }
  function receive(changes, synced) {
    if (loadFailed) return;
    const local = collect();
    let changed = false;
    for (const { key, json, at } of changes) {
      const mine = local.get(key) ?? null,
        base = meta.base[key] ?? null,
        remote = json ?? null;
      if (remote !== base) {
        if (!(sending.has(key) && sending.get(key) === remote)) {
          const merged = mergeItem(onlyRolled(mine, base) ? base : mine, base, remote);
          if (merged !== mine) {
            apply(key, merged);
            changed = true;
          }
        }
        setBase(key, remote);
      }
      meta.cursor = Math.max(meta.cursor, at);
    }
    const first = synced && !ready;
    if (synced) ready = true;
    if (rollTasks()) changed = true;
    if (changes.length || first || changed) saveLocal();
    if (changed) refresh();
    else if (first) status();
    if (first) push();
    else if (changes.length) soon();
  }
  async function push() {
    if (pushing || !ready || !user || loadFailed || !navigator.onLine) return;
    pushing = true;
    try {
      for (let list; (list = dirty().slice(0, 100)).length && user; ) {
        status();
        list.forEach(([key, json]) => sending.set(key, json));
        const conflicts = await cloud.write(user.uid, list.map(([key, json]) => [key, json, meta.base[key] ?? null]));
        const lost = new Set(conflicts.map((c) => c.key));
        list.forEach(([key, json]) => (sending.delete(key), lost.has(key) || setBase(key, json)));
        if (lost.size) receive(conflicts, false);
        saveMeta();
      }
      failed = "";
    } catch (e) {
      sending.clear();
      failed = "Não consegui enviar. Vou tentar de novo sozinho.";
      console.warn("sync", e.code || e);
      setTimeout(push, 30000);
    }
    pushing = false;
    status();
  }
  const soon = () => {
    clearTimeout(timer);
    timer = setTimeout(push, 300);
  };
  const status = () => {
    const el = document.querySelector(".account");
    if (el) el.innerHTML = accountCard();
  };
  function connect() {
    stop?.();
    ready = false;
    stop = cloud.listen(user.uid, Math.max(0, meta.cursor - OVERLAP), receive, (e) => {
      ready = false;
      failed = e.code === "permission-denied" ? "O banco recusou o acesso. Confira as regras no Firebase." : "A conexão com a conta caiu. Vou tentar de novo sozinho.";
      console.warn("sync", e.code || e);
      status();
      setTimeout(() => user && connect(), 30000);
    });
  }
  function clearLocal(uid = null) {
    [tasks, sessions, notes].forEach((list) => (list.length = 0));
    meta = emptyMeta(uid);
    saveLocal();
    refresh();
  }
  function begin(next) {
    user = next;
    if (loadFailed) return;
    const start = () => {
      meta.uid = user.uid;
      saveMeta();
      native?.setSyncAccount?.(JSON.stringify({ apiKey: FIREBASE_CONFIG.apiKey, projectId: FIREBASE_CONFIG.projectId, uid: user.uid, refreshToken: user.refreshToken }));
      connect();
    };
    if (meta.uid && meta.uid !== user.uid)
      return askConfirm("Trocar de conta?", "Este aparelho tem dados de outra conta. Eles saem daqui e entram os de " + user.email + ".", "Trocar", () => (clearLocal(user.uid), start()));
    start();
  }
  const MESSAGES = {
    "auth/invalid-credential": "E-mail ou senha incorretos",
    "auth/invalid-login-credentials": "E-mail ou senha incorretos",
    "auth/wrong-password": "E-mail ou senha incorretos",
    "auth/user-not-found": "E-mail ou senha incorretos",
    "auth/invalid-email": "Confira o e-mail",
    "auth/email-already-in-use": "Já existe uma conta com esse e-mail. Toque em Entrar.",
    "auth/weak-password": "A senha precisa de pelo menos 6 caracteres",
    "auth/too-many-requests": "Muitas tentativas. Espere alguns minutos.",
    "auth/network-request-failed": "Sem conexão com a internet",
  };
  return {
    start() {
      if (loadFailed || !window.RotinaCertaCloud) return;
      loadMeta();
      cloud = window.RotinaCertaCloud(FIREBASE_CONFIG, window.RotinaCertaEmulator);
      cloud.onUser((next) => {
        known = true;
        if (next) begin(next);
        else {
          user = null;
          ready = false;
          stop?.();
        }
        render();
      });
      addEventListener("online", () => (status(), push()));
      addEventListener("offline", status);
    },
    /* Chamado a cada alteração nos dados. */
    changed() {
      if (!meta.uid || loadFailed) return;
      store(DIRTY, dirty().map(([key]) => key));
      soon();
    },
    /* O Android recebeu novidades com a tela fechada e gravou direto no banco do aparelho. */
    reload() {
      if (loadFailed) return;
      for (const [kind, list] of Object.entries(KINDS)) {
        const fresh = readStored("rotina-certa-" + kind, []),
          ids = new Set(fresh.map((x) => String(x.id)));
        list().filter((x) => !ids.has(String(x.id))).forEach((x) => apply(kind + "/" + x.id, null));
        fresh.forEach((x) => apply(kind + "/" + x.id, JSON.stringify(x)));
      }
      loadMeta();
      if (rollTasks()) persistAppData();
      refresh();
    },
    async run(action, ...args) {
      try {
        await cloud[action](...args);
        return "";
      } catch (e) {
        return MESSAGES[e.code] || "Não deu certo. Tente de novo.";
      }
    },
    /* Só sai depois que tudo foi enviado, porque os dados deixam este aparelho. */
    async leave() {
      if (navigator.onLine) await Promise.race([push(), new Promise((r) => setTimeout(r, 8000))]);
      if (!ready || dirty().length) return "Ainda há alterações para enviar. Conecte à internet e tente de novo.";
      stop?.();
      native?.setSyncAccount?.("");
      await cloud.signOut();
      clearLocal();
      return "";
    },
    info: () => ({ known, email: user?.email || "", expired: known && !user && !!meta.uid, pending: dirty().length, ready, failed, online: navigator.onLine }),
  };
})();
