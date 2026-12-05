let auth = null;
let db = null;
let authApi = null;
let firestoreApi = null;
let notificationApi = null;
let firebaseBootPromise = null;

const page = (location.pathname.split("/").pop() || "index.html").toLowerCase();
const isOwnerPage = page === "owner.html";
const isMaintenancePage = page === "maintenance.html";
const isLoginPage = page === "index.html";

let currentProfile = null;
let currentSettings = {
  wipEnabled: false,
  wipMessage: "Superstar School is being updated. Please check again later."
};
let authResolved = false;
let profileResolved = false;
let unsubscribeProfile = null;

const SIDEBAR_COLLAPSE_KEY = "superstar.sidebarCollapsed";
const SHELL_PROFILE_KEY = "superstar.shellProfile";
const SHELL_UNREAD_KEY = "superstar.shellUnreadCount";
const VALID_SHELL_ROLES = new Set(["student", "admin", "co-owner", "owner"]);
const FORM_DRAFT_PREFIX = "superstar.formDraft";
const DRAFT_EXCLUDED_FORM_PATTERN = /(login|sign[-_]?in|auth|password|ban|delete|takequiz)/i;
const draftTouchedFields = new WeakSet();
const draftSaveTimers = new Map();
let draftUserId = "";
let draftObserver = null;
let draftRestoreTimer = null;
let draftListenersReady = false;
let restoringDraft = false;
let notificationUnreadCount = 0;
let notificationRefreshTimer = null;
let cachedNotificationItems = null;
let lastNotificationFetchAt = 0;
let notificationRefreshPromise = null;
let loadingObserver = null;
const prefetchedUrls = new Set();

const NOTIFICATION_POLL_MS = 180000;
const NOTIFICATION_MIN_REFRESH_MS = 60000;

function readCachedShellProfile() {
  try {
    const raw = JSON.parse(localStorage.getItem(SHELL_PROFILE_KEY) || "null");
    if (!raw || typeof raw !== "object") return null;
    const id = typeof raw.id === "string" ? raw.id.trim() : "";
    const role = typeof raw.role === "string" ? raw.role.trim().toLowerCase() : "";
    if (!id || !VALID_SHELL_ROLES.has(role)) return null;
    return {
      id,
      name: typeof raw.name === "string" ? raw.name : "",
      username: typeof raw.username === "string" ? raw.username : "",
      role
    };
  } catch {
    return null;
  }
}

function writeCachedShellProfile(profile) {
  if (!profile?.id || !VALID_SHELL_ROLES.has(String(profile.role || "").toLowerCase())) return;
  try {
    localStorage.setItem(SHELL_PROFILE_KEY, JSON.stringify({
      id: String(profile.id),
      name: String(profile.name || ""),
      username: String(profile.username || ""),
      role: String(profile.role).toLowerCase()
    }));
  } catch {}
}

function clearCachedShellProfile() {
  try {
    localStorage.removeItem(SHELL_PROFILE_KEY);
    localStorage.removeItem(SHELL_UNREAD_KEY);
  } catch {}
}

function readCachedUnreadCount() {
  try {
    const count = Number(localStorage.getItem(SHELL_UNREAD_KEY) || "0");
    return Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
  } catch {
    return 0;
  }
}

function writeCachedUnreadCount(count) {
  try {
    localStorage.setItem(SHELL_UNREAD_KEY, String(Math.max(0, Math.floor(Number(count) || 0))));
  } catch {}
}

function whenBodyReady(callback) {
  if (document.body) {
    callback();
  } else {
    document.addEventListener("DOMContentLoaded", callback, { once: true });
  }
}

function ensureLoadingBar() {
  if (!document.body) return null;
  let bar = document.getElementById("donutLoadingBar");
  if (!bar) {
    bar = document.createElement("div");
    bar.id = "donutLoadingBar";
    bar.className = "donut-loading-bar";
    bar.setAttribute("aria-hidden", "true");
    document.body.prepend(bar);
  }
  return bar;
}

function setLoadingBar(active) {
  whenBodyReady(() => {
    const bar = ensureLoadingBar();
    if (bar) bar.classList.toggle("active", Boolean(active));
  });
}

function hasVisiblePageLoader() {
  return ["loadingView", "loading"].some((id) => {
    const el = document.getElementById(id);
    return el && !el.classList.contains("hidden");
  });
}

function observePageLoading() {
  if (loadingObserver || !document.body) return;
  const targets = ["loadingView", "loading"].map((id) => document.getElementById(id)).filter(Boolean);
  if (!targets.length) return;
  loadingObserver = new MutationObserver(() => {
    if (!hasVisiblePageLoader()) {
      setLoadingBar(false);
    }
  });
  targets.forEach((el) => {
    loadingObserver.observe(el, { attributes: true, attributeFilter: ["class"] });
  });
}

function prefetchHref(href) {
  if (!href || navigator.connection?.saveData === true) return;
  try {
    const url = new URL(href, location.href);
    if (url.origin !== location.origin) return;
    const targetFile = (url.pathname.split("/").pop() || "").toLowerCase();
    if (!targetFile.endsWith(".html") || targetFile === page) return;
    if (prefetchedUrls.has(url.href)) return;
    prefetchedUrls.add(url.href);
    const link = document.createElement("link");
    link.rel = "prefetch";
    link.as = "document";
    link.href = url.href;
    document.head?.appendChild(link);
  } catch {}
}

function setupLinkPrefetch() {
  const onPointer = (event) => {
    const anchor = event.target?.closest?.("a[href]");
    if (anchor) prefetchHref(anchor.getAttribute("href"));
  };
  document.addEventListener("pointerenter", onPointer, true);
  document.addEventListener("pointerdown", onPointer, true);
}

function hydrateCachedShell() {
  setupLinkPrefetch();
  if (isLoginPage || isMaintenancePage) return;
  const cached = readCachedShellProfile();
  if (cached && (!isOwnerPage || isManagementRole(cached.role))) {
    notificationUnreadCount = readCachedUnreadCount();
    updateShell(cached);
  }
  setLoadingBar(true);
  observePageLoading();
}

function sidebarCollapsed() {
  return localStorage.getItem(SIDEBAR_COLLAPSE_KEY) === "1";
}

function applySidebarCollapsed() {
  const collapsed = sidebarCollapsed();
  document.body.classList.toggle("donut-shell-collapsed", collapsed);
  const button = document.getElementById("donutShellCollapseButton");
  if (button) {
    button.textContent = collapsed ? "☰" : "⇤";
    button.title = collapsed ? "Show school menu" : "Hide school menu";
    button.setAttribute("aria-label", collapsed ? "Show school menu" : "Hide school menu");
  }
}

function toggleSidebarCollapsed() {
  const next = sidebarCollapsed() ? "0" : "1";
  if (next === "1") {
    localStorage.setItem(SIDEBAR_COLLAPSE_KEY, "1");
  } else {
    localStorage.removeItem(SIDEBAR_COLLAPSE_KEY);
  }
  applySidebarCollapsed();
}

function formDraftId(form) {
  if (!(form instanceof HTMLFormElement)) return "";
  if (form.id) return form.id;
  if (form.getAttribute("name")) return form.getAttribute("name");
  return `form-${[...document.forms].indexOf(form)}`;
}

