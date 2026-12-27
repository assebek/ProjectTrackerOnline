/* Personal Project Tracker Online (GitHub Pages + GitHub API Sync + PWA) */

const STORAGE_DATA_KEY = "pt_online_db_v1";
const STORAGE_CONFIG_KEY = "pt_online_config_v1";
const STORAGE_META_KEY = "pt_online_meta_v1";

// --- STATE ---
let db = createEmptyDb();
let config = loadConfig();
let syncMeta = loadSyncMeta(); // { remoteSha, lastSyncedAt, dirty, conflict }
let projects = [];
let activeProjectId = null;
let activeProjectData = null;
let mobileView = "projects"; // "projects" | "detail" (tylko na ekranach < 1024px)

let currentObsidianTarget = { type: null, id: null, remoteSha: null, relPath: null };
let saveDebounceTimer = null;
let isSyncing = false;
let lastAutoPullTs = 0;

let dragState = {
  type: null,
  id: null,
  sourceModuleId: null,
  sourceTaskId: null
};

// --- BASE64 / UTF-8 HELPERS ---
function utf8ToBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToUtf8(b64) {
  const clean = (b64 || "").replace(/\s/g, "");
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder("utf-8").decode(bytes);
}

function encodeGitHubPath(relPath) {
  return relPath
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .split("/")
    .filter(Boolean)
    .map(encodeURIComponent)
    .join("/");
}

// --- DB STRUCTURE & STORAGE ---
function createEmptyDb() {
  return {
    schema_version: 1,
    updated_at: new Date().toISOString(),
    next_ids: { project: 1, module: 1, task: 1, subtask: 1 },
    projects: [],
    modules: [],
    tasks: [],
    subtasks: [],
    notes: {}
  };
}

function normalizeDb(raw) {
  const base = createEmptyDb();
  if (!raw || typeof raw !== "object") return base;
  base.schema_version = raw.schema_version || 1;
  base.updated_at = raw.updated_at || new Date().toISOString();
  base.projects = Array.isArray(raw.projects) ? raw.projects.map(p => ({
    id: Number(p.id),
    name: String(p.name || ""),
    description: p.description ?? null,
    order_index: Number(p.order_index ?? 0),
    obsidian_note: p.obsidian_note ?? null,
    is_archived: Boolean(p.is_archived),
    created_at: p.created_at || new Date().toISOString()
  })) : [];
  base.modules = Array.isArray(raw.modules) ? raw.modules.map(m => ({
    id: Number(m.id),
    project_id: Number(m.project_id),
    name: String(m.name || ""),
    order_index: Number(m.order_index ?? 0),
    is_archived: Boolean(m.is_archived)
  })) : [];
  base.tasks = Array.isArray(raw.tasks) ? raw.tasks.map(t => ({
    id: Number(t.id),
    module_id: Number(t.module_id),
    title: String(t.title || ""),
    description: t.description ?? null,
    status: ["TODO", "IN_PROGRESS", "DONE"].includes(t.status) ? t.status : "TODO",
    priority: Number(t.priority || 2),
    order_index: Number(t.order_index ?? 0),
    obsidian_note: t.obsidian_note ?? null,
    is_archived: Boolean(t.is_archived),
    created_at: t.created_at || new Date().toISOString(),
    completed_at: t.completed_at ?? null
  })) : [];
  base.subtasks = Array.isArray(raw.subtasks) ? raw.subtasks.map(s => ({
    id: Number(s.id),
    task_id: Number(s.task_id),
    title: String(s.title || ""),
    is_done: Boolean(s.is_done),
    order_index: Number(s.order_index ?? 0)
  })) : [];
  base.notes = raw.notes && typeof raw.notes === "object" ? { ...raw.notes } : {};

  const maxId = (arr) => arr.reduce((mx, item) => Math.max(mx, Number(item.id) || 0), 0);
  base.next_ids = {
    project: Math.max(Number(raw.next_ids?.project || 0), maxId(base.projects) + 1),
    module: Math.max(Number(raw.next_ids?.module || 0), maxId(base.modules) + 1),
    task: Math.max(Number(raw.next_ids?.task || 0), maxId(base.tasks) + 1),
    subtask: Math.max(Number(raw.next_ids?.subtask || 0), maxId(base.subtasks) + 1)
  };
  return base;
}

function loadLocalDb() {
  try {
    const raw = localStorage.getItem(STORAGE_DATA_KEY);
    if (raw) return normalizeDb(JSON.parse(raw));
  } catch (e) {
    console.warn("Błąd odczytu localStorage DB:", e);
  }
  return createEmptyDb();
}

function saveLocalDb() {
  db.updated_at = new Date().toISOString();
  try {
    localStorage.setItem(STORAGE_DATA_KEY, JSON.stringify(db));
  } catch (e) {
    console.warn("Błąd zapisu localStorage DB:", e);
  }
}

function loadConfig() {
  const defaults = {
    owner: "",
    repo: "",
    branch: "main",
    filePath: "tracker-data.json",
    token: "",
    obsMode: "internal", // "internal" | "github"
    obsVaultName: "obsidian",
    obsSubfolder: "ProjectTracker",
    obsOwner: "",
    obsRepo: "",
    obsBranch: "main",
    obsToken: ""
  };
  try {
    const raw = localStorage.getItem(STORAGE_CONFIG_KEY);
    if (raw) return { ...defaults, ...JSON.parse(raw) };
  } catch (e) {}
  return defaults;
}

function saveConfig() {
  localStorage.setItem(STORAGE_CONFIG_KEY, JSON.stringify(config));
  updateSyncUiStatus();
  updateObsidianNavBadge();
}

function loadSyncMeta() {
  const defaults = { remoteSha: null, lastSyncedAt: null, dirty: false, conflict: false, lastError: null };
  try {
    const raw = localStorage.getItem(STORAGE_META_KEY);
    if (raw) return { ...defaults, ...JSON.parse(raw) };
  } catch (e) {}
  return defaults;
}

function saveSyncMeta() {
  localStorage.setItem(STORAGE_META_KEY, JSON.stringify(syncMeta));
  updateSyncUiStatus();
}

function isGitHubConfigured() {
  return Boolean(config.owner && config.repo && config.token);
}

// --- GITHUB REST API CLIENT ---
async function ghRequest(owner, repo, apiPath, options = {}, customToken = null) {
  const token = customToken || config.token;
  if (!token) throw new Error("Brak tokena GitHub");
  const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}${apiPath}`;
  const resp = await fetch(url, {
    cache: "no-store",
    ...options,
    headers: {
      "Accept": "application/vnd.github+json",
      "Authorization": `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {})
    }
  });
  return resp;
}

async function pullFromGitHub({ silent = false, force = false } = {}) {
  if (!isGitHubConfigured()) return false;
  if (isSyncing) return false;
  if (syncMeta.dirty && !force) {
    // Masz niezapisane lokalne zmiany — spróbuj najpierw zapisać zamiast nadpisywać
    return pushToGitHub({ silent });
  }

  isSyncing = true;
  syncMeta.lastError = null;
  updateSyncUiStatus();

  try {
    const encodedPath = encodeGitHubPath(config.filePath || "tracker-data.json");
    const branch = encodeURIComponent(config.branch || "main");
    const resp = await ghRequest(config.owner, config.repo, `/contents/${encodedPath}?ref=${branch}`);

    if (resp.status === 404) {
      // Plik jeszcze nie istnieje w nowym repo -> utwórz go przy pierwszym zapisie
      syncMeta.remoteSha = null;
      syncMeta.conflict = false;
      syncMeta.lastSyncedAt = new Date().toISOString();
      saveSyncMeta();
      if (!silent) showToast("Połączono z repo (plik bazy zostanie utworzony przy zapisie)");
      // Jeśli lokalnie są już dane, od razu wypchnij je do chmury
      isSyncing = false;
      if (db.projects.length > 0) {
        await pushToGitHub({ silent: true });
      }
      return true;
    }

    if (!resp.ok) {
      const errBody = await resp.json().catch(() => ({}));
      throw new Error(errBody.message || `HTTP ${resp.status}`);
    }

    const fileData = await resp.json();
    const contentText = base64ToUtf8(fileData.content || "");
    const parsed = normalizeDb(JSON.parse(contentText));

    db = parsed;
    saveLocalDb();
    syncMeta.remoteSha = fileData.sha;
    syncMeta.dirty = false;
    syncMeta.conflict = false;
    syncMeta.lastSyncedAt = new Date().toISOString();
    syncMeta.lastError = null;
    saveSyncMeta();
    hideTopBanner();

    refreshUI();
    if (!silent) showToast("Zsynchronizowano z GitHubem");
    return true;
  } catch (err) {
    console.error("GitHub Pull error:", err);
    syncMeta.lastError = err.message;
    saveSyncMeta();
    if (!silent) showToast(`Błąd pobierania z GitHub: ${err.message}`, true);
    return false;
  } finally {
    isSyncing = false;
    updateSyncUiStatus();
  }
}

async function pushToGitHub({ silent = false, forceOverwrite = false } = {}) {
  if (!isGitHubConfigured()) return false;
  if (isSyncing) return false;

  isSyncing = true;
  syncMeta.lastError = null;
  updateSyncUiStatus();

  try {
    const encodedPath = encodeGitHubPath(config.filePath || "tracker-data.json");
    const branch = config.branch || "main";

    let shaToUse = syncMeta.remoteSha;
    if (forceOverwrite || !shaToUse) {
      // Pobierz bieżące SHA jeśli nadpisujemy lub nie mamy SHA
      const headResp = await ghRequest(config.owner, config.repo, `/contents/${encodedPath}?ref=${encodeURIComponent(branch)}`);
      if (headResp.ok) {
        const headJson = await headResp.json();
        shaToUse = headJson.sha;
      } else if (headResp.status === 404) {
        shaToUse = null;
      }
    }

    const bodyObj = {
      message: `sync: ProjectTracker (${new Date().toLocaleString("pl-PL")})`,
      content: utf8ToBase64(JSON.stringify(db, null, 2)),
      branch
    };
    if (shaToUse) bodyObj.sha = shaToUse;

    const resp = await ghRequest(config.owner, config.repo, `/contents/${encodedPath}`, {
      method: "PUT",
      body: JSON.stringify(bodyObj)
    });

    if (resp.status === 409 || resp.status === 422) {
      // Konflikt SHA — drugie urządzenie zapisało w międzyczasie nowszą wersję!
      syncMeta.conflict = true;
      syncMeta.dirty = true;
      syncMeta.lastError = "Wykryto nowszą wersję na GitHubie";
      saveSyncMeta();
      showConflictBanner();
      if (!silent) showToast("Wykryto konflikt wersji z drugim urządzeniem!", true);
      return false;
    }

    if (!resp.ok) {
      const errBody = await resp.json().catch(() => ({}));
      throw new Error(errBody.message || `HTTP ${resp.status}`);
    }

    const resData = await resp.json();
    syncMeta.remoteSha = resData.content?.sha || syncMeta.remoteSha;
    syncMeta.dirty = false;
    syncMeta.conflict = false;
    syncMeta.lastSyncedAt = new Date().toISOString();
    syncMeta.lastError = null;
    saveSyncMeta();
    hideTopBanner();

    if (!silent) showToast("Zapisano w chmurze GitHub");
    return true;
  } catch (err) {
    console.error("GitHub Push error:", err);
    syncMeta.dirty = true;
    syncMeta.lastError = err.message;
    saveSyncMeta();
    if (!silent) showToast(`Zapisano lokalnie (błąd GitHub: ${err.message})`, true);
    return false;
  } finally {
    isSyncing = false;
    updateSyncUiStatus();
  }
}

