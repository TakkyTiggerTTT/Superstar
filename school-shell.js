import { initializeApp, getApp, getApps } from "https://www.gstatic.com/firebasejs/12.15.0/firebase-app.js";
import { getAuth, onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/12.15.0/firebase-auth.js";
import { getFirestore, doc, getDoc, onSnapshot } from "https://www.gstatic.com/firebasejs/12.15.0/firebase-firestore.js";

const firebaseConfig = {
  apiKey: "AIzaSyDHc7HwBlR6N_GBkpbmMudhN_RZ9P7yqFk",
  authDomain: "donut-grade-portal.firebaseapp.com",
  projectId: "donut-grade-portal",
  storageBucket: "donut-grade-portal.firebasestorage.app",
  messagingSenderId: "154823535840",
  appId: "1:154823535840:web:b25deb1c1f3cb9405cb485"
};

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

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
const FORM_DRAFT_PREFIX = "superstar.formDraft";
const DRAFT_EXCLUDED_FORM_PATTERN = /(login|sign[-_]?in|auth|password|ban|delete|takequiz)/i;
const draftTouchedFields = new WeakSet();
const draftSaveTimers = new Map();
let draftUserId = "";
let draftObserver = null;
let draftRestoreTimer = null;
let draftListenersReady = false;
let restoringDraft = false;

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
    ["savelists.html", "💾", "SaveList", true],
    ["accounts.html", "🔑", "Student Accounts", staff],
    ["activity.html", "🧾", "Activity Log", management],
    ["student-access.html", "ID", "Student Access", management],
    ["owner.html", "👑", "Owner", management]
  ];

  return items
    .filter((item) => item[3])
    .map(([file, icon, label]) => `
      <a class="donut-shell-nav-item${activeFor(file)}" href="./${file}">
        <span class="donut-shell-nav-icon">${icon}</span>
        <span>${label}</span>
      </a>
    `)
    .join("");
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
    if (auth.currentUser && !profileResolved) return;

    // Owners and co-owners may still access the site while WIP mode is on.
    if (isManagementRole(currentProfile?.role)) return;

    redirectToMaintenance();
    return;
  }

  // If WIP is off, maintenance page should leave automatically.
  if (isMaintenancePage) {
    location.replace(auth.currentUser ? "./dashboard.html" : "./index.html");
    return;
  }

  // Owner page access is handled inside owner.html, not here.
}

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
    return;
  }

  let sidebar = document.getElementById("donutShellSidebar");

  if (!sidebar) {
    injectShell(profile);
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
    nav.innerHTML = navItems(profile.role);
    nav.querySelectorAll("a").forEach((link) => {
      link.addEventListener("click", closeShell);
    });
  }

  document.body.classList.add("donut-shell-active");
  applySidebarCollapsed();
}

function openShell() {
  document.getElementById("donutShellSidebar")?.classList.add("open");
  document.getElementById("donutShellOverlay")?.classList.add("open");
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
  await signOut(auth).catch(() => {});
  currentProfile = null;
  removeShell();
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
    updateShell(null);
    enforceAccess();
    dispatchProfile();
    return;
  }

  unsubscribeProfile = onSnapshot(
    doc(db, "users", user.uid),
    async (snapshot) => {
      profileResolved = true;

      if (!snapshot.exists()) {
        currentProfile = null;
        updateShell(null);
        dispatchProfile();
        await signOut(auth).catch(() => {});
        if (page !== "index.html") location.replace("./index.html");
        return;
      }

      currentProfile = {
        id: user.uid,
        ...snapshot.data()
      };

      updateShell(currentProfile);
      enforceAccess();
      dispatchProfile();
    },
    async (error) => {
      console.warn("Could not listen for shell profile:", error);
      profileResolved = true;
      currentProfile = null;
      updateShell(null);
      dispatchProfile();
    }
  );
}

onSnapshot(
  doc(db, "settings", "site"),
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

onAuthStateChanged(auth, (user) => {
  authResolved = true;
  profileResolved = false;
  if (user) {
    startFormDrafts(user);
  } else {
    draftUserId = "";
    draftObserver?.disconnect();
    draftObserver = null;
  }
  listenToProfile(user);
});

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
  refresh() {
    updateShell(currentProfile);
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
  updateShell(currentProfile);
  enforceAccess();
});

window.addEventListener("focus", () => {
  updateShell(currentProfile);
  enforceAccess();
});