function formUsesDrafts(form) {
  const id = formDraftId(form);
  return Boolean(
    draftUserId &&
    id &&
    form.dataset.noDraft !== "true" &&
    !DRAFT_EXCLUDED_FORM_PATTERN.test(id)
  );
}

function draftFieldKey(field, form) {
  if (!(field instanceof HTMLElement)) return "";
  if (field.dataset.draftKey) return `key:${field.dataset.draftKey}`;
  if (field.id) return `id:${field.id}`;
  const type = String(field.getAttribute("type") || "").toLowerCase();
  const name = field.getAttribute("name");
  if (type === "radio" && name) return `radio:${name}`;
  if (type === "checkbox") {
    const group = name || field.closest("[id]")?.id || "checkbox";
    return `checkbox:${group}:${field.getAttribute("value") || [...form.elements].indexOf(field)}`;
  }
  if (name) return `name:${name}`;
  if (field.isContentEditable) return "";
  return `field:${[...form.querySelectorAll("input, select, textarea")].indexOf(field)}`;
}

function draftFieldAllowed(field) {
  if (!(field instanceof HTMLElement) || field.dataset.noDraft === "true") return false;
  if (field.isContentEditable) return true;
  if (!(field instanceof HTMLInputElement || field instanceof HTMLSelectElement || field instanceof HTMLTextAreaElement)) return false;
  const type = String(field.type || "").toLowerCase();
  if (["password", "file", "submit", "button", "reset", "hidden", "search"].includes(type)) return false;
  const autocomplete = String(field.getAttribute("autocomplete") || "").toLowerCase();
  return !["current-password", "new-password", "one-time-code"].includes(autocomplete);
}

function formDraftKey(form) {
  const context = encodeURIComponent(String(form.dataset.draftContext || "default"));
  return `${FORM_DRAFT_PREFIX}.${draftUserId}.${page}.${formDraftId(form)}.${context}`;
}

function safeDraftHtml(html) {
  const template = document.createElement("template");
  template.innerHTML = String(html || "");
  template.content.querySelectorAll("script, style, iframe, object, embed, link, meta").forEach((node) => node.remove());
  template.content.querySelectorAll("*").forEach((node) => {
    [...node.attributes].forEach((attribute) => {
      const name = attribute.name.toLowerCase();
      const value = attribute.value.trim().toLowerCase();
      if (name.startsWith("on") || ((name === "href" || name === "src") && value.startsWith("javascript:"))) {
        node.removeAttribute(attribute.name);
      }
    });
  });
  return template.innerHTML;
}

function readFormDraft(form) {
  if (!formUsesDrafts(form)) return null;
  try {
    const draft = JSON.parse(localStorage.getItem(formDraftKey(form)) || "null");
    return draft?.userId === draftUserId && draft?.page === page && draft?.fields ? draft : null;
  } catch {
    localStorage.removeItem(formDraftKey(form));
    return null;
  }
}

function serializeFormDraft(form) {
  const fields = {};
  const controls = form.querySelectorAll("input, select, textarea, [contenteditable='true']");
  controls.forEach((field) => {
    if (!draftFieldAllowed(field)) return;
    const key = draftFieldKey(field, form);
    if (!key) return;
    const type = String(field.getAttribute("type") || "").toLowerCase();
    if (type === "radio") {
      if (field.checked) fields[key] = { type: "radio", value: field.value };
    } else if (type === "checkbox") {
      fields[key] = { type: "checkbox", value: field.checked };
    } else if (field.isContentEditable) {
      fields[key] = { type: "html", value: safeDraftHtml(field.innerHTML) };
    } else if (field instanceof HTMLSelectElement && field.multiple) {
      fields[key] = { type: "select-multiple", value: [...field.selectedOptions].map((option) => option.value) };
    } else {
      fields[key] = { type: "value", value: field.value };
    }
  });
  return fields;
}

function saveFormDraft(form) {
  if (!formUsesDrafts(form)) return;
  try {
    localStorage.setItem(formDraftKey(form), JSON.stringify({
      version: 1,
      userId: draftUserId,
      page,
      formId: formDraftId(form),
      fields: serializeFormDraft(form),
      savedAt: Date.now()
    }));
  } catch (error) {
    console.warn("Could not save form draft:", error);
  }
}

function scheduleFormDraftSave(form) {
  if (!formUsesDrafts(form)) return;
  clearTimeout(draftSaveTimers.get(form));
  draftSaveTimers.set(form, setTimeout(() => {
    draftSaveTimers.delete(form);
    saveFormDraft(form);
  }, 350));
}

function clearFormDraft(form) {
  if (!(form instanceof HTMLFormElement) || !draftUserId) return;
  clearTimeout(draftSaveTimers.get(form));
  draftSaveTimers.delete(form);
  localStorage.removeItem(formDraftKey(form));
  form.querySelectorAll("[data-draft-restored]").forEach((field) => field.removeAttribute("data-draft-restored"));
}

function showDraftRestored() {
  let status = document.getElementById("donutDraftStatus");
  if (!status) {
    status = document.createElement("div");
    status.id = "donutDraftStatus";
    status.className = "donut-draft-status";
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    document.body.appendChild(status);
  }
  status.textContent = "Draft restored";
  status.classList.add("visible");
  clearTimeout(showDraftRestored.timeoutId);
  showDraftRestored.timeoutId = setTimeout(() => status.classList.remove("visible"), 2200);
}

function restoreFormDraft(form) {
  const draft = readFormDraft(form);
  if (!draft) return false;
  let restored = false;
  restoringDraft = true;
  form.querySelectorAll("input, select, textarea, [contenteditable='true']").forEach((field) => {
    if (!draftFieldAllowed(field) || draftTouchedFields.has(field) || field.dataset.draftRestored === "true") return;
    const saved = draft.fields[draftFieldKey(field, form)];
    if (!saved) return;
    let applied = true;
    if (saved.type === "radio") {
      field.checked = field.value === saved.value;
    } else if (saved.type === "checkbox") {
      field.checked = saved.value === true;
    } else if (saved.type === "html" && field.isContentEditable) {
      field.innerHTML = safeDraftHtml(saved.value);
    } else if (saved.type === "select-multiple" && field instanceof HTMLSelectElement) {
      const values = Array.isArray(saved.value) ? saved.value : [];
      field.options.forEach((option) => { option.selected = values.includes(option.value); });
    } else if ("value" in field) {
      const value = String(saved.value ?? "");
      if (field instanceof HTMLSelectElement && value && ![...field.options].some((option) => option.value === value)) {
        applied = false;
      } else {
        field.value = value;
      }
    }
    if (!applied) return;
    field.dataset.draftRestored = "true";
    restored = true;
    field.dispatchEvent(new Event(field instanceof HTMLSelectElement || ["checkbox", "radio"].includes(String(field.type).toLowerCase()) ? "change" : "input", { bubbles: true }));
  });
  restoringDraft = false;
  return restored;
}

function restoreAllFormDrafts() {
  if (!draftUserId) return;
  let restored = false;
  document.querySelectorAll("form").forEach((form) => { restored = restoreFormDraft(form) || restored; });
  if (restored) showDraftRestored();
}