function commitLocalMutation() {
  saveLocalDb();
  refreshUI();
  if (!isGitHubConfigured()) return;

  syncMeta.dirty = true;
  saveSyncMeta();

  clearTimeout(saveDebounceTimer);
  saveDebounceTimer = setTimeout(() => {
    pushToGitHub({ silent: true });
  }, 1100);
}

async function manualSyncNow() {
  if (!isGitHubConfigured()) {
    openSyncModal();
    return;
  }
  clearTimeout(saveDebounceTimer);
  if (syncMeta.dirty) {
    await pushToGitHub({ silent: false });
  } else {
    await pullFromGitHub({ silent: false });
  }
}

function showConflictBanner() {
  const banner = document.getElementById("topBanner");
  banner.classList.remove("hidden");
  banner.innerHTML = `
    <div class="bg-amber-950/80 border border-amber-600/70 rounded-xl p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
      <div class="text-xs text-amber-100">
        <strong>⚠️ Konflikt synchronizacji:</strong> Dane na GitHubie zostały zmienione z innego urządzenia (np. laptopa/iPhone'a) po ostatnim pobraniu. Wybierz, którą wersję zachować:
      </div>
      <div class="flex flex-wrap items-center gap-2 shrink-0">
        <button onclick="resolveConflict('pull')" class="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium">
          ⬇️ Pobierz wersję z GitHuba
        </button>
        <button onclick="resolveConflict('push')" class="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-medium">
          ⬆️ Nadpisz GitHub moją wersją
        </button>
      </div>
    </div>
  `;
}

function hideTopBanner() {
  const banner = document.getElementById("topBanner");
  banner.classList.add("hidden");
  banner.innerHTML = "";
}

async function resolveConflict(action) {
  if (action === "pull") {
    await pullFromGitHub({ silent: false, force: true });
  } else {
    await pushToGitHub({ silent: false, forceOverwrite: true });
  }
}

function updateSyncUiStatus() {
  const btn = document.getElementById("syncStatusBtn");
  const icon = document.getElementById("syncStatusIcon");
  const text = document.getElementById("syncStatusText");
  const refreshBtn = document.getElementById("syncNowBtn");

  if (!isGitHubConfigured()) {
    icon.textContent = "⚙️";
    text.textContent = "Połącz GitHub";
    btn.className = "px-2.5 py-2 rounded-lg bg-indigo-950/70 hover:bg-indigo-900/70 text-indigo-200 border border-indigo-700/60 text-xs font-medium transition flex items-center gap-1.5";
    refreshBtn.classList.add("hidden");
    return;
  }

  refreshBtn.classList.remove("hidden");

  if (isSyncing) {
    icon.textContent = "⏳";
    text.textContent = "Sync...";
    btn.className = "px-2.5 py-2 rounded-lg bg-amber-950/70 text-amber-200 border border-amber-700/60 text-xs font-medium transition flex items-center gap-1.5";
  } else if (syncMeta.conflict) {
    icon.textContent = "⚠️";
    text.textContent = "Konflikt";
    btn.className = "px-2.5 py-2 rounded-lg bg-amber-900/80 text-amber-100 border border-amber-500 text-xs font-medium transition flex items-center gap-1.5";
  } else if (syncMeta.lastError) {
    icon.textContent = "❌";
    text.textContent = "Błąd sync";
    btn.className = "px-2.5 py-2 rounded-lg bg-rose-950/80 text-rose-200 border border-rose-700 text-xs font-medium transition flex items-center gap-1.5";
  } else if (syncMeta.dirty) {
    icon.textContent = "🟡";
    text.textContent = "Zapisuję...";
    btn.className = "px-2.5 py-2 rounded-lg bg-amber-950/60 text-amber-200 border border-amber-700/50 text-xs font-medium transition flex items-center gap-1.5";
  } else {
    icon.textContent = "☁️";
    text.textContent = "Zsynchronizowano";
    btn.className = "px-2.5 py-2 rounded-lg bg-emerald-950/70 hover:bg-emerald-900/70 text-emerald-200 border border-emerald-700/60 text-xs font-medium transition flex items-center gap-1.5";
  }
}

// --- SYNC MODAL HANDLERS ---
function openSyncModal() {
  document.getElementById("syncOwnerInput").value = config.owner || "";
  document.getElementById("syncRepoInput").value = config.repo || "";
  document.getElementById("syncBranchInput").value = config.branch || "main";
  document.getElementById("syncPathInput").value = config.filePath || "tracker-data.json";
  document.getElementById("syncTokenInput").value = config.token || "";

  const infoEl = document.getElementById("syncLastInfo");
  if (isGitHubConfigured()) {
    const lastStr = syncMeta.lastSyncedAt ? formatDateTime(syncMeta.lastSyncedAt) : "nigdy";
    infoEl.innerHTML = `
      <div><strong>Repo:</strong> <code>${escapeHtml(config.owner)}/${escapeHtml(config.repo)}</code> (${escapeHtml(config.branch || "main")})</div>
      <div><strong>Ostatnia synchronizacja:</strong> ${lastStr} ${syncMeta.lastError ? `<span class="text-rose-300">• ${escapeHtml(syncMeta.lastError)}</span>` : ""}</div>
    `;
  } else {
    infoEl.innerHTML = `Obecnie działasz w <strong>trybie lokalnym</strong> (dane w pamięci przeglądarki). Wpisz dane prywatnego repozytorium GitHub, aby zsynchronizować iPhone'a z laptopem.`;
  }
  openModal("syncModal");
}

async function submitSyncConfig(e) {
  e.preventDefault();
  const owner = document.getElementById("syncOwnerInput").value.trim();
  const repo = document.getElementById("syncRepoInput").value.trim();
  const branch = document.getElementById("syncBranchInput").value.trim() || "main";
  const filePath = document.getElementById("syncPathInput").value.trim() || "tracker-data.json";
  const token = document.getElementById("syncTokenInput").value.trim();

  if (!owner || !repo || !token) {
    showToast("Uzupełnij login, nazwę repo oraz token GitHub", true);
    return;
  }

  const repoChanged = owner !== config.owner || repo !== config.repo || branch !== config.branch || filePath !== config.filePath;
  config.owner = owner;
  config.repo = repo;
  config.branch = branch;
  config.filePath = filePath;
  config.token = token;
  if (repoChanged) {
    syncMeta.remoteSha = null;
    syncMeta.conflict = false;
  }
  saveConfig();
  saveSyncMeta();

  const btn = document.getElementById("syncConnectBtn");
  btn.disabled = true;
  btn.textContent = "⏳ Łączenie...";
  try {
    const ok = await pullFromGitHub({ silent: false, force: false });
    if (ok) {
      closeModal("syncModal");
    }
  } finally {
    btn.disabled = false;
    btn.textContent = "💾 Zapisz i połącz";
  }
}

function disconnectGitHubSync() {
  if (!confirm("Rozłączyć synchronizację z GitHubem na tym urządzeniu? Lokalne dane pozostaną w przeglądarce.")) return;
  config.token = "";
  syncMeta.remoteSha = null;
  syncMeta.dirty = false;
  syncMeta.conflict = false;
  syncMeta.lastError = null;
  saveConfig();
  saveSyncMeta();
  hideTopBanner();
  closeModal("syncModal");
  showToast("Przełączono na tryb lokalny");
}

async function copySetupCode() {
  if (!isGitHubConfigured()) {
    showToast("Najpierw zapisz ustawienia GitHub Sync", true);
    return;
  }
  const payload = "PTCFG:" + utf8ToBase64(JSON.stringify(config));
  try {
    await navigator.clipboard.writeText(payload);
    showToast("Skopiowano kod konfiguracji! Wklej go na iPhonie.");
  } catch (err) {
    prompt("Skopiuj poniższy kod konfiguracji ręcznie:", payload);
  }
}

async function pasteSetupCode() {
  let raw = "";
  try {
    raw = await navigator.clipboard.readText();
  } catch (e) {}
  if (!raw || !raw.startsWith("PTCFG:")) {
    raw = prompt("Wklej kod konfiguracji (zaczyna się od PTCFG:):") || "";
  }
  raw = raw.trim();
  if (!raw.startsWith("PTCFG:")) {
    showToast("Nieprawidłowy kod konfiguracji", true);
    return;
  }
  try {
    const parsed = JSON.parse(base64ToUtf8(raw.slice(6)));
    config = { ...config, ...parsed };
    syncMeta.remoteSha = null;
    syncMeta.conflict = false;
    saveConfig();
    saveSyncMeta();
    closeModal("syncModal");
    showToast("Załadowano konfigurację! Pobieranie danych...");
    await pullFromGitHub({ silent: false, force: true });
  } catch (err) {
    showToast("Nie udało się odczytać kodu konfiguracji", true);
  }
}

function handleImportJsonFile(event) {
  const file = event.target.files?.[0];
  event.target.value = "";
  if (!file) return;

  const reader = new FileReader();
  reader.onload = async (ev) => {
    try {
      const parsed = normalizeDb(JSON.parse(String(ev.target.result || "{}")));
      if (!confirm(`Zaimportować ${parsed.projects.length} projektów, ${parsed.modules.length} modułów i ${parsed.tasks.length} zadań? Zastąpi to obecne dane.`)) {
        return;
      }
      db = parsed;
      activeProjectId = null;
      saveLocalDb();
      refreshUI();
      closeModal("syncModal");
      if (isGitHubConfigured()) {
        showToast("Zaimportowano dane — wysyłanie do GitHub...");
        await pushToGitHub({ silent: false, forceOverwrite: true });
      } else {
        showToast(`Zaimportowano ${parsed.projects.length} projektów lokalnie!`);
      }
    } catch (err) {
      showToast("Nieprawidłowy plik JSON", true);
    }
  };
  reader.readAsText(file, "utf-8");
}