function startFormDrafts(user) {
  draftUserId = String(user?.uid || "");
  if (!draftUserId || isLoginPage || isMaintenancePage) return;
  if (!draftListenersReady) {
    draftListenersReady = true;
    document.addEventListener("input", (event) => {
      const field = event.target;
      const form = field?.closest?.("form");
      if (!form || restoringDraft || !draftFieldAllowed(field)) return;
      draftTouchedFields.add(field);
      scheduleFormDraftSave(form);
    }, true);
    document.addEventListener("change", (event) => {
      const field = event.target;
      const form = field?.closest?.("form");
      if (!form || restoringDraft || !draftFieldAllowed(field)) return;
      draftTouchedFields.add(field);
      scheduleFormDraftSave(form);
    }, true);
    document.addEventListener("reset", (event) => {
      if (!(event.target instanceof HTMLFormElement)) return;
      setTimeout(() => clearFormDraft(event.target), 0);
    }, true);
    window.addEventListener("pagehide", () => {
      document.querySelectorAll("form").forEach((form) => {
        if (draftSaveTimers.has(form)) saveFormDraft(form);
      });
    });
  }
  clearTimeout(draftRestoreTimer);
  draftRestoreTimer = setTimeout(restoreAllFormDrafts, 0);
  draftObserver?.disconnect();
  draftObserver = new MutationObserver(() => {
    clearTimeout(draftRestoreTimer);
    draftRestoreTimer = setTimeout(restoreAllFormDrafts, 120);
  });
  draftObserver.observe(document.body, { childList: true, subtree: true });
}

function isManagementRole(role) {
  return role === "owner" || role === "co-owner";
}

function isStaffRole(role) {
  return role === "admin" || role === "co-owner" || role === "owner";
}

function roleLabel(role) {
  if (role === "owner") return "Owner";
  if (role === "co-owner") return "Co-owner";
  if (role === "admin") return "Administrator";
  return "Student";
}

function activeFor(file) {
  return page === file ? " active" : "";
}

function navItems(role) {
  const staff = isStaffRole(role);
  const management = isManagementRole(role);
  const items = [
    ["dashboard.html", "🏫", "Dashboard", true],
    ["grades.html", "📊", "Grades", true],
    ["announcements.html", "📢", "Announcements", true],
    ["events.html", "📅", "Events", true],
    ["calendar.html", "🗓️", "Calendar", true],
    ["attendance.html", "✅", "Attendance", true],
    ["quiz.html", "📝", "Quizzes", true],
    ["messages.html", "💬", "Messages", true],
    ["notifications.html", "🔔", "Notifications", true],
    ["profile.html", "👤", "Profile", true],
    ["student-report.html", "📈", "Student Reports", staff],
    ["class-report.html", "📋", "Class Reports", staff],
    ["leaderboard.html", "🏆", "Leaderboard", true],
    ["notes.html", "📓", "Notes", true],
    ["accounts.html", "🔑", "Student Accounts", staff],
    ["activity.html", "🧾", "Activity Log", management],
    ["student-access.html", "ID", "Student Access", management],
    ["owner.html", "👑", "Owner", management]
  ];

  return items
    .filter((item) => item[3])
    .map(([file, icon, label]) => `
      <a class="donut-shell-nav-item${activeFor(file)}" href="./${file}" data-nav-label="${label.toLowerCase()}">
        <span class="donut-shell-nav-icon">${icon}</span>
        <span>${label}</span>
      </a>
    `)
    .join("");
}

function renderNotificationBadges() {
  document.querySelectorAll('a[href$="notifications.html"]').forEach((link) => {
    let badge = link.querySelector(".donut-notification-badge");
    if (notificationUnreadCount <= 0) {
      badge?.remove();
      return;
    }
    if (!badge) {
      badge = document.createElement("span");
      badge.className = "donut-notification-badge";
      link.appendChild(badge);
    }
    badge.setAttribute("aria-label", `${notificationUnreadCount} unread notifications`);
    badge.textContent = notificationUnreadCount > 99 ? "99+" : String(notificationUnreadCount);
  });
}

async function refreshNotificationBadge(options = {}) {
  const activeProfile = currentProfile || (!authResolved ? readCachedShellProfile() : null);
  if (!activeProfile?.id) {
    notificationUnreadCount = 0;
    cachedNotificationItems = null;
    lastNotificationFetchAt = 0;
    renderNotificationBadges();
    return;
  }

  if (Array.isArray(options.items)) {
    cachedNotificationItems = options.items;
    lastNotificationFetchAt = Date.now();
    if (notificationApi) {
      notificationUnreadCount = notificationApi.unreadNotificationCount(activeProfile.id, cachedNotificationItems);
      writeCachedUnreadCount(notificationUnreadCount);
    }
    renderNotificationBadges();
    return;
  }

  if (options.localOnly && Array.isArray(cachedNotificationItems) && notificationApi) {
    notificationUnreadCount = notificationApi.unreadNotificationCount(activeProfile.id, cachedNotificationItems);
    writeCachedUnreadCount(notificationUnreadCount);
    renderNotificationBadges();
    return;
  }

  if (!db || !notificationApi || !currentProfile?.id) return;

  const now = Date.now();
  if (!options.force && Array.isArray(cachedNotificationItems) && (document.hidden || now - lastNotificationFetchAt < NOTIFICATION_MIN_REFRESH_MS)) {
    notificationUnreadCount = notificationApi.unreadNotificationCount(currentProfile.id, cachedNotificationItems);
    writeCachedUnreadCount(notificationUnreadCount);
    renderNotificationBadges();
    return;
  }

  if (notificationRefreshPromise) return notificationRefreshPromise;

  const userId = currentProfile.id;
  notificationRefreshPromise = (async () => {
    try {
      const items = await notificationApi.loadNotificationItems(db, currentProfile);
      if (currentProfile?.id !== userId) return;
      cachedNotificationItems = items;
      lastNotificationFetchAt = Date.now();
      notificationUnreadCount = notificationApi.unreadNotificationCount(userId, items);
      writeCachedUnreadCount(notificationUnreadCount);
      renderNotificationBadges();
    } catch (error) {
      console.warn("Could not refresh notification badge:", error);
    } finally {
      notificationRefreshPromise = null;
    }
  })();

  return notificationRefreshPromise;
}

function startNotificationBadgeRefresh() {
  clearInterval(notificationRefreshTimer);
  if (page !== "notifications.html") {
    refreshNotificationBadge();
  }
  notificationRefreshTimer = setInterval(() => refreshNotificationBadge(), NOTIFICATION_POLL_MS);
}

const NAV_GROUPS = [
  ["Home", ["dashboard.html"]],
  ["Reports", ["student-report.html", "class-report.html"]],
  ["Learning", ["grades.html", "announcements.html", "events.html", "calendar.html", "attendance.html", "quiz.html", "notes.html"]],
  ["Connect", ["messages.html", "notifications.html"]],
  ["My School", ["profile.html", "leaderboard.html"]],
  ["Manage", ["accounts.html", "activity.html", "student-access.html", "owner.html"]]
];

function navFile(link) {
  return (link.getAttribute("href") || "").split("/").pop()?.split(/[?#]/)[0].toLowerCase() || "";
}

function syncNavigationGroups(nav) {
  if (!nav) return;
  nav.querySelectorAll("[data-nav-group]").forEach((group) => {
    const hasVisibleLink = [...group.querySelectorAll("a[href]")]
      .some((link) => !link.classList.contains("donut-nav-filtered") && !link.classList.contains("hidden"));
    group.classList.toggle("donut-nav-filtered", !hasVisibleLink);
  });
}

function groupNavigation(nav) {
  if (!nav) return;
  const directLinks = [...nav.querySelectorAll(":scope > a[href]")];
  const hasGroups = Boolean(nav.querySelector(":scope > [data-nav-group]"));
  if (!directLinks.length && hasGroups) {
    syncNavigationGroups(nav);
    return;
  }

  const links = [...nav.querySelectorAll("a[href]")];
  if (!links.length) return;

  const fragment = document.createDocumentFragment();
  NAV_GROUPS.forEach(([heading, files]) => {
    const groupLinks = links.filter((link) => files.includes(navFile(link)));
    if (!groupLinks.length) return;
    const section = document.createElement("section");
    section.className = "donut-shell-nav-group";
    section.dataset.navGroup = "true";
    const title = document.createElement("div");
    title.className = "donut-shell-nav-heading";
    title.textContent = heading;
    section.append(title, ...groupLinks);
    fragment.appendChild(section);
  });

  const groupedFiles = NAV_GROUPS.flatMap(([, files]) => files);
  const remaining = links.filter((link) => !groupedFiles.includes(navFile(link)));
  if (remaining.length) fragment.append(...remaining);

  nav.replaceChildren(fragment);
  nav.dataset.grouped = "true";
  syncNavigationGroups(nav);
}

function filterNavigation(nav, query) {
  if (!nav) return;
  const normalized = String(query || "").trim().toLowerCase();
  nav.querySelectorAll("a[href]").forEach((link) => {
    const label = link.dataset.navLabel || link.textContent.toLowerCase();
    link.classList.toggle("donut-nav-filtered", Boolean(normalized) && !label.includes(normalized));
  });
  syncNavigationGroups(nav);
}

function setupNavigationSearch(input, nav) {
  if (!input || !nav || input.dataset.navigationReady === "true") return;
  input.dataset.navigationReady = "true";
  input.addEventListener("input", () => filterNavigation(nav, input.value));
  input.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      if (input.value) {
        input.value = "";
        filterNavigation(nav, "");
      } else {
        closeShell();
      }
    }
    if (event.key === "Enter") {
      const visibleLinks = [...nav.querySelectorAll("a[href]")]
        .filter((link) => !link.classList.contains("donut-nav-filtered") && !link.classList.contains("hidden"));
      if (visibleLinks.length === 1) visibleLinks[0].click();
    }
  });
}

function revealCurrentNavigation(nav) {
  const current = nav?.querySelector('[aria-current="page"], .active');
  if (current) requestAnimationFrame(() => current.scrollIntoView({ block: "nearest" }));
}

function enhanceDashboardSidebar() {
  const sidebar = document.querySelector(".app-shell .sidebar");
  const nav = sidebar?.querySelector(".sidebar-nav");
  if (!sidebar || !nav) return false;

  nav.querySelectorAll(".nav-item").forEach((link) => {
    link.dataset.navLabel = link.textContent.trim().toLowerCase();
    const current = navFile(link) === page;
    link.classList.toggle("active", current);
    if (current) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });
  groupNavigation(nav);

  let search = sidebar.querySelector("#dashboardNavSearch");
  if (!search) {
    const searchWrap = document.createElement("div");
    searchWrap.className = "donut-native-nav-search";
    searchWrap.innerHTML = `<span aria-hidden="true">⌕</span><input id="dashboardNavSearch" type="search" placeholder="Find a page" autocomplete="off" aria-label="Find a school page">`;
    nav.before(searchWrap);
    search = searchWrap.querySelector("input");
  }
  setupNavigationSearch(search, nav);
  filterNavigation(nav, search?.value || "");
  revealCurrentNavigation(nav);
  renderNotificationBadges();
  return true;
}

function dispatchSettings() {
  window.dispatchEvent(new CustomEvent("donut-site-settings", {
    detail: currentSettings
  }));
}

function dispatchProfile() {
  window.dispatchEvent(new CustomEvent("donut-profile-ready", {
    detail: currentProfile
  }));
}

function redirectToMaintenance() {
  if (!isMaintenancePage) {
    location.replace("./maintenance.html");
  }
}

function enforceAccess() {
  dispatchSettings();

  // Owner page must never be redirected by the shared shell.
  // owner.html has its own permission check and login screen.
  // This prevents the shell from sending owners/co-owners back to dashboard
  // while the user profile is still loading.
  if (isOwnerPage) return;

  if (currentSettings.wipEnabled) {
    if (!authResolved) return;

    // owner.html must stay open so owners/co-owners can sign in and disable WIP.
    if (isOwnerPage) return;

    // index.html is the login page. Keep it open so users can sign in.
    // The login page itself will send non-owner users to maintenance when WIP is on.
    if (isLoginPage) return;

    // IMPORTANT WIP FIX:
    // Do not redirect immediately after Firebase auth resolves.
    // The user profile can take a moment longer to load. If we redirect before the role is known,
    // owners and co-owners get sent to maintenance even though they are allowed in WIP mode.
    if (auth?.currentUser && !profileResolved) return;

    // Owners and co-owners may still access the site while WIP mode is on.
    if (isManagementRole(currentProfile?.role)) return;

    redirectToMaintenance();
    return;
  }

  // If WIP is off, maintenance page should leave automatically.
  if (isMaintenancePage) {
    location.replace(auth?.currentUser ? "./dashboard.html" : "./index.html");
    return;
  }

  // Owner page access is handled inside owner.html, not here.
}

const TEACHER_AI_CONFIG_KEY = "superstar_teacher_ai_config";
let teacherAiHistory = [];

function removeShell() {
  document.getElementById("donutShellMenuButton")?.remove();
  document.getElementById("donutShellCollapseButton")?.remove();
  document.getElementById("donutShellSidebar")?.remove();
  document.getElementById("donutShellOverlay")?.remove();
  document.body.classList.remove("donut-shell-active");
  document.body.classList.remove("donut-shell-collapsed");
}

function updateShell(profile) {
  if (!profile || isMaintenancePage) {
    removeShell();
    removeTeacherAiWidget();
    return;
  }

  if (document.querySelector(".app-shell .sidebar")) {
    removeShell();
    enhanceDashboardSidebar();
    try { syncTeacherAiWidget(profile); } catch (error) { console.warn("Teacher AI helper failed:", error); }
    return;
  }

  let sidebar = document.getElementById("donutShellSidebar");

  if (!sidebar) {
    injectShell(profile);
    try { syncTeacherAiWidget(profile); } catch (error) { console.warn("Teacher AI helper failed:", error); }
    return;
  }

  const name = profile.name || profile.username || "User";
  const initial = name.trim().charAt(0).toUpperCase() || "S";

  const avatar = sidebar.querySelector(".donut-shell-avatar");
  const profileName = sidebar.querySelector(".donut-shell-profile-name");
  const profileRole = sidebar.querySelector(".donut-shell-profile-role");
  const nav = sidebar.querySelector(".donut-shell-nav");

  if (avatar) avatar.textContent = initial;
  if (profileName) profileName.textContent = name;
  if (profileRole) profileRole.textContent = roleLabel(profile.role);
  if (nav) {
    const search = sidebar.querySelector("#donutShellNavSearch");
    const normalizedRole = String(profile.role || "");
    const needsRebuild =
      nav.dataset.role !== normalizedRole ||
      !nav.querySelector(":scope > [data-nav-group]") ||
      Boolean(nav.querySelector(":scope > a[href]"));

    if (needsRebuild) {
      delete nav.dataset.grouped;
      nav.innerHTML = navItems(profile.role);
      nav.dataset.role = normalizedRole;
      groupNavigation(nav);
      nav.querySelectorAll("a").forEach((link) => {
        if (link.classList.contains("active")) link.setAttribute("aria-current", "page");
        link.addEventListener("click", closeShell);
      });
      revealCurrentNavigation(nav);
    } else {
      groupNavigation(nav);
    }

    setupNavigationSearch(search, nav);
    filterNavigation(nav, search?.value || "");
    renderNotificationBadges();
  }

  document.body.classList.add("donut-shell-active");
  applySidebarCollapsed();
  try { syncTeacherAiWidget(profile); } catch (error) { console.warn("Teacher AI helper failed:", error); }
}