function exportDataJsonFile() {
  const blob = new Blob([JSON.stringify(db, null, 2)], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  const dateStr = new Date().toISOString().slice(0, 10);
  a.href = url;
  a.download = `tracker-backup-${dateStr}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  showToast("Pobrano kopię zapasową JSON");
}

// --- DOMAIN STATS & QUERIES (1:1 z main.py) ---
function computeProjectStats(projectId, includeArchivedFlag = false) {
  const mods = db.modules.filter(m => m.project_id === projectId && (includeArchivedFlag || !m.is_archived));
  const modIds = new Set(mods.map(m => m.id));
  const tasks = db.tasks.filter(t => modIds.has(t.module_id) && (includeArchivedFlag || !t.is_archived));
  const taskIds = new Set(tasks.map(t => t.id));
  const subs = db.subtasks.filter(s => taskIds.has(s.task_id));

  const total = tasks.length;
  const done = tasks.filter(t => t.status === "DONE").length;
  const in_progress = tasks.filter(t => t.status === "IN_PROGRESS").length;
  const todo = tasks.filter(t => t.status === "TODO").length;
  const subtasks_total = subs.length;
  const subtasks_done = subs.filter(s => s.is_done).length;

  return {
    modules_count: mods.length,
    total,
    todo,
    in_progress,
    done,
    remaining: total - done,
    progress_percent: total > 0 ? Math.round((done / total) * 1000) / 10 : 0.0,
    subtasks_total,
    subtasks_done,
    subtasks_percent: subtasks_total > 0 ? Math.round((subtasks_done / subtasks_total) * 1000) / 10 : 0.0
  };
}

function queryProjectsList(includeArchivedFlag) {
  return db.projects
    .filter(p => includeArchivedFlag || !p.is_archived)
    .slice()
    .sort((a, b) => (a.order_index - b.order_index) || (a.id - b.id))
    .map(p => ({
      ...p,
      stats: computeProjectStats(p.id, includeArchivedFlag || p.is_archived)
    }));
}

function queryProjectTree(projectId, includeArchivedFlag) {
  const project = db.projects.find(p => p.id === projectId);
  if (!project) return null;

  const showArchChildren = includeArchivedFlag || project.is_archived;
  const modulesData = db.modules
    .filter(m => m.project_id === projectId && (showArchChildren || !m.is_archived))
    .slice()
    .sort((a, b) => (a.order_index - b.order_index) || (a.id - b.id))
    .map(m => {
      const tasksData = db.tasks
        .filter(t => t.module_id === m.id && (showArchChildren || !t.is_archived))
        .slice()
        .sort((a, b) => (a.order_index - b.order_index) || (a.id - b.id))
        .map(t => ({
          ...t,
          subtasks: db.subtasks
            .filter(s => s.task_id === t.id)
            .slice()
            .sort((a, b) => (a.order_index - b.order_index) || (a.id - b.id))
        }));
      const modTotal = tasksData.length;
      const modDone = tasksData.filter(t => t.status === "DONE").length;
      return {
        ...m,
        stats: {
          total: modTotal,
          done: modDone,
          progress_percent: modTotal > 0 ? Math.round((modDone / modTotal) * 1000) / 10 : 0.0
        },
        tasks: tasksData
      };
    });

  return {
    ...project,
    stats: computeProjectStats(project.id, showArchChildren),
    modules: modulesData
  };
}

// --- OBSIDIAN HELPERS & MARKDOWN GENERATORS ---
function sanitizeFilename(name) {
  const cleaned = String(name || "")
    .trim()
    .replace(/[<>:"/\\|?*]/g, "-")
    .replace(/\s+/g, " ")
    .replace(/^[.\s]+|[.\s]+$/g, "");
  return cleaned || "Notatka";
}

function buildObsidianUri(relPath) {
  const vaultName = (config.obsVaultName || config.obsRepo || "").trim();
  if (!vaultName || !relPath) return "";
  let clean = relPath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (clean.toLowerCase().endsWith(".md")) clean = clean.slice(0, -3);
  return `obsidian://open?vault=${encodeURIComponent(vaultName)}&file=${encodeURIComponent(clean)}`;
}

function getDefaultNoteRelPath(type, id) {
  const subfolder = (config.obsSubfolder || "ProjectTracker").replace(/^[/\\]+|[/\\]+$/g, "");
  if (type === "project") {
    const p = db.projects.find(x => x.id === id);
    const projFolder = sanitizeFilename(p?.name || "Projekt");
    return subfolder ? `${subfolder}/${projFolder}/${projFolder}.md` : `${projFolder}/${projFolder}.md`;
  } else {
    const t = db.tasks.find(x => x.id === id);
    const m = db.modules.find(x => x.id === t?.module_id);
    const p = db.projects.find(x => x.id === m?.project_id);
    const projFolder = sanitizeFilename(p?.name || "Projekt");
    const modPart = sanitizeFilename(m?.name || "Modul");
    const taskPart = sanitizeFilename(t?.title || "Zadanie");
    return subfolder
      ? `${subfolder}/${projFolder}/${modPart} - ${taskPart}.md`
      : `${projFolder}/${modPart} - ${taskPart}.md`;
  }
}

function generateProjectMarkdown(projectId) {
  const tree = queryProjectTree(projectId, false);
  if (!tree) return "";
  const stats = tree.stats;
  const createdStr = formatDateTime(tree.created_at);
  const lines = [
    "---",
    "type: project",
    `project_id: ${tree.id}`,
    `title: "${tree.name.replace(/"/g, '\\"')}"`,
    `progress: ${stats.progress_percent}%`,
    `created: ${createdStr}`,
    "tags:",
    "  - project-tracker",
    "---",
    "",
    `# 📁 ${tree.name}`,
    ""
  ];
  if (tree.description) lines.push(tree.description, "");
  lines.push(
    "## 📊 Podsumowanie postępu",
    `- **Postęp zadań:** ${stats.done}/${stats.total} (${stats.progress_percent}%)`,
    `- **Do zrobienia (TODO):** ${stats.todo} | **W trakcie:** ${stats.in_progress} | **Gotowe:** ${stats.done}`,
    "",
    "## 🧩 Moduły i zadania"
  );

  if (!tree.modules.length) {
    lines.push("_Brak modułów w projekcie._");
  } else {
    for (const mod of tree.modules) {
      lines.push(`### ${mod.name}`);
      if (!mod.tasks.length) {
        lines.push("- _Brak zadań_");
      }
      for (const t of mod.tasks) {
        const chk = t.status === "DONE" ? "x" : (t.status === "IN_PROGRESS" ? "/" : " ");
        lines.push(`- [${chk}] **${t.title}** (\`${t.status}\`)`);
        for (const s of t.subtasks) {
          lines.push(`  - [${s.is_done ? "x" : " "}] ${s.title}`);
        }
      }
      lines.push("");
    }
  }
  lines.push(
    "## 📝 Notatki projektowe",
    "",
    "Wpisz tutaj szczegółowe notatki, linki i dokumentację projektu...",
    ""
  );
  return lines.join("\n");
}

function generateTaskMarkdown(taskId) {
  const task = db.tasks.find(t => t.id === taskId);
  if (!task) return "";
  const mod = db.modules.find(m => m.id === task.module_id);
  const proj = db.projects.find(p => p.id === mod?.project_id);
  const subs = db.subtasks
    .filter(s => s.task_id === task.id)
    .slice()
    .sort((a, b) => (a.order_index - b.order_index) || (a.id - b.id));
  const priorityMap = { 1: "high", 2: "normal", 3: "low" };

  const lines = [
    "---",
    "type: task",
    `task_id: ${task.id}`,
    `project: "${(proj?.name || "").replace(/"/g, '\\"')}"`,
    `module: "${(mod?.name || "").replace(/"/g, '\\"')}"`,
    `status: ${task.status}`,
    `priority: ${priorityMap[task.priority] || "normal"}`,
    `created: ${formatDateTime(task.created_at)}`,
    "tags:",
    "  - project-tracker",
    "  - task",
    "---",
    "",
    `# ${task.title}`,
    "",
    `**Projekt:** [[${sanitizeFilename(proj?.name || "Projekt")}]] | **Moduł:** \`${mod?.name || ""}\` | **Status:** \`${task.status}\``,
    ""
  ];
  if (task.description) {
    lines.push("## Opis", task.description, "");
  }
  lines.push("## Podpunkty (Checklista)");
  if (subs.length) {
    for (const s of subs) {
      lines.push(`- [${s.is_done ? "x" : " "}] ${s.title}`);
    }
  } else {
    lines.push("- [ ] Przykładowy podpunkt");
  }
  lines.push("", "## 📝 Notatki i ustalenia", "", "");
  return lines.join("\n");
}

function getObsGitHubParams() {
  const owner = (config.obsOwner || config.owner || "").trim();
  const repo = (config.obsRepo || "").trim();
  const branch = (config.obsBranch || "main").trim();
  const token = (config.obsToken || config.token || "").trim();
  return { owner, repo, branch, token, ready: Boolean(config.obsMode === "github" && owner && repo && token) };
}

function updateObsidianNavBadge() {
  const el = document.getElementById("navObsidianVaultName");
  if (!el) return;
  const obsGh = getObsGitHubParams();
  if (config.obsMode === "github" && obsGh.ready) {
    el.textContent = obsGh.repo;
    el.className = "font-semibold text-emerald-300 hidden sm:inline";
  } else if (config.obsMode === "github") {
    el.textContent = "Skonfiguruj";
    el.className = "font-semibold text-amber-300 hidden sm:inline";
  } else {
    el.textContent = config.obsVaultName ? `Notatki (${config.obsVaultName})` : "Notatki";
    el.className = "font-semibold text-purple-200 hidden sm:inline";
  }
}

function onObsModeSelectChange() {
  const mode = document.getElementById("obsModeSelect").value;
  const ghFields = document.getElementById("obsGithubFields");
  if (mode === "github") ghFields.classList.remove("hidden");
  else ghFields.classList.add("hidden");
}

function openObsidianConfigModal() {
  document.getElementById("obsModeSelect").value = config.obsMode || "internal";
  document.getElementById("obsVaultNameInput").value = config.obsVaultName || "obsidian";
  document.getElementById("obsSubfolderInput").value = config.obsSubfolder ?? "ProjectTracker";
  document.getElementById("obsOwnerInput").value = config.obsOwner || "";
  document.getElementById("obsRepoInput").value = config.obsRepo || "";
  document.getElementById("obsBranchInput").value = config.obsBranch || "main";
  document.getElementById("obsTokenInput").value = config.obsToken || "";
  onObsModeSelectChange();
  openModal("obsidianConfigModal");
}

function submitObsidianConfig(e) {
  e.preventDefault();
  config.obsMode = document.getElementById("obsModeSelect").value;
  config.obsVaultName = document.getElementById("obsVaultNameInput").value.trim();
  config.obsSubfolder = document.getElementById("obsSubfolderInput").value.trim().replace(/^[/\\]+|[/\\]+$/g, "");
  config.obsOwner = document.getElementById("obsOwnerInput").value.trim();
  config.obsRepo = document.getElementById("obsRepoInput").value.trim();
  config.obsBranch = document.getElementById("obsBranchInput").value.trim() || "main";
  config.obsToken = document.getElementById("obsTokenInput").value.trim();
  saveConfig();
  closeModal("obsidianConfigModal");
  showToast("Zapisano ustawienia notatek / Obsidian");
}

async function openObsidianNoteModal(type, id) {
  if (!id) return;
  const item = type === "project" ? db.projects.find(p => p.id === id) : db.tasks.find(t => t.id === id);
  if (!item) return;

  const relPath = item.obsidian_note || getDefaultNoteRelPath(type, id);
  currentObsidianTarget = { type, id, remoteSha: null, relPath };

  document.getElementById("obsSyncSubtasksLabel").style.display = type === "task" ? "flex" : "none";
  document.getElementById("obsNoteModalTitle").textContent =
    type === "project" ? `🟣 Notatka projektu: ${item.name}` : `🟣 Notatka zadania: ${item.title}`;
  document.getElementById("obsNoteRelativePath").textContent = `Ścieżka: ${relPath}`;

  const obsGh = getObsGitHubParams();
  const storageHint = document.getElementById("obsStorageHint");
  const selectWrap = document.getElementById("obsExistingNoteSelectWrapper");
  const badge = document.getElementById("obsNoteStatusBadge");
  const createBtn = document.getElementById("obsCreateOrSyncBtn");
  const textarea = document.getElementById("obsNoteContentTextarea");

  let exists = false;
  let content = "";

  if (obsGh.ready) {
    storageHint.textContent = `Zapis w repo GitHub: ${obsGh.owner}/${obsGh.repo}`;
    selectWrap.classList.remove("hidden");
    selectWrap.classList.add("flex");
    textarea.value = "Ładowanie z GitHub...";
    openModal("obsidianNoteModal");

    try {
      const encoded = encodeGitHubPath(relPath);
      const [fileResp, treeResp] = await Promise.all([
        ghRequest(obsGh.owner, obsGh.repo, `/contents/${encoded}?ref=${encodeURIComponent(obsGh.branch)}`, {}, obsGh.token),
        ghRequest(obsGh.owner, obsGh.repo, `/git/trees/${encodeURIComponent(obsGh.branch)}?recursive=1`, {}, obsGh.token)
      ]);
      if (fileResp.ok) {
        const fj = await fileResp.json();
        exists = true;
        content = base64ToUtf8(fj.content || "");
        currentObsidianTarget.remoteSha = fj.sha;
      }
      if (treeResp.ok) {
        const tj = await treeResp.json();
        const mdFiles = (tj.tree || [])
          .filter(n => n.type === "blob" && n.path.toLowerCase().endsWith(".md") && !n.path.startsWith("."))
          .map(n => n.path)
          .sort((a, b) => a.localeCompare(b));
        const selectEl = document.getElementById("obsExistingNoteSelect");
        selectEl.innerHTML = `<option value="">🔗 podepnij plik .md z Vaulta...</option>` +
          mdFiles.slice(0, 500).map(n =>
            `<option value="${escapeHtml(n)}" ${n === relPath ? "selected" : ""}>${escapeHtml(n)}</option>`
          ).join("");
      }
    } catch (err) {
      showToast("Błąd odczytu pliku z repo Vaulta", true);
    }
  } else {
    storageHint.textContent = "Zapis wewnątrz bazy trackera (synchronizowane z GitHubem)";
    selectWrap.classList.add("hidden");
    selectWrap.classList.remove("flex");
    const noteKey = `${type}:${id}`;
    if (db.notes[noteKey]) {
      exists = true;
      content = db.notes[noteKey].content || "";
    }
    openModal("obsidianNoteModal");
  }

  textarea.value = content;
  if (exists) {
    badge.textContent = obsGh.ready ? "Plik istnieje w repo Vaulta" : "Notatka zapisana";
    badge.className = "text-[11px] px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30";
    createBtn.textContent = "✨ Wczytaj szablon jeśli pusto";
  } else {
    badge.textContent = "Jeszcze nie utworzono";
    badge.className = "text-[11px] px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/30";
    createBtn.textContent = "✨ Utwórz szablon .md";
  }

  const openLink = document.getElementById("obsOpenInAppLink");
  const uri = buildObsidianUri(relPath);
  if (uri) {
    openLink.href = uri;
    openLink.classList.remove("hidden");
  } else {
    openLink.classList.add("hidden");
  }
}

async function initOrRegenerateObsidianNote(overwriteTemplate = false) {
  const { type, id } = currentObsidianTarget;
  if (!type || !id) return;
  const textarea = document.getElementById("obsNoteContentTextarea");
  if (!overwriteTemplate && textarea.value.trim()) {
    showToast("Notatka ma już treść — użyj „Odśwież szablon”, aby nadpisać");
    return;
  }
  const md = type === "project" ? generateProjectMarkdown(id) : generateTaskMarkdown(id);
  textarea.value = md;
  await saveObsidianNoteContent();
}

async function onSelectExistingVaultNote(selectedRelPath) {
  if (!selectedRelPath) return;
  const { type, id } = currentObsidianTarget;
  const item = type === "project" ? db.projects.find(p => p.id === id) : db.tasks.find(t => t.id === id);
  if (!item) return;
  item.obsidian_note = selectedRelPath;
  commitLocalMutation();
  await openObsidianNoteModal(type, id);
  showToast(`Podpięto notatkę: ${selectedRelPath}`);
}

async function saveObsidianNoteContent() {
  const { type, id, relPath } = currentObsidianTarget;
  if (!type || !id) return;
  const item = type === "project" ? db.projects.find(p => p.id === id) : db.tasks.find(t => t.id === id);
  if (!item) return;

  const content = document.getElementById("obsNoteContentTextarea").value;
  const syncSubtasks = document.getElementById("obsSyncSubtasksCheckbox").checked;
  const targetPath = item.obsidian_note || relPath || getDefaultNoteRelPath(type, id);

  const btn = document.getElementById("obsSaveNoteBtn");
  btn.disabled = true;
  btn.textContent = "⏳ Zapisywanie...";

  try {
    const obsGh = getObsGitHubParams();
    if (obsGh.ready) {
      const encoded = encodeGitHubPath(targetPath);
      const body = {
        message: `obsidian: update ${targetPath}`,
        content: utf8ToBase64(content),
        branch: obsGh.branch
      };
      if (currentObsidianTarget.remoteSha) {
        body.sha = currentObsidianTarget.remoteSha;
      }
      const resp = await ghRequest(obsGh.owner, obsGh.repo, `/contents/${encoded}`, {
        method: "PUT",
        body: JSON.stringify(body)
      }, obsGh.token);
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        throw new Error(err.message || `HTTP ${resp.status}`);
      }
      const resJson = await resp.json();
      currentObsidianTarget.remoteSha = resJson.content?.sha || currentObsidianTarget.remoteSha;
    }

    // Zawsze zapisz też kopię w db.notes oraz przypiętą ścieżkę
    db.notes[`${type}:${id}`] = { relative_path: targetPath, content };
    item.obsidian_note = targetPath;

    // Synchronizacja checkboxów - [x] z podpunktami zadania
    if (type === "task" && syncSubtasks) {
      const regex = /^\s*-\s*\[([ xX])\]\s+(.+)$/gm;
      let match;
      const taskSubs = db.subtasks.filter(s => s.task_id === id);
      const byTitle = new Map(taskSubs.map(s => [s.title.trim().toLowerCase(), s]));
      while ((match = regex.exec(content)) !== null) {
        const isChecked = match[1].toLowerCase() === "x";
        const title = match[2].trim();
        if (!title || title === "Przykładowy podpunkt") continue;
        const foundSub = byTitle.get(title.toLowerCase());
        if (foundSub) foundSub.is_done = isChecked;
      }
    }

    commitLocalMutation();
    const badge = document.getElementById("obsNoteStatusBadge");
    badge.textContent = obsGh.ready ? "Zapisano w repo Vaulta" : "Zapisano";
    badge.className = "text-[11px] px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30";
    showToast(obsGh.ready ? "Zapisano plik .md w repo Obsidian!" : "Zapisano notatkę!");
  } catch (err) {
    showToast(`Błąd zapisu notatki: ${err.message}`, true);
  } finally {
    btn.disabled = false;
    btn.textContent = "💾 Zapisz notatkę";
  }
}

// --- UI & MOBILE NAVIGATION HELPERS ---
function includeArchived() {
  return document.getElementById("toggleArchived").checked;
}

function formatDateTime(isoString) {
  if (!isoString) return "—";
  const normalized = isoString.endsWith("Z") || isoString.includes("+") ? isoString : isoString + "Z";
  const d = new Date(normalized);
  if (isNaN(d.getTime())) return isoString;
  return d.toLocaleString("pl-PL", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  });
}

let toastTimer = null;
function showToast(msg, isError = false) {
  const toast = document.getElementById("toast");
  const text = document.getElementById("toastText");
  text.textContent = msg;
  toast.className = `fixed bottom-5 right-4 left-4 sm:left-auto sm:right-5 px-4 py-2.5 rounded-xl shadow-xl text-sm flex items-center justify-center sm:justify-start gap-2 z-50 border ${
    isError ? "bg-rose-950/95 border-rose-700 text-rose-200" : "bg-slate-800/95 border-slate-700 text-white"
  }`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.classList.add("hidden");
  }, 3200);
}

function openModal(id) {
  const el = document.getElementById(id);
  el.classList.remove("hidden");
  el.classList.add("flex");
}

function closeModal(id) {
  const el = document.getElementById(id);
  el.classList.add("hidden");
  el.classList.remove("flex");
}

function applyMobileLayout() {
  const sidebar = document.getElementById("projectsSidebar");
  const main = document.getElementById("projectMain");
  const backBar = document.getElementById("mobileBackBar");
  const hint = document.getElementById("mobileProjectsCountHint");

  if (hint) hint.textContent = `${projects.length} projektów`;

  if (mobileView === "detail" && activeProjectData) {
    sidebar.classList.add("mobile-hidden");
    main.classList.remove("mobile-hidden");
    backBar.classList.remove("hidden");
  } else {
    sidebar.classList.remove("mobile-hidden");
    if (projects.length > 0) {
      main.classList.add("mobile-hidden");
    } else {
      main.classList.remove("mobile-hidden");
    }
    backBar.classList.add("hidden");
  }
}