function openShell() {
  document.getElementById("donutShellSidebar")?.classList.add("open");
  document.getElementById("donutShellOverlay")?.classList.add("open");
  if (window.matchMedia("(max-width: 900px)").matches) {
    setTimeout(() => document.getElementById("donutShellNavSearch")?.focus(), 120);
  }
}

function closeShell() {
  document.getElementById("donutShellSidebar")?.classList.remove("open");
  document.getElementById("donutShellOverlay")?.classList.remove("open");
}

function injectShell(profile) {
  if (!profile || isMaintenancePage) return;
  if (document.querySelector(".app-shell .sidebar")) return;

  removeShell();

  const name = profile.name || profile.username || "User";
  const initial = name.trim().charAt(0).toUpperCase() || "S";
  const wrapper = document.createElement("div");

  wrapper.innerHTML = `
    <button class="donut-shell-menu-button" id="donutShellMenuButton" type="button" aria-label="Open school menu">☰</button>
    <button class="donut-shell-collapse-button" id="donutShellCollapseButton" type="button" aria-label="Hide school menu" title="Hide school menu">⇤</button>
    <aside class="donut-shell-sidebar" id="donutShellSidebar">
      <div class="donut-shell-brand">
        <span class="donut-shell-brand-mark" aria-label="Superstar logo"></span>
        <span>Superstar School</span>
      </div>

      <div class="donut-shell-profile">
        <div class="donut-shell-avatar">${initial}</div>
        <div style="min-width:0">
          <div class="donut-shell-profile-name"></div>
          <div class="donut-shell-profile-role">${roleLabel(profile.role)}</div>
        </div>
      </div>

      <label class="donut-shell-nav-search" for="donutShellNavSearch">
        <span aria-hidden="true">⌕</span>
        <input id="donutShellNavSearch" type="search" placeholder="Find a page" autocomplete="off" aria-label="Find a school page">
      </label>

      <nav class="donut-shell-nav">${navItems(profile.role)}</nav>

      <div class="donut-shell-spacer"></div>

      <div class="donut-shell-footer">
        <button class="donut-shell-refresh" id="donutShellRefresh" type="button">↻ Refresh</button>
        <button class="donut-shell-logout" id="donutShellLogout" type="button">Log Out</button>
      </div>
    </aside>
    <div class="donut-shell-overlay" id="donutShellOverlay"></div>
  `;

  document.body.append(...wrapper.children);
  document.querySelector(".donut-shell-profile-name").textContent = name;
  document.body.classList.add("donut-shell-active");
  applySidebarCollapsed();

  const nav = document.querySelector(".donut-shell-nav");
  if (nav) {
    nav.dataset.role = String(profile.role || "");
    groupNavigation(nav);
    setupNavigationSearch(document.getElementById("donutShellNavSearch"), nav);
    nav.querySelector(".active")?.setAttribute("aria-current", "page");
    revealCurrentNavigation(nav);
  }
  renderNotificationBadges();

  document.getElementById("donutShellMenuButton")?.addEventListener("click", openShell);
  document.getElementById("donutShellCollapseButton")?.addEventListener("click", toggleSidebarCollapsed);
  document.getElementById("donutShellOverlay")?.addEventListener("click", closeShell);
  document.querySelectorAll(".donut-shell-nav a").forEach((link) => {
    link.addEventListener("click", closeShell);
  });

  document.getElementById("donutShellRefresh")?.addEventListener("click", () => {
    location.reload();
  });

  document.getElementById("donutShellLogout")?.addEventListener("click", async () => {
    await logoutEverywhere();
  });
}

async function logoutEverywhere() {
  clearCachedShellProfile();
  try {
    await bootFirebase();
    if (authApi && auth) await authApi.signOut(auth).catch(() => {});
  } catch {}
  currentProfile = null;
  cachedNotificationItems = null;
  lastNotificationFetchAt = 0;
  notificationUnreadCount = 0;
  removeShell();
  removeTeacherAiWidget();
  dispatchProfile();

  // When logout happens from any subpage, return to login page.
  if (page !== "index.html") {
    location.replace("./index.html");
  }
}

function listenToProfile(user) {
  if (unsubscribeProfile) {
    unsubscribeProfile();
    unsubscribeProfile = null;
  }

  if (!user) {
    profileResolved = true;
    currentProfile = null;
    clearCachedShellProfile();
    updateShell(null);
    enforceAccess();
    dispatchProfile();
    if (!hasVisiblePageLoader()) setLoadingBar(false);
    return;
  }

  unsubscribeProfile = firestoreApi.onSnapshot(
    firestoreApi.doc(db, "users", user.uid),
    async (snapshot) => {
      profileResolved = true;

      if (!snapshot.exists()) {
        currentProfile = null;
        clearCachedShellProfile();
        updateShell(null);
        dispatchProfile();
        setLoadingBar(false);
        await authApi.signOut(auth).catch(() => {});
        if (page !== "index.html") location.replace("./index.html");
        return;
      }

      currentProfile = {
        id: user.uid,
        ...snapshot.data()
      };

      writeCachedShellProfile(currentProfile);
      updateShell(currentProfile);
      enforceAccess();
      dispatchProfile();
      startNotificationBadgeRefresh();
      if (!hasVisiblePageLoader()) setLoadingBar(false);
    },
    async (error) => {
      console.warn("Could not listen for shell profile:", error);
      profileResolved = true;
      currentProfile = null;
      updateShell(null);
      dispatchProfile();
      setLoadingBar(false);
    }
  );
}

function bootFirebase() {
  if (firebaseBootPromise) return firebaseBootPromise;
  firebaseBootPromise = (async () => {
    try {
      const [firebaseInit, firebaseAuth, firebaseFirestore, notificationCenter] = await Promise.all([
        import("./firebase-init.js"),
        import("https://www.gstatic.com/firebasejs/12.15.0/firebase-auth.js"),
        import("https://www.gstatic.com/firebasejs/12.15.0/firebase-firestore.js"),
        import("./notification-center.js")
      ]);

      auth = firebaseInit.auth;
      db = firebaseInit.db;
      authApi = firebaseAuth;
      firestoreApi = firebaseFirestore;
      notificationApi = notificationCenter;

      firestoreApi.onSnapshot(
        firestoreApi.doc(db, "settings", "site"),
        (snapshot) => {
          currentSettings = snapshot.exists()
            ? { ...currentSettings, ...snapshot.data() }
            : currentSettings;

          enforceAccess();
        },
        (error) => {
          console.warn("Could not listen for site settings:", error);
        }
      );

      authApi.onAuthStateChanged(auth, (user) => {
        authResolved = true;
        profileResolved = false;
        if (user) {
          startFormDrafts(user);
        } else {
          draftUserId = "";
          draftObserver?.disconnect();
          draftObserver = null;
          clearInterval(notificationRefreshTimer);
          notificationRefreshTimer = null;
          cachedNotificationItems = null;
          lastNotificationFetchAt = 0;
          notificationUnreadCount = 0;
        }
        listenToProfile(user);
      });
    } catch (error) {
      console.warn("Could not initialize school shell Firebase:", error);
      setLoadingBar(false);
    }
  })();
  return firebaseBootPromise;
}

whenBodyReady(hydrateCachedShell);
bootFirebase();

// Let page code ask the shell to refresh without reloading the page.
window.DonutShell = {
  get auth() {
    return auth;
  },
  get profile() {
    return currentProfile;
  },
  get settings() {
    return currentSettings;
  },
  getCachedProfile: readCachedShellProfile,
  setLoading: setLoadingBar,
  refresh() {
    updateShell(currentProfile || (!authResolved ? readCachedShellProfile() : null));
    enforceAccess();
    dispatchProfile();
  },
  logout: logoutEverywhere
};

window.DonutDrafts = {
  save(formOrId) {
    const form = typeof formOrId === "string" ? document.getElementById(formOrId) : formOrId;
    if (form instanceof HTMLFormElement) saveFormDraft(form);
  },
  clear(formOrId) {
    const form = typeof formOrId === "string" ? document.getElementById(formOrId) : formOrId;
    if (form instanceof HTMLFormElement) clearFormDraft(form);
  },
  restore(formOrId) {
    const form = typeof formOrId === "string" ? document.getElementById(formOrId) : formOrId;
    return form instanceof HTMLFormElement ? restoreFormDraft(form) : false;
  },
  setContext(formOrId, context, restore = true) {
    const form = typeof formOrId === "string" ? document.getElementById(formOrId) : formOrId;
    if (!(form instanceof HTMLFormElement)) return false;
    if (draftSaveTimers.has(form)) saveFormDraft(form);
    clearTimeout(draftSaveTimers.get(form));
    draftSaveTimers.delete(form);
    form.dataset.draftContext = String(context || "default");
    form.querySelectorAll("[data-draft-restored]").forEach((field) => field.removeAttribute("data-draft-restored"));
    return restore ? restoreFormDraft(form) : false;
  }
};

// Keep the sidebar correct when returning to the tab after signing in/out elsewhere.
window.addEventListener("pageshow", () => {
  updateShell(currentProfile || (!authResolved ? readCachedShellProfile() : null));
  enforceAccess();
  refreshNotificationBadge();
});

window.addEventListener("focus", () => {
  updateShell(currentProfile || (!authResolved ? readCachedShellProfile() : null));
  enforceAccess();
  refreshNotificationBadge();
});

window.addEventListener("donut-data-ready", () => {
  setLoadingBar(false);
});

window.addEventListener("superstar-notifications-changed", (event) => {
  refreshNotificationBadge(event?.detail || {});
});

// --- Teacher-only AI Helper (strictly blocked for students) ---
let teacherAiActionsMod = null;
let teacherAiContext = { classes: [], students: [], subjects: [], categories: [] };

async function getTeacherAiActionsMod() {
  if (!teacherAiActionsMod) {
    teacherAiActionsMod = await import("./teacher-ai-actions.js?v=20261205g");
  }
  return teacherAiActionsMod;
}

function removeTeacherAiWidget() {
  document.getElementById("teacherAiFab")?.remove();
  document.getElementById("teacherAiDrawer")?.remove();
}

function readTeacherAiConfig() {
  try {
    const raw = JSON.parse(localStorage.getItem(TEACHER_AI_CONFIG_KEY) || "{}");
    const savedModel = String(raw.model || "").trim();
    const model = !savedModel || savedModel.startsWith("gemini-2.5") ? "gemini-3.5-flash-lite" : savedModel;
    return {
      apiKey: String(raw.apiKey || "").trim(),
      model
    };
  } catch {
    return { apiKey: "", model: "gemini-3.5-flash-lite" };
  }
}

function saveTeacherAiConfig(cfg) {
  try {
    localStorage.setItem(TEACHER_AI_CONFIG_KEY, JSON.stringify({
      apiKey: String(cfg.apiKey || "").trim(),
      model: String(cfg.model || "gemini-3.5-flash-lite")
    }));
  } catch {}
}