function showMobileProjectsList() {
  mobileView = "projects";
  applyMobileLayout();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

// --- REORDERING (ARROWS & DRAG-AND-DROP) ---
function moveArrayItem(arr, fromIndex, toIndex) {
  const copy = [...arr];
  const [item] = copy.splice(fromIndex, 1);
  copy.splice(toIndex, 0, item);
  return copy;
}

function applyOrderIds(collection, orderedIds, extraUpdater = null) {
  orderedIds.forEach((id, idx) => {
    const item = collection.find(x => x.id === id);
    if (item) {
      item.order_index = idx;
      if (extraUpdater) extraUpdater(item);
    }
  });
  commitLocalMutation();
}

function moveProjectByArrow(projectId, direction, isArchivedList = false) {
  const list = projects.filter(p => Boolean(p.is_archived) === Boolean(isArchivedList));
  const idx = list.findIndex(p => p.id === projectId);
  const targetIdx = idx + direction;
  if (idx < 0 || targetIdx < 0 || targetIdx >= list.length) return;
  const reordered = moveArrayItem(list, idx, targetIdx).map(p => p.id);
  applyOrderIds(db.projects, reordered);
}

function moveModuleByArrow(moduleId, direction) {
  if (!activeProjectData) return;
  const list = activeProjectData.modules;
  const idx = list.findIndex(m => m.id === moduleId);
  const targetIdx = idx + direction;
  if (idx < 0 || targetIdx < 0 || targetIdx >= list.length) return;
  const reordered = moveArrayItem(list, idx, targetIdx).map(m => m.id);
  applyOrderIds(db.modules, reordered);
}

function moveTaskByArrow(moduleId, taskId, direction) {
  if (!activeProjectData) return;
  const mod = activeProjectData.modules.find(m => m.id === moduleId);
  if (!mod) return;
  const idx = mod.tasks.findIndex(t => t.id === taskId);
  const targetIdx = idx + direction;
  if (idx < 0 || targetIdx < 0 || targetIdx >= mod.tasks.length) return;
  const reordered = moveArrayItem(mod.tasks, idx, targetIdx).map(t => t.id);
  applyOrderIds(db.tasks, reordered, (t) => { t.module_id = moduleId; });
}

function moveSubtaskByArrow(taskId, subtaskId, direction) {
  if (!activeProjectData) return;
  let targetTask = null;
  for (const m of activeProjectData.modules) {
    const t = m.tasks.find(x => x.id === taskId);
    if (t) { targetTask = t; break; }
  }
  if (!targetTask) return;
  const idx = targetTask.subtasks.findIndex(s => s.id === subtaskId);
  const targetIdx = idx + direction;
  if (idx < 0 || targetIdx < 0 || targetIdx >= targetTask.subtasks.length) return;
  const reordered = moveArrayItem(targetTask.subtasks, idx, targetIdx).map(s => s.id);
  applyOrderIds(db.subtasks, reordered);
}

function onDragStartItem(ev, type, id, sourceModuleId = null, sourceTaskId = null) {
  ev.stopPropagation();
  dragState = { type, id, sourceModuleId, sourceTaskId };
  ev.dataTransfer.effectAllowed = "move";
  ev.dataTransfer.setData("text/plain", `${type}:${id}`);
  setTimeout(() => ev.target.classList?.add("dragging-item"), 0);
}

function onDragEndItem(ev) {
  ev.stopPropagation();
  ev.target.classList?.remove("dragging-item");
  document.querySelectorAll(".drag-over-target").forEach(el => el.classList.remove("drag-over-target"));
  dragState = { type: null, id: null, sourceModuleId: null, sourceTaskId: null };
}

function onDragOverItem(ev, acceptType) {
  if (!dragState.type) return;
  if (dragState.type === acceptType || (dragState.type === "task" && acceptType === "module-dropzone")) {
    ev.preventDefault();
    ev.stopPropagation();
    ev.dataTransfer.dropEffect = "move";
    ev.currentTarget.classList.add("drag-over-target");
  }
}

function onDragLeaveItem(ev) {
  ev.currentTarget.classList.remove("drag-over-target");
}

function onDropProject(ev, targetProjectId, isArchivedList) {
  ev.preventDefault();
  ev.stopPropagation();
  ev.currentTarget.classList.remove("drag-over-target");
  if (dragState.type !== "project" || dragState.id === targetProjectId) return;

  const list = projects.filter(p => Boolean(p.is_archived) === Boolean(isArchivedList));
  const fromIdx = list.findIndex(p => p.id === dragState.id);
  const toIdx = list.findIndex(p => p.id === targetProjectId);
  if (fromIdx < 0 || toIdx < 0) return;
  const reordered = moveArrayItem(list, fromIdx, toIdx).map(p => p.id);
  applyOrderIds(db.projects, reordered);
}

function onDropModule(ev, targetModuleId) {
  ev.preventDefault();
  ev.stopPropagation();
  ev.currentTarget.classList.remove("drag-over-target");

  if (dragState.type === "task") {
    moveTaskToModuleViaDrop(dragState.id, targetModuleId, null);
    return;
  }
  if (dragState.type !== "module" || dragState.id === targetModuleId || !activeProjectData) return;
  const list = activeProjectData.modules;
  const fromIdx = list.findIndex(m => m.id === dragState.id);
  const toIdx = list.findIndex(m => m.id === targetModuleId);
  if (fromIdx < 0 || toIdx < 0) return;
  const reordered = moveArrayItem(list, fromIdx, toIdx).map(m => m.id);
  applyOrderIds(db.modules, reordered);
}

function onDropTask(ev, targetModuleId, targetTaskId) {
  ev.preventDefault();
  ev.stopPropagation();
  ev.currentTarget.classList.remove("drag-over-target");
  if (dragState.type !== "task") return;
  moveTaskToModuleViaDrop(dragState.id, targetModuleId, targetTaskId);
}

function moveTaskToModuleViaDrop(draggedTaskId, targetModuleId, targetTaskId = null) {
  if (!activeProjectData) return;
  const targetMod = activeProjectData.modules.find(m => m.id === targetModuleId);
  if (!targetMod) return;
  const currentIds = targetMod.tasks.map(t => t.id).filter(id => id !== draggedTaskId);
  if (targetTaskId && currentIds.includes(targetTaskId)) {
    currentIds.splice(currentIds.indexOf(targetTaskId), 0, draggedTaskId);
  } else {
    currentIds.push(draggedTaskId);
  }
  applyOrderIds(db.tasks, currentIds, (t) => { t.module_id = targetModuleId; });
  showToast("Zmieniono położenie zadania");
}

function onDropSubtask(ev, targetTaskId, targetSubtaskId) {
  ev.preventDefault();
  ev.stopPropagation();
  ev.currentTarget.classList.remove("drag-over-target");
  if (dragState.type !== "subtask" || dragState.sourceTaskId !== targetTaskId || dragState.id === targetSubtaskId) return;

  let targetTask = null;
  for (const m of activeProjectData.modules) {
    const t = m.tasks.find(x => x.id === targetTaskId);
    if (t) { targetTask = t; break; }
  }
  if (!targetTask) return;
  const fromIdx = targetTask.subtasks.findIndex(s => s.id === dragState.id);
  const toIdx = targetTask.subtasks.findIndex(s => s.id === targetSubtaskId);
  if (fromIdx < 0 || toIdx < 0) return;
  const reordered = moveArrayItem(targetTask.subtasks, fromIdx, toIdx).map(s => s.id);
  applyOrderIds(db.subtasks, reordered);
}

// --- RENDERING ---
function onToggleArchivedChange() {
  if (!includeArchived() && activeProjectData?.is_archived) {
    activeProjectId = null;
    activeProjectData = null;
    mobileView = "projects";
  }
  refreshUI();
  if (includeArchived()) {
    const archivedCount = projects.filter(p => p.is_archived).length;
    showToast(`Widok archiwum włączony (zarchiwizowane projekty: ${archivedCount})`);
  } else {
    showToast("Ukryto zarchiwizowane elementy");
  }
}

function renderProjectCardItem(p, idx, totalLen) {
  const isSelected = p.id === activeProjectId;
  const pct = p.stats?.progress_percent ?? 0;
  const createdDate = formatDateTime(p.created_at);

  return `
    <div draggable="true"
         ondragstart="onDragStartItem(event, 'project', ${p.id})"
         ondragend="onDragEndItem(event)"
         ondragover="onDragOverItem(event, 'project')"
         ondragleave="onDragLeaveItem(event)"
         ondrop="onDropProject(event, ${p.id}, ${Boolean(p.is_archived)})"
         onclick="selectProject(${p.id}, true)"
         class="p-3.5 rounded-xl border transition cursor-pointer ${
           isSelected
             ? "bg-indigo-950/60 border-indigo-500/80 shadow-md"
             : p.is_archived
               ? "bg-amber-950/15 border-amber-500/30 hover:border-amber-500/60"
               : "bg-slate-950/60 border-slate-800 hover:border-slate-700"
         }">
      <div class="flex items-start justify-between gap-2">
        <div class="flex items-start gap-2 min-w-0">
          <span title="Przeciągnij projekt" class="hidden sm:inline text-slate-500 hover:text-slate-300 cursor-grab select-none text-xs pt-0.5">⋮⋮</span>
          <div class="min-w-0">
            <div class="flex items-center gap-1.5">
              <h4 class="text-sm font-semibold text-white truncate">${escapeHtml(p.name)}</h4>
              ${p.obsidian_note ? `<span title="Podpięta notatka" class="text-xs">🟣</span>` : ""}
              ${p.is_archived ? `<span class="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30 shrink-0">Archiwum</span>` : ""}
            </div>
            ${p.description ? `<p class="text-xs text-slate-400 line-clamp-1 mt-0.5">${escapeHtml(p.description)}</p>` : ""}
          </div>
        </div>
        <span class="text-xs font-mono font-semibold ${pct === 100 && p.stats.total > 0 ? "text-emerald-400" : "text-indigo-400"} shrink-0">${pct}%</span>
      </div>

      <div class="w-full h-1.5 bg-slate-800 rounded-full overflow-hidden mt-2.5">
        <div class="h-full ${pct === 100 && p.stats.total > 0 ? "bg-emerald-500" : "bg-indigo-500"} transition-all duration-300" style="width: ${pct}%"></div>
      </div>

      <div class="flex items-center justify-between text-[11px] text-slate-400 mt-2">
        <span>Zadania: <strong class="text-slate-200">${p.stats.done}/${p.stats.total}</strong></span>
        <span>Pozostało: ${p.stats.remaining}</span>
      </div>

      <div class="flex items-center justify-between text-[11px] text-slate-500 mt-1.5 pt-1.5 border-t border-slate-800/70">
        <span>📅 ${createdDate}</span>
        <div class="flex items-center gap-1" onclick="event.stopPropagation()">
          <button onclick="moveProjectByArrow(${p.id}, -1, ${Boolean(p.is_archived)})" ${idx === 0 ? "disabled" : ""} title="Przesuń wyżej" class="px-1.5 py-1 rounded hover:bg-slate-800 text-slate-400 disabled:opacity-25 text-[11px]">▲</button>
          <button onclick="moveProjectByArrow(${p.id}, 1, ${Boolean(p.is_archived)})" ${idx === totalLen - 1 ? "disabled" : ""} title="Przesuń niżej" class="px-1.5 py-1 rounded hover:bg-slate-800 text-slate-400 disabled:opacity-25 text-[11px]">▼</button>
          ${p.is_archived ? `
            <button onclick="quickRestoreProject(${p.id})" class="px-2 py-1 rounded bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 text-[11px] font-medium transition">
              Przywróć
            </button>
          ` : ""}
          <button onclick="quickDeleteProject(${p.id})" title="Usuń projekt" class="px-1.5 py-1 rounded hover:bg-rose-950 text-slate-500 hover:text-rose-300 text-xs transition">
            🗑️
          </button>
        </div>
      </div>
    </div>
  `;
}

function renderProjectsList() {
  const activeContainer = document.getElementById("projectsList");
  const archivedSection = document.getElementById("archivedProjectsSection");
  const archivedContainer = document.getElementById("archivedProjectsList");

  const activeProjects = projects.filter(p => !p.is_archived);
  const archivedProjects = projects.filter(p => p.is_archived);

  document.getElementById("projectsCount").textContent = activeProjects.length;

  // Podpowiedzi w Szybkim dodawaniu
  const datalist = document.getElementById("qaProjectSuggestions");
  if (datalist) {
    datalist.innerHTML = activeProjects.map(p => `<option value="${escapeHtml(p.name)}"></option>`).join("");
  }

  if (!activeProjects.length) {
    activeContainer.innerHTML = `<div class="text-xs text-slate-500 py-4 text-center">Brak aktywnych projektów. Kliknij „+ Projekt” lub zaimportuj dane z <code>projects.db</code>.</div>`;
  } else {
    activeContainer.innerHTML = activeProjects.map((p, i) => renderProjectCardItem(p, i, activeProjects.length)).join("");
  }

  if (includeArchived()) {
    archivedSection.classList.remove("hidden");
    document.getElementById("archivedProjectsCount").textContent = archivedProjects.length;
    if (!archivedProjects.length) {
      archivedContainer.innerHTML = `<div class="text-xs text-slate-500 py-3 text-center">Brak zarchiwizowanych projektów.</div>`;
    } else {
      archivedContainer.innerHTML = archivedProjects.map((p, i) => renderProjectCardItem(p, i, archivedProjects.length)).join("");
    }
  } else {
    archivedSection.classList.add("hidden");
  }
}

function selectProject(projectId, switchMobile = false) {
  activeProjectId = projectId;
  activeProjectData = queryProjectTree(projectId, includeArchived());
  if (switchMobile && activeProjectData) {
    mobileView = "detail";
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
  renderProjectsList();
  renderProjectTree();
  applyMobileLayout();
}

function renderProjectTree() {
  const emptyState = document.getElementById("emptyState");
  const projectView = document.getElementById("projectView");

  if (!activeProjectData) {
    emptyState.classList.remove("hidden");
    projectView.classList.add("hidden");
    return;
  }

  emptyState.classList.add("hidden");
  projectView.classList.remove("hidden");

  const isArchived = Boolean(activeProjectData.is_archived);
  document.getElementById("activeProjectName").textContent = activeProjectData.name;
  document.getElementById("activeProjectDesc").textContent = activeProjectData.description || "Brak opisu projektu";
  document.getElementById("activeProjectDate").textContent = `📅 Utworzono: ${formatDateTime(activeProjectData.created_at)}`;

  const obsBadge = document.getElementById("activeProjectObsidianBadge");
  if (activeProjectData.obsidian_note) {
    obsBadge.classList.remove("hidden");
    obsBadge.title = activeProjectData.obsidian_note;
  } else {
    obsBadge.classList.add("hidden");
  }

  const badge = document.getElementById("activeProjectArchivedBadge");
  const archiveBtn = document.getElementById("archiveProjectBtn");
  if (isArchived) {
    badge.classList.remove("hidden");
    archiveBtn.textContent = "Przywróć";
  } else {
    badge.classList.add("hidden");
    archiveBtn.textContent = "Archiwizuj";
  }

  const stats = activeProjectData.stats;
  document.getElementById("overallProgressPercent").textContent = `${stats.progress_percent}%`;
  document.getElementById("overallProgressBar").style.width = `${stats.progress_percent}%`;
  document.getElementById("overallProgressSummaryText").textContent =
    `Moduły: ${stats.modules_count} • Ukończono ${stats.done} z ${stats.total} zadań (pozostało: ${stats.remaining})`;

  document.getElementById("statTotalTasks").textContent = stats.total;
  document.getElementById("statTodoTasks").textContent = stats.todo;
  document.getElementById("statInProgressTasks").textContent = stats.in_progress;
  document.getElementById("statDoneTasks").textContent = stats.done;

  const subtasksBox = document.getElementById("overallSubtasksContainer");
  if (stats.subtasks_total > 0) {
    subtasksBox.classList.remove("hidden");
    document.getElementById("overallSubtasksText").textContent =
      `${stats.subtasks_done}/${stats.subtasks_total} (${stats.subtasks_percent}%)`;
    document.getElementById("overallSubtasksBar").style.width = `${stats.subtasks_percent}%`;
  } else {
    subtasksBox.classList.add("hidden");
  }

  const modulesContainer = document.getElementById("modulesContainer");
  if (!activeProjectData.modules.length) {
    modulesContainer.innerHTML = `
      <div class="bg-slate-900/50 border border-dashed border-slate-800 rounded-xl p-8 text-center">
        <p class="text-sm text-slate-400 mb-3">Ten projekt nie ma jeszcze żadnych modułów.</p>
        <button onclick="openModal('moduleModal')" class="px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium">
          + Dodaj pierwszy moduł
        </button>
      </div>
    `;
    return;
  }

  const totalMods = activeProjectData.modules.length;
  modulesContainer.innerHTML = activeProjectData.modules.map((mod, modIdx) => {
    const modPct = mod.stats.progress_percent;
    const modDone = mod.stats.done;
    const modTotal = mod.stats.total;
    return `
      <section draggable="true"
               ondragstart="onDragStartItem(event, 'module', ${mod.id})"
               ondragend="onDragEndItem(event)"
               ondragover="onDragOverItem(event, 'module'); onDragOverItem(event, 'module-dropzone')"
               ondragleave="onDragLeaveItem(event)"
               ondrop="onDropModule(event, ${mod.id})"
               class="bg-slate-900 border ${mod.is_archived ? "border-amber-500/30" : "border-slate-800"} rounded-xl overflow-hidden transition">
        <div class="px-4 sm:px-5 py-3.5 bg-slate-900 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2.5">
          <div class="flex flex-wrap items-center gap-2">
            <span title="Przeciągnij moduł" class="hidden sm:inline text-slate-500 hover:text-slate-300 cursor-grab select-none text-sm">⋮⋮</span>
            <h3 class="text-sm font-bold text-white">${escapeHtml(mod.name)}</h3>
            <span class="text-xs px-2 py-0.5 rounded-full bg-slate-800 text-slate-300">
              ${modDone}/${modTotal} (${modPct}%)
            </span>
            ${mod.is_archived ? `<span class="text-[11px] px-2 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30">🗄️ Archiwum</span>` : ""}
          </div>
          <div class="flex flex-wrap items-center gap-1.5">
            <button onclick="moveModuleByArrow(${mod.id}, -1)" ${modIdx === 0 ? "disabled" : ""} title="Wyżej" class="px-2 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 disabled:opacity-30 text-xs">▲</button>
            <button onclick="moveModuleByArrow(${mod.id}, 1)" ${modIdx === totalMods - 1 ? "disabled" : ""} title="Niżej" class="px-2 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 disabled:opacity-30 text-xs">▼</button>
            <button onclick="openTaskModal(${mod.id})" class="px-2.5 py-1.5 rounded-lg bg-indigo-600/20 hover:bg-indigo-600/30 text-indigo-300 border border-indigo-500/30 text-xs font-medium transition">
              + Zadanie
            </button>
            <button onclick="openEditModuleModal(${mod.id})" title="Edytuj moduł" class="px-2 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs transition">
              ✏️
            </button>
            <button onclick="toggleArchiveModule(${mod.id}, ${!mod.is_archived})" class="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs transition">
              ${mod.is_archived ? "Przywróć" : "📦"}
            </button>
            <button onclick="deleteModule(${mod.id})" title="Usuń moduł" class="px-2 py-1.5 rounded-lg bg-slate-800 hover:bg-rose-950 text-slate-400 hover:text-rose-300 text-xs transition">
              🗑️
            </button>
          </div>
        </div>

        <div class="w-full h-1 bg-slate-800">
          <div class="h-full ${modPct === 100 && modTotal > 0 ? "bg-emerald-500" : "bg-indigo-500"} transition-all duration-300" style="width: ${modPct}%"></div>
        </div>

        <div class="p-3 sm:p-4 space-y-3">
          ${mod.tasks.length === 0
            ? `<p class="text-xs text-slate-500 text-center py-4 border border-dashed border-slate-800 rounded-lg">Brak zadań w tym module. Dodaj zadanie albo przenieś je tutaj z innego modułu.</p>`
            : mod.tasks.map((task, tIdx) => renderTaskCard(mod.id, task, tIdx, mod.tasks.length)).join("")
          }
        </div>
      </section>
    `;
  }).join("");
}

function renderTaskCard(moduleId, task, taskIdx, totalTasksInMod) {
  const priorityBadge = {
    1: `<span class="text-[11px] px-2 py-0.5 rounded bg-rose-500/20 text-rose-300 border border-rose-500/30">🔥 Wysoki</span>`,
    2: `<span class="text-[11px] px-2 py-0.5 rounded bg-sky-500/20 text-sky-300 border border-sky-500/30">⚡ Normalny</span>`,
    3: `<span class="text-[11px] px-2 py-0.5 rounded bg-slate-700/60 text-slate-300 border border-slate-600">🌱 Niski</span>`
  }[task.priority] || "";

  const statusColors = {
    TODO: "bg-slate-800 text-slate-200 border-slate-700",
    IN_PROGRESS: "bg-amber-500/20 text-amber-300 border-amber-500/40",
    DONE: "bg-emerald-500/20 text-emerald-300 border-emerald-500/40"
  }[task.status] || "bg-slate-800 text-slate-200 border-slate-700";

  const subtasksDone = task.subtasks.filter(s => s.is_done).length;
  const createdDate = formatDateTime(task.created_at);
  const completedDate = task.completed_at ? formatDateTime(task.completed_at) : null;

  return `
    <div draggable="true"
         ondragstart="onDragStartItem(event, 'task', ${task.id}, ${moduleId})"
         ondragend="onDragEndItem(event)"
         ondragover="onDragOverItem(event, 'task')"
         ondragleave="onDragLeaveItem(event)"
         ondrop="onDropTask(event, ${moduleId}, ${task.id})"
         class="p-3.5 sm:p-4 rounded-xl bg-slate-950/70 border ${task.is_archived ? "border-amber-500/30" : "border-slate-800/90 hover:border-slate-700/80"} transition">
      <div class="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
        <div class="flex items-start gap-2">
          <span title="Przeciągnij zadanie" class="hidden sm:inline text-slate-500 hover:text-slate-300 cursor-grab select-none text-sm pt-0.5">⋮⋮</span>
          <div class="space-y-1 min-w-0">
            <div class="flex flex-wrap items-center gap-2">
              <span class="text-sm font-semibold ${task.status === "DONE" ? "line-through text-slate-400" : "text-white"}">
                ${escapeHtml(task.title)}
              </span>
              ${priorityBadge}
              ${task.obsidian_note ? `<span class="text-[11px] px-2 py-0.5 rounded bg-purple-500/20 text-purple-300 border border-purple-500/30">🟣 .md</span>` : ""}
              ${task.is_archived ? `<span class="text-[11px] px-2 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30">🗄️ Archiwum</span>` : ""}
            </div>
            ${task.description ? `<p class="text-xs text-slate-400">${escapeHtml(task.description)}</p>` : ""}
            <div class="flex flex-wrap items-center gap-3 text-[11px] text-slate-500 pt-1">
              <span>📅 ${createdDate}</span>
              ${completedDate ? `<span class="text-emerald-400/90">✅ ${completedDate}</span>` : ""}
            </div>
          </div>
        </div>

        <div class="flex flex-wrap items-center gap-1.5 shrink-0">
          <button onclick="moveTaskByArrow(${moduleId}, ${task.id}, -1)" ${taskIdx === 0 ? "disabled" : ""} title="Wyżej" class="px-2 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-slate-300 disabled:opacity-25 border border-slate-800 text-xs">▲</button>
          <button onclick="moveTaskByArrow(${moduleId}, ${task.id}, 1)" ${taskIdx === totalTasksInMod - 1 ? "disabled" : ""} title="Niżej" class="px-2 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-slate-300 disabled:opacity-25 border border-slate-800 text-xs">▼</button>

          <select onchange="changeTaskStatus(${task.id}, this.value)"
                  class="text-xs px-2.5 py-1.5 rounded-lg border font-medium focus:outline-none ${statusColors}">
            <option value="TODO" ${task.status === "TODO" ? "selected" : ""}>TODO</option>
            <option value="IN_PROGRESS" ${task.status === "IN_PROGRESS" ? "selected" : ""}>W trakcie</option>
            <option value="DONE" ${task.status === "DONE" ? "selected" : ""}>Gotowe</option>
          </select>

          <button onclick="openObsidianNoteModal('task', ${task.id})"
                  title="Notatka zadania (.md)"
                  class="px-2.5 py-1.5 rounded-lg bg-purple-950/70 hover:bg-purple-900/80 text-purple-200 border border-purple-700/50 text-xs font-medium transition">
            🟣
          </button>

          <button onclick="openEditTaskModal(${task.id})"
                  title="Edytuj lub przenieś zadanie"
                  class="px-2 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-800 text-xs">
            ✏️
          </button>

          <button onclick="toggleArchiveTask(${task.id}, ${!task.is_archived})"
                  title="${task.is_archived ? "Przywróć zadanie" : "Archiwizuj zadanie"}"
                  class="px-2 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-800 text-xs">
            ${task.is_archived ? "Przywróć" : "📦"}
          </button>

          <button onclick="deleteTask(${task.id})"
                  title="Usuń zadanie"
                  class="px-2 py-1.5 rounded-lg bg-slate-900 hover:bg-rose-950 text-slate-400 hover:text-rose-300 border border-slate-800 text-xs">
            🗑️
          </button>
        </div>
      </div>

      <!-- Subtasks -->
      <div class="mt-3 pt-3 border-t border-slate-800/80">
        <div class="flex items-center justify-between mb-2">
          <span class="text-[11px] font-medium text-slate-400">
            Podpunkty (${subtasksDone}/${task.subtasks.length})
          </span>
        </div>

        <div class="space-y-1.5 mb-2.5">
          ${task.subtasks.map((sub, sIdx) => `
            <div draggable="true"
                 ondragstart="onDragStartItem(event, 'subtask', ${sub.id}, ${moduleId}, ${task.id})"
                 ondragend="onDragEndItem(event)"
                 ondragover="onDragOverItem(event, 'subtask')"
                 ondragleave="onDragLeaveItem(event)"
                 ondrop="onDropSubtask(event, ${task.id}, ${sub.id})"
                 class="flex items-center justify-between gap-2 group py-1 px-1.5 rounded-lg hover:bg-slate-900/60 transition">
              <div class="flex items-center gap-2 flex-1 min-w-0">
                <span title="Przeciągnij podpunkt" class="hidden sm:inline text-slate-600 hover:text-slate-400 cursor-grab select-none text-xs">⋮⋮</span>
                <label class="flex items-center gap-2.5 text-sm sm:text-xs cursor-pointer flex-1 min-w-0">
                  <input type="checkbox" ${sub.is_done ? "checked" : ""}
                         onchange="toggleSubtask(${sub.id})"
                         class="w-4 h-4 sm:w-3.5 sm:h-3.5 rounded bg-slate-900 border-slate-700 text-indigo-500 focus:ring-indigo-500 shrink-0" />
                  <span class="${sub.is_done ? "line-through text-slate-500" : "text-slate-200 group-hover:text-white"} break-words">
                    ${escapeHtml(sub.title)}
                  </span>
                </label>
              </div>
              <div class="flex items-center gap-1 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition shrink-0">
                <button onclick="moveSubtaskByArrow(${task.id}, ${sub.id}, -1)" ${sIdx === 0 ? "disabled" : ""} title="Wyżej" class="text-[11px] text-slate-400 hover:text-white disabled:opacity-25 px-1 py-0.5">▲</button>
                <button onclick="moveSubtaskByArrow(${task.id}, ${sub.id}, 1)" ${sIdx === task.subtasks.length - 1 ? "disabled" : ""} title="Niżej" class="text-[11px] text-slate-400 hover:text-white disabled:opacity-25 px-1 py-0.5">▼</button>
                <button onclick="openEditSubtaskModal(${sub.id})" title="Edytuj podpunkt" class="text-xs text-slate-400 hover:text-indigo-300 px-1 py-0.5">
                  ✏️
                </button>
                <button onclick="deleteSubtask(${sub.id})" title="Usuń podpunkt" class="text-xs text-slate-500 hover:text-rose-400 px-1 py-0.5">
                  ✕
                </button>
              </div>
            </div>
          `).join("")}
        </div>

        <form onsubmit="submitNewSubtask(event, ${task.id})" class="flex gap-2">
          <input type="text" placeholder="+ Dodaj podpunkt..." required
                 class="flex-1 px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-800 text-base sm:text-xs text-white placeholder-slate-500 focus:outline-none focus:border-indigo-500" />
          <button type="submit" class="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-medium shrink-0">
            Dodaj
          </button>
        </form>
      </div>
    </div>
  `;
}

// --- CRUD ACTIONS ---
function submitNewProject(e) {
  e.preventDefault();
  const name = document.getElementById("projNameInput").value.trim();
  const description = document.getElementById("projDescInput").value.trim() || null;
  if (!name) return;

  const nextOrder = db.projects.reduce((mx, p) => Math.max(mx, p.order_index), -1) + 1;
  const created = {
    id: db.next_ids.project++,
    name,
    description,
    order_index: nextOrder,
    obsidian_note: null,
    is_archived: false,
    created_at: new Date().toISOString()
  };
  db.projects.push(created);

  document.getElementById("projNameInput").value = "";
  document.getElementById("projDescInput").value = "";
  closeModal("projectModal");
  activeProjectId = created.id;
  mobileView = "detail";
  commitLocalMutation();
  showToast("Utworzono projekt");
}

function toggleArchiveActiveProject() {
  if (!activeProjectId) return;
  const proj = db.projects.find(p => p.id === activeProjectId);
  if (!proj) return;
  proj.is_archived = !proj.is_archived;
  if (proj.is_archived && !includeArchived()) {
    activeProjectId = null;
    activeProjectData = null;
    mobileView = "projects";
  }
  commitLocalMutation();
  showToast(proj.is_archived ? "Zarchiwizowano projekt" : "Przywrócono projekt");
}

function quickRestoreProject(projectId) {
  const proj = db.projects.find(p => p.id === projectId);
  if (!proj) return;
  proj.is_archived = false;
  commitLocalMutation();
  showToast("Przywrócono projekt z archiwum");
}

function quickDeleteProject(projectId) {
  const proj = db.projects.find(p => p.id === projectId);
  if (!proj) return;
  if (!confirm(`Czy na pewno chcesz trwale usunąć projekt „${proj.name}” wraz z jego modułami i zadaniami?`)) return;

  const modIds = new Set(db.modules.filter(m => m.project_id === projectId).map(m => m.id));
  const taskIds = new Set(db.tasks.filter(t => modIds.has(t.module_id)).map(t => t.id));
  db.subtasks = db.subtasks.filter(s => !taskIds.has(s.task_id));
  db.tasks = db.tasks.filter(t => !modIds.has(t.module_id));
  db.modules = db.modules.filter(m => m.project_id !== projectId);
  db.projects = db.projects.filter(p => p.id !== projectId);
  delete db.notes[`project:${projectId}`];
  taskIds.forEach(tid => delete db.notes[`task:${tid}`]);

  if (activeProjectId === projectId) {
    activeProjectId = null;
    activeProjectData = null;
    mobileView = "projects";
  }
  commitLocalMutation();
  showToast("Usunięto projekt");
}

function deleteActiveProject() {
  if (activeProjectId) quickDeleteProject(activeProjectId);
}

function submitNewModule(e) {
  e.preventDefault();
  if (!activeProjectId) return;
  const name = document.getElementById("modNameInput").value.trim();
  if (!name) return;

  const existing = db.modules.filter(m => m.project_id === activeProjectId);
  const nextOrder = existing.reduce((mx, m) => Math.max(mx, m.order_index), -1) + 1;
  db.modules.push({
    id: db.next_ids.module++,
    project_id: activeProjectId,
    name,
    order_index: nextOrder,
    is_archived: false
  });
  document.getElementById("modNameInput").value = "";
  closeModal("moduleModal");
  commitLocalMutation();
  showToast("Dodano moduł");
}

function toggleArchiveModule(moduleId, archive) {
  const mod = db.modules.find(m => m.id === moduleId);
  if (!mod) return;
  mod.is_archived = Boolean(archive);
  commitLocalMutation();
  showToast(mod.is_archived ? "Zarchiwizowano moduł" : "Przywrócono moduł");
}

function deleteModule(moduleId) {
  const mod = db.modules.find(m => m.id === moduleId);
  if (!mod) return;
  if (!confirm(`Usunąć moduł „${mod.name}” oraz wszystkie jego zadania?`)) return;

  const taskIds = new Set(db.tasks.filter(t => t.module_id === moduleId).map(t => t.id));
  db.subtasks = db.subtasks.filter(s => !taskIds.has(s.task_id));
  db.tasks = db.tasks.filter(t => t.module_id !== moduleId);
  db.modules = db.modules.filter(m => m.id !== moduleId);
  taskIds.forEach(tid => delete db.notes[`task:${tid}`]);
  commitLocalMutation();
  showToast("Usunięto moduł");
}

function openTaskModal(moduleId) {
  document.getElementById("taskModuleIdInput").value = moduleId;
  document.getElementById("taskTitleInput").value = "";
  document.getElementById("taskDescInput").value = "";
  document.getElementById("taskPriorityInput").value = "2";
  openModal("taskModal");
}

function submitNewTask(e) {
  e.preventDefault();
  const module_id = parseInt(document.getElementById("taskModuleIdInput").value, 10);
  const title = document.getElementById("taskTitleInput").value.trim();
  const description = document.getElementById("taskDescInput").value.trim() || null;
  const priority = parseInt(document.getElementById("taskPriorityInput").value, 10) || 2;
  if (!title) return;

  const existing = db.tasks.filter(t => t.module_id === module_id);
  const nextOrder = existing.reduce((mx, t) => Math.max(mx, t.order_index), -1) + 1;
  db.tasks.push({
    id: db.next_ids.task++,
    module_id,
    title,
    description,
    status: "TODO",
    priority,
    order_index: nextOrder,
    obsidian_note: null,
    is_archived: false,
    created_at: new Date().toISOString(),
    completed_at: null
  });
  closeModal("taskModal");
  commitLocalMutation();
  showToast("Dodano zadanie");
}

function changeTaskStatus(taskId, status) {
  const task = db.tasks.find(t => t.id === taskId);
  if (!task) return;
  task.status = status;
  if (status === "DONE" && !task.completed_at) {
    task.completed_at = new Date().toISOString();
  } else if (status !== "DONE") {
    task.completed_at = null;
  }
  commitLocalMutation();
  showToast("Zaktualizowano status zadania");
}

function toggleArchiveTask(taskId, isArchived) {
  const task = db.tasks.find(t => t.id === taskId);
  if (!task) return;
  task.is_archived = Boolean(isArchived);
  commitLocalMutation();
  showToast(task.is_archived ? "Zarchiwizowano zadanie" : "Przywrócono zadanie");
}

function deleteTask(taskId) {
  const task = db.tasks.find(t => t.id === taskId);
  if (!task) return;
  if (!confirm(`Usunąć zadanie „${task.title}”?`)) return;

  db.subtasks = db.subtasks.filter(s => s.task_id !== taskId);
  db.tasks = db.tasks.filter(t => t.id !== taskId);
  delete db.notes[`task:${taskId}`];
  commitLocalMutation();
  showToast("Usunięto zadanie");
}

function submitNewSubtask(e, taskId) {
  e.preventDefault();
  const input = e.target.querySelector("input");
  const title = input.value.trim();
  if (!title) return;

  const existing = db.subtasks.filter(s => s.task_id === taskId);
  const nextOrder = existing.reduce((mx, s) => Math.max(mx, s.order_index), -1) + 1;
  db.subtasks.push({
    id: db.next_ids.subtask++,
    task_id: taskId,
    title,
    is_done: false,
    order_index: nextOrder
  });
  input.value = "";
  commitLocalMutation();
}

function toggleSubtask(subtaskId) {
  const sub = db.subtasks.find(s => s.id === subtaskId);
  if (!sub) return;
  sub.is_done = !sub.is_done;
  commitLocalMutation();
}

function deleteSubtask(subtaskId) {
  db.subtasks = db.subtasks.filter(s => s.id !== subtaskId);
  commitLocalMutation();
}

// --- EDIT MODALS ---
function openEditProjectModal() {
  if (!activeProjectData) return;
  document.getElementById("editProjNameInput").value = activeProjectData.name || "";
  document.getElementById("editProjDescInput").value = activeProjectData.description || "";
  openModal("editProjectModal");
}

function submitEditProject(e) {
  e.preventDefault();
  const proj = db.projects.find(p => p.id === activeProjectId);
  if (!proj) return;
  const name = document.getElementById("editProjNameInput").value.trim();
  const description = document.getElementById("editProjDescInput").value.trim() || null;
  if (!name) return;
  proj.name = name;
  proj.description = description;
  closeModal("editProjectModal");
  commitLocalMutation();
  showToast("Zaktualizowano projekt");
}

function openEditModuleModal(moduleId) {
  const mod = db.modules.find(m => m.id === moduleId);
  if (!mod) return;
  document.getElementById("editModuleIdInput").value = mod.id;
  document.getElementById("editModuleNameInput").value = mod.name || "";
  openModal("editModuleModal");
}

function submitEditModule(e) {
  e.preventDefault();
  const moduleId = parseInt(document.getElementById("editModuleIdInput").value, 10);
  const name = document.getElementById("editModuleNameInput").value.trim();
  const mod = db.modules.find(m => m.id === moduleId);
  if (!mod || !name) return;
  mod.name = name;
  closeModal("editModuleModal");
  commitLocalMutation();
  showToast("Zaktualizowano nazwę modułu");
}

function openEditTaskModal(taskId) {
  if (!activeProjectData) return;
  const task = db.tasks.find(t => t.id === taskId);
  if (!task) return;

  document.getElementById("editTaskIdInput").value = task.id;
  document.getElementById("editTaskTitleInput").value = task.title || "";
  document.getElementById("editTaskDescInput").value = task.description || "";
  document.getElementById("editTaskPriorityInput").value = String(task.priority || 2);

  const modSelect = document.getElementById("editTaskModuleSelect");
  modSelect.innerHTML = activeProjectData.modules.map(m =>
    `<option value="${m.id}" ${m.id === task.module_id ? "selected" : ""}>${escapeHtml(m.name)}</option>`
  ).join("");
  openModal("editTaskModal");
}

function submitEditTask(e) {
  e.preventDefault();
  const taskId = parseInt(document.getElementById("editTaskIdInput").value, 10);
  const title = document.getElementById("editTaskTitleInput").value.trim();
  const description = document.getElementById("editTaskDescInput").value.trim() || null;
  const priority = parseInt(document.getElementById("editTaskPriorityInput").value, 10) || 2;
  const module_id = parseInt(document.getElementById("editTaskModuleSelect").value, 10);
  const task = db.tasks.find(t => t.id === taskId);
  if (!task || !title) return;

  if (module_id && module_id !== task.module_id) {
    const targetTasks = db.tasks.filter(t => t.module_id === module_id);
    task.order_index = targetTasks.reduce((mx, t) => Math.max(mx, t.order_index), -1) + 1;
    task.module_id = module_id;
  }
  task.title = title;
  task.description = description;
  task.priority = priority;
  closeModal("editTaskModal");
  commitLocalMutation();
  showToast("Zaktualizowano zadanie");
}

function openEditSubtaskModal(subtaskId) {
  const sub = db.subtasks.find(s => s.id === subtaskId);
  if (!sub) return;
  document.getElementById("editSubtaskIdInput").value = sub.id;
  document.getElementById("editSubtaskTitleInput").value = sub.title || "";
  openModal("editSubtaskModal");
}

function submitEditSubtask(e) {
  e.preventDefault();
  const subtaskId = parseInt(document.getElementById("editSubtaskIdInput").value, 10);
  const title = document.getElementById("editSubtaskTitleInput").value.trim();
  const sub = db.subtasks.find(s => s.id === subtaskId);
  if (!sub || !title) return;
  sub.title = title;
  closeModal("editSubtaskModal");
  commitLocalMutation();
  showToast("Zaktualizowano podpunkt");
}

function submitQuickAdd(e) {
  e.preventDefault();
  const projectName = document.getElementById("qaProjectName").value.trim();
  const moduleName = document.getElementById("qaModuleName").value.trim();
  const taskTitle = document.getElementById("qaTaskTitle").value.trim();
  const description = document.getElementById("qaDescription").value.trim() || null;
  const subtasksRaw = document.getElementById("qaSubtasks").value.trim();
  const subtasksList = subtasksRaw ? subtasksRaw.split("\n").map(s => s.trim()).filter(Boolean) : [];
  if (!projectName || !moduleName || !taskTitle) return;

  let project = db.projects.find(p => p.name.toLowerCase() === projectName.toLowerCase());
  if (!project) {
    const nextPOrder = db.projects.reduce((mx, p) => Math.max(mx, p.order_index), -1) + 1;
    project = {
      id: db.next_ids.project++,
      name: projectName,
      description: null,
      order_index: nextPOrder,
      obsidian_note: null,
      is_archived: false,
      created_at: new Date().toISOString()
    };
    db.projects.push(project);
  }

  let mod = db.modules.find(m => m.project_id === project.id && m.name.toLowerCase() === moduleName.toLowerCase());
  if (!mod) {
    const pMods = db.modules.filter(m => m.project_id === project.id);
    const nextMOrder = pMods.reduce((mx, m) => Math.max(mx, m.order_index), -1) + 1;
    mod = {
      id: db.next_ids.module++,
      project_id: project.id,
      name: moduleName,
      order_index: nextMOrder,
      is_archived: false
    };
    db.modules.push(mod);
  }

  const mTasks = db.tasks.filter(t => t.module_id === mod.id);
  const nextTOrder = mTasks.reduce((mx, t) => Math.max(mx, t.order_index), -1) + 1;
  const task = {
    id: db.next_ids.task++,
    module_id: mod.id,
    title: taskTitle,
    description,
    status: "TODO",
    priority: 2,
    order_index: nextTOrder,
    obsidian_note: null,
    is_archived: false,
    created_at: new Date().toISOString(),
    completed_at: null
  };
  db.tasks.push(task);

  subtasksList.forEach((st, idx) => {
    db.subtasks.push({
      id: db.next_ids.subtask++,
      task_id: task.id,
      title: st,
      is_done: false,
      order_index: idx
    });
  });

  closeModal("quickAddModal");
  document.getElementById("qaTaskTitle").value = "";
  document.getElementById("qaDescription").value = "";
  document.getElementById("qaSubtasks").value = "";

  activeProjectId = project.id;
  mobileView = "detail";
  commitLocalMutation();
  showToast(`Dodano zadanie w: ${project.name} → ${mod.name}`);
}

function refreshUI() {
  projects = queryProjectsList(includeArchived());
  if (activeProjectId && !projects.some(p => p.id === activeProjectId)) {
    activeProjectId = null;
  }
  if (!activeProjectId && projects.length > 0 && window.innerWidth >= 1024) {
    const firstActive = projects.find(p => !p.is_archived) || projects[0];
    if (firstActive) activeProjectId = firstActive.id;
  }
  activeProjectData = activeProjectId ? queryProjectTree(activeProjectId, includeArchived()) : null;
  renderProjectsList();
  renderProjectTree();
  applyMobileLayout();
}

function escapeHtml(str) {
  if (!str) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

// --- AUTO-SYNC ON FOREGROUND & NETWORK RESTORE ---
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && isGitHubConfigured() && !isSyncing) {
    const now = Date.now();
    if (now - lastAutoPullTs > 15000) {
      lastAutoPullTs = now;
      if (syncMeta.dirty) pushToGitHub({ silent: true });
      else pullFromGitHub({ silent: true });
    }
  }
});

window.addEventListener("online", () => {
  if (isGitHubConfigured() && syncMeta.dirty) {
    pushToGitHub({ silent: false });
  }
});

window.addEventListener("resize", () => {
  applyMobileLayout();
});

// --- PWA SERVICE WORKER ---
if ("serviceWorker" in navigator && window.location.protocol.startsWith("http")) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  });
}

// --- INIT ---
db = loadLocalDb();
updateSyncUiStatus();
updateObsidianNavBadge();
if (syncMeta.conflict) showConflictBanner();
refreshUI();

if (isGitHubConfigured()) {
  lastAutoPullTs = Date.now();
  pullFromGitHub({ silent: true });
}