function formatAiChatText(value) {
  return escapeAiHtml(value)
    .replace(/^### (.+)$/gm, "<strong style=\"display:block;color:#ffb74d;margin:4px 0 2px;\">$1</strong>")
    .replace(/^## (.+)$/gm, "<strong style=\"display:block;color:#ffb74d;font-size:.95rem;margin:6px 0 2px;\">$1</strong>")
    .replace(/^[-*] (.+)$/gm, "• $1")
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/\*(.+?)\*/g, "<em>$1</em>")
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>')
    .replaceAll("\n", "<br>");
}

function escapeAiHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function renderTeacherAiMessages() {
  const box = document.getElementById("teacherAiMessages");
  if (!box) return;
  if (!teacherAiHistory.length) {
    box.innerHTML = `
      <div class="teacher-ai-msg assistant">
        Hi! I'm your <strong>Teacher AI Helper</strong> (teachers &amp; admins only — students cannot see or use this).<br><br>
        Ask me to draft quiz questions, lesson plans, announcements, or grading feedback. Click <strong>⚙️ Key</strong> to add a free Gemini API key, or use <strong>Open Gemini / ChatGPT</strong> below.
      </div>
    `;
    return;
  }
  box.innerHTML = teacherAiHistory.map((msg, idx) => {
    const actionsHtml = msg.role === "assistant" && Array.isArray(msg.actions) && msg.actions.length
      ? msg.actions.map((action, aIdx) => {
          const desc = teacherAiActionsMod
            ? teacherAiActionsMod.describeAction(action, teacherAiContext)
            : { icon: "⚡", title: action.payload?.type || "Action", lines: [] };
          const previewBtnHtml = `<button class="teacher-ai-preview-btn" type="button" data-ai-preview="${idx}:${aIdx}">${action.showPreview ? "Hide preview" : "👁 Preview"}</button>`;
          const previewBoxHtml = action.showPreview && teacherAiActionsMod?.renderActionPreviewHtml
            ? `<div class="teacher-ai-preview-box">${teacherAiActionsMod.renderActionPreviewHtml(action, teacherAiContext)}</div>`
            : "";
          const statusHtml = action.status === "pending"
            ? `<div class="teacher-ai-action-buttons">
                ${previewBtnHtml}
                <button class="teacher-ai-approve-btn" type="button" data-ai-approve="${idx}:${aIdx}">✅ Approve &amp; Run</button>
                <button class="teacher-ai-reject-btn" type="button" data-ai-reject="${idx}:${aIdx}">✕ Reject</button>
              </div>`
            : action.status === "rejecting"
              ? `<div class="teacher-ai-reject-box">
                  <input class="teacher-ai-reject-input" type="text" data-ai-reject-input="${idx}:${aIdx}" placeholder="What should I change? (optional)">
                  <div class="teacher-ai-action-buttons">
                    ${previewBtnHtml}
                    <button class="teacher-ai-approve-btn" type="button" data-ai-reject-send="${idx}:${aIdx}">Revise with AI</button>
                    <button class="teacher-ai-reject-btn" type="button" data-ai-reject-only="${idx}:${aIdx}">Just reject</button>
                  </div>
                </div>`
              : `<div class="teacher-ai-action-buttons" style="align-items:center;">
                  ${previewBtnHtml}
                  <span class="teacher-ai-action-status ${escapeAiHtml(action.status)}">${
                    action.status === "approved"
                      ? `✅ Approved: ${escapeAiHtml(action.statusNote || "Done")}`
                      : action.status === "rejected"
                        ? `✕ Rejected${action.statusNote ? ` — "${escapeAiHtml(action.statusNote)}"` : ""}`
                        : `⚠ Failed: ${escapeAiHtml(action.statusNote || "Error")}`
                  }</span>
                </div>`;
          return `
            <div class="teacher-ai-action-card">
              <div class="teacher-ai-action-head">${desc.icon} ${escapeAiHtml(desc.title)}</div>
              ${desc.lines.length ? `<div class="teacher-ai-action-summary">${desc.lines.map((l) => escapeAiHtml(l)).join("<br>")}</div>` : ""}
              ${previewBoxHtml}
              ${statusHtml}
            </div>
          `;
        }).join("")
      : "";
    return `
      <div class="teacher-ai-msg ${msg.role === "user" ? "user" : "assistant"}">
        ${msg.text ? `<div>${formatAiChatText(msg.text)}</div>` : ""}
        ${actionsHtml}
        ${msg.role === "assistant" && msg.text ? `
          <div class="teacher-ai-msg-actions">
            <button class="teacher-ai-mini-btn" type="button" data-ai-copy="${idx}">Copy</button>
          </div>
        ` : ""}
      </div>
    `;
  }).join("");
  box.scrollTop = box.scrollHeight;
}

function syncTeacherAiWidget(profile) {
  if (!profile || !isStaffRole(profile.role) || isMaintenancePage) {
    removeTeacherAiWidget();
    return;
  }
  if (document.getElementById("teacherAiFab")) return;

  const fab = document.createElement("button");
  fab.id = "teacherAiFab";
  fab.className = "teacher-ai-fab";
  fab.type = "button";
  fab.textContent = "✨ AI Helper";

  const drawer = document.createElement("section");
  drawer.id = "teacherAiDrawer";
  drawer.className = "teacher-ai-drawer hidden";
  drawer.setAttribute("aria-label", "Teacher AI Helper");

  const cfg = readTeacherAiConfig();
  drawer.innerHTML = `
    <div class="teacher-ai-header">
      <strong>✨ Teacher AI Helper</strong>
      <div class="teacher-ai-header-actions">
        <button class="teacher-ai-mini-btn" id="teacherAiKeyToggle" type="button">⚙️ Key</button>
        <button class="teacher-ai-mini-btn" id="teacherAiClearBtn" type="button">Clear</button>
        <button class="teacher-ai-mini-btn" id="teacherAiCloseBtn" type="button" aria-label="Close">×</button>
      </div>
    </div>
    <div class="teacher-ai-settings hidden" id="teacherAiSettings">
      <div>Gemini API Key (saved only in your browser · <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener noreferrer">Get free key</a>)</div>
      <input id="teacherAiApiKeyInput" type="password" placeholder="AIza..." value="${escapeAiHtml(cfg.apiKey)}">
      <div style="display:flex;gap:8px;align-items:center;">
        <select id="teacherAiModelSelect" style="flex:1;">
          <option value="gemini-3.5-flash-lite"${cfg.model === "gemini-3.5-flash-lite" ? " selected" : ""}>gemini-3.5-flash-lite (Fast &amp; Free)</option>
          <option value="gemini-3.5-flash"${cfg.model === "gemini-3.5-flash" ? " selected" : ""}>gemini-3.5-flash (Balanced)</option>
          <option value="gemini-3.5-pro"${cfg.model === "gemini-3.5-pro" ? " selected" : ""}>gemini-3.5-pro (Smart)</option>
        </select>
        <button class="teacher-ai-mini-btn" id="teacherAiSaveKeyBtn" type="button">Save key</button>
      </div>
      <div id="teacherAiKeyStatus" style="color:#79e8ad;font-weight:700;"></div>
    </div>
    <div class="teacher-ai-chips">
      <button class="teacher-ai-mini-btn" type="button" data-ai-chip="announcement">📢 Send announcement</button>
      <button class="teacher-ai-mini-btn" type="button" data-ai-chip="quiz">📝 Create quiz</button>
      <button class="teacher-ai-mini-btn" type="button" data-ai-chip="grade">📊 Add grade</button>
      <button class="teacher-ai-mini-btn" type="button" data-ai-chip="calendar">🗓️ Add calendar</button>
    </div>
    <div class="teacher-ai-messages" id="teacherAiMessages"></div>
    <form class="teacher-ai-form" id="teacherAiForm">
      <div class="teacher-ai-form-row">
        <textarea id="teacherAiInput" placeholder="Ask AI to write quiz questions, explanations, announcements..."></textarea>
        <button class="teacher-ai-send-btn" id="teacherAiSendBtn" type="submit">Send</button>
      </div>
      <div class="teacher-ai-external-row">
        <span>Or copy &amp; open in:</span>
        <div style="display:flex;gap:6px;">
          <button class="teacher-ai-mini-btn" id="teacherAiOpenGemini" type="button">Open Gemini ↗</button>
          <button class="teacher-ai-mini-btn" id="teacherAiOpenChatGpt" type="button">Open ChatGPT ↗</button>
        </div>
      </div>
    </form>
  `;

  document.body.appendChild(fab);
  document.body.appendChild(drawer);
  renderTeacherAiMessages();

  fab.addEventListener("click", () => {
    drawer.classList.toggle("hidden");
    if (!drawer.classList.contains("hidden")) {
      document.getElementById("teacherAiInput")?.focus();
    }
  });

  document.getElementById("teacherAiCloseBtn")?.addEventListener("click", () => {
    drawer.classList.add("hidden");
  });

  document.getElementById("teacherAiKeyToggle")?.addEventListener("click", () => {
    document.getElementById("teacherAiSettings")?.classList.toggle("hidden");
  });

  document.getElementById("teacherAiSaveKeyBtn")?.addEventListener("click", () => {
    const apiKey = document.getElementById("teacherAiApiKeyInput")?.value || "";
    const model = document.getElementById("teacherAiModelSelect")?.value || "gemini-3.5-flash-lite";
    saveTeacherAiConfig({ apiKey, model });
    const status = document.getElementById("teacherAiKeyStatus");
    if (status) status.textContent = apiKey.trim() ? "Key saved in this browser." : "Key cleared.";
  });

  document.getElementById("teacherAiClearBtn")?.addEventListener("click", () => {
    teacherAiHistory = [];
    renderTeacherAiMessages();
  });

  document.getElementById("teacherAiMessages")?.addEventListener("click", async (event) => {
    const copyIdx = event.target.dataset.aiCopy;
    if (copyIdx !== undefined && teacherAiHistory[Number(copyIdx)]) {
      navigator.clipboard?.writeText(teacherAiHistory[Number(copyIdx)].text).catch(() => {});
      event.target.textContent = "Copied!";
      setTimeout(() => { event.target.textContent = "Copy"; }, 1200);
      return;
    }

    const previewRef = event.target.dataset.aiPreview;
    if (previewRef) {
      const [mIdx, aIdx] = previewRef.split(":").map(Number);
      const action = teacherAiHistory[mIdx]?.actions?.[aIdx];
      if (!action) return;
      action.showPreview = !action.showPreview;
      renderTeacherAiMessages();
      return;
    }

    const approveRef = event.target.dataset.aiApprove;
    if (approveRef) {
      const [mIdx, aIdx] = approveRef.split(":").map(Number);
      const action = teacherAiHistory[mIdx]?.actions?.[aIdx];
      if (!action || action.status !== "pending") return;
      event.target.disabled = true;
      event.target.textContent = "Running...";
      try {
        await bootFirebase();
        const mod = await getTeacherAiActionsMod();
        teacherAiContext = await mod.loadSchoolContext(db, firestoreApi);
        const note = await mod.executeApprovedAction(action, {
          db,
          auth,
          profile: currentProfile || profile,
          firestoreApi,
          context: teacherAiContext
        });
        action.status = "approved";
        action.statusNote = note;
      } catch (err) {
        action.status = "failed";
        action.statusNote = err?.message || "Action failed.";
      }
      renderTeacherAiMessages();
      return;
    }

    const rejectRef = event.target.dataset.aiReject;
    if (rejectRef) {
      const [mIdx, aIdx] = rejectRef.split(":").map(Number);
      const action = teacherAiHistory[mIdx]?.actions?.[aIdx];
      if (!action || action.status !== "pending") return;
      action.status = "rejecting";
      renderTeacherAiMessages();
      document.querySelector(`[data-ai-reject-input="${mIdx}:${aIdx}"]`)?.focus();
      return;
    }

    const rejectOnlyRef = event.target.dataset.aiRejectOnly;
    if (rejectOnlyRef) {
      const [mIdx, aIdx] = rejectOnlyRef.split(":").map(Number);
      const action = teacherAiHistory[mIdx]?.actions?.[aIdx];
      if (!action) return;
      action.status = "rejected";
      action.statusNote = "";
      renderTeacherAiMessages();
      return;
    }

    const rejectSendRef = event.target.dataset.aiRejectSend;
    if (rejectSendRef) {
      const [mIdx, aIdx] = rejectSendRef.split(":").map(Number);
      const action = teacherAiHistory[mIdx]?.actions?.[aIdx];
      if (!action) return;
      const feedback = document.querySelector(`[data-ai-reject-input="${mIdx}:${aIdx}"]`)?.value.trim() || "";
      const desc = teacherAiActionsMod
        ? teacherAiActionsMod.describeAction(action, teacherAiContext)
        : { title: action.payload?.type || "action" };
      action.status = "rejected";
      action.statusNote = feedback;
      renderTeacherAiMessages();
      if (feedback) {
        const inputEl = document.getElementById("teacherAiInput");
        if (inputEl) {
          inputEl.value = `Please revise "${desc.title}": ${feedback}`;
          document.getElementById("teacherAiForm")?.requestSubmit();
        }
      }
    }
  });

  document.getElementById("teacherAiMessages")?.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && event.target.matches?.("[data-ai-reject-input]")) {
      event.preventDefault();
      const ref = event.target.dataset.aiRejectInput;
      document.querySelector(`[data-ai-reject-send="${ref}"]`)?.click();
    }
  });

  drawer.querySelectorAll("[data-ai-chip]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const input = document.getElementById("teacherAiInput");
      if (!input) return;
      const chip = btn.dataset.aiChip;
      if (chip === "quiz") {
        const grade = document.querySelector("#quizGrade option:checked")?.textContent?.trim();
        const subject = document.querySelector("#quizSubject option:checked")?.textContent?.trim();
        const topic = document.querySelector("#quizCategory option:checked")?.textContent?.trim();
        const ctxParts = [grade, subject, topic].filter((v) => v && !v.startsWith("Select"));
        input.value = `Create a private 5-question quiz${ctxParts.length ? ` for ${ctxParts.join(" - ")}` : ""} (mix of multiple choice, true/false, and written) with hidden teacher answer notes.`;
      } else if (chip === "announcement") {
        input.value = "Send an announcement to everyone about: ";
      } else if (chip === "grade") {
        input.value = "Set a grade for [student name] in [subcategory] to [score].";
      } else if (chip === "calendar") {
        input.value = "Add a calendar event on [YYYY-MM-DD] titled: ";
      }
      input.focus();
    });
  });

  const openExternal = (url) => {
    const text = document.getElementById("teacherAiInput")?.value.trim();
    if (text) navigator.clipboard?.writeText(text).catch(() => {});
    window.open(url, "_blank", "noopener,noreferrer");
  };
  document.getElementById("teacherAiOpenGemini")?.addEventListener("click", () => openExternal("https://gemini.google.com/app"));
  document.getElementById("teacherAiOpenChatGpt")?.addEventListener("click", () => openExternal("https://chatgpt.com/"));

  const inputEl = document.getElementById("teacherAiInput");
  inputEl?.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      document.getElementById("teacherAiForm")?.requestSubmit();
    }
  });

  document.getElementById("teacherAiForm")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const prompt = inputEl?.value.trim() || "";
    if (!prompt) return;

    const currentCfg = readTeacherAiConfig();
    if (!currentCfg.apiKey) {
      teacherAiHistory.push({ role: "user", text: prompt });
      teacherAiHistory.push({
        role: "assistant",
        text: "No Gemini API key is saved yet. Click ⚙️ Key above to paste a free Google AI Studio key, or click Open Gemini ↗ / Open ChatGPT ↗ below (your prompt will be copied)."
      });
      renderTeacherAiMessages();
      document.getElementById("teacherAiSettings")?.classList.remove("hidden");
      return;
    }

    const sendBtn = document.getElementById("teacherAiSendBtn");
    if (sendBtn) sendBtn.disabled = true;
    teacherAiHistory.push({ role: "user", text: prompt });
    if (inputEl) inputEl.value = "";
    renderTeacherAiMessages();

    try {
      await bootFirebase();
      const mod = await getTeacherAiActionsMod();
      teacherAiContext = await mod.loadSchoolContext(db, firestoreApi);
      const sysPrompt = mod.buildTeacherSystemPrompt(teacherAiContext, currentProfile || profile);

      const contents = teacherAiHistory.slice(-10).map((m) => ({
        role: m.role === "user" ? "user" : "model",
        parts: [{ text: m.text || "(proposed action)" }]
      }));
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(currentCfg.model)}:generateContent?key=${encodeURIComponent(currentCfg.apiKey)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            systemInstruction: {
              parts: [{ text: sysPrompt }]
            },
            contents
          })
        }
      );
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json?.error?.message || `API error (${res.status})`);
      }
      const reply = json?.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("") || "No response returned.";
      const { cleanText, actions } = mod.parseAiActions(reply.trim());
      teacherAiHistory.push({ role: "assistant", text: cleanText, actions });
    } catch (err) {
      teacherAiHistory.push({ role: "assistant", text: `Error: ${err?.message || "Could not reach Gemini API."}` });
    } finally {
      if (sendBtn) sendBtn.disabled = false;
      renderTeacherAiMessages();
    }
  });
}
