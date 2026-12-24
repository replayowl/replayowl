import type { SessionSummary } from "../shared/protocol.ts";
import { api, errorText, postJson } from "./api.ts";
import { config, issuesPage, listPage, replayPage, sessionsApi, setupNav } from "./config.ts";
import { firstRecording, setupGuide, type Setup } from "./setup.ts";
import { OWL_SVG, describeUA, formatDuration, h, hostOf, pathOf, relativeTime, svg } from "./util.ts";

const PLAY = '<svg viewBox="0 0 16 16"><path d="M3 1.5v13L14 8z"/></svg>';
const TRASH = '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M9 3h6l1 2h4v2H4V5h4zm-3 6h12l-1 12H7z"/></svg>';

const brand = document.getElementById("brand") as HTMLAnchorElement;
brand.prepend(svg(OWL_SVG));
brand.href = listPage;
setupNav();

const list = document.getElementById("sessions")!;
const form = document.getElementById("search-form") as HTMLFormElement;
const more = document.getElementById("more")!;
const moreBtn = document.getElementById("more-btn")!;
const clearBtn = document.getElementById("clear-btn")!;
const input = (id: string) => document.getElementById(id) as HTMLInputElement;
const select = (id: string) => document.getElementById(id) as HTMLSelectElement;

// Query parameter, form control. Text and number fields map one to one.
const FIELDS: [string, string][] = [["site", "q-site"], ["user", "q-user"], ["url", "q-url"], ["minDuration", "q-min-dur"], ["maxDuration", "q-max-dur"], ["minPages", "q-min-pages"], ["device", "q-device"]];
const TIMES: [string, string][] = [["from", "q-from"], ["to", "q-to"]];
const PANEL = ["from", "to", "minDuration", "maxDuration", "minPages", "device", "errors", "rage"];

// The site works like a project: it is remembered, survives Clear, and a visit without a query reopens it.
// Kept per dashboard: on a host with several projects, a site of one project means nothing in another.
const SITE_KEY = "replayowl.site" + config.base;
function storedSite(): string {
  try {
    return localStorage.getItem(SITE_KEY) || "";
  } catch {
    return "";
  }
}
function storeSite(site: string) {
  try {
    if (site) localStorage.setItem(SITE_KEY, site);
    else localStorage.removeItem(SITE_KEY);
  } catch {
    /* private mode */
  }
}
/** Only the site, which alone does not count as a search. */
const siteOnly = (p: URLSearchParams) => !p.toString() || (p.has("site") && [...p.keys()].length === 1);

let query = new URLSearchParams(location.search);
query.delete("cursor");
if (!query.toString() && storedSite()) {
  query.set("site", storedSite());
  history.replaceState(null, "", "?" + query);
}
let sessions: SessionSummary[] = [];
let nextCursor: string | null = null;
let pagesLoaded = 1;
// Bumped by every request; a response is applied only if no newer request started since.
let generation = 0;
/** The install guide while the project is empty. It does its own checking, so the refresh below rests. */
let setup: Setup | null = null;

/** datetime-local value for a timestamp, in local time. */
const localInput = (ms: number) => new Date(ms - new Date(ms).getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

function formQuery(): URLSearchParams {
  const p = new URLSearchParams();
  // An issue filter comes from the Issues page and stays until Clear.
  if (query.get("issue")) p.set("issue", query.get("issue")!);
  for (const [name, id] of FIELDS) {
    const v = (document.getElementById(id) as HTMLInputElement | HTMLSelectElement).value.trim();
    if (v) p.set(name, v);
  }
  if (p.has("url") && select("q-mode").value !== "prefix") p.set("urlMode", select("q-mode").value);
  for (const [name, id] of TIMES) {
    const t = input(id).value ? new Date(input(id).value).getTime() : NaN;
    if (Number.isFinite(t)) p.set(name, String(t));
  }
  if (input("q-errors").checked) p.set("errors", "1");
  if (input("q-rage").checked) p.set("rage", "1");
  return p;
}

function fillForm(p: URLSearchParams) {
  addSiteOption(p.get("site") || "");
  for (const [name, id] of FIELDS) (document.getElementById(id) as HTMLInputElement | HTMLSelectElement).value = p.get(name) || "";
  select("q-mode").value = p.get("urlMode") || "prefix";
  for (const [name, id] of TIMES) {
    const t = Number(p.get(name));
    input(id).value = p.get(name) && Number.isFinite(t) ? localInput(t) : "";
  }
  input("q-errors").checked = p.get("errors") === "1";
  input("q-rage").checked = p.get("rage") === "1";
  setPanel(PANEL.some((k) => p.has(k)));
  clearBtn.hidden = siteOnly(p);
}

/** Keeps a site that is in the query selectable before (or without) the site list. */
function addSiteOption(site: string, sessions?: number) {
  const box = select("q-site");
  if (!site) return;
  let opt = [...box.options].find((o) => o.value === site);
  if (!opt) opt = box.appendChild(h("option", { value: site }, site));
  if (sessions !== undefined) opt.textContent = site + " (" + sessions + ")";
  box.hidden = false;
}

async function loadSites() {
  try {
    const res = await api(sessionsApi + "/sites");
    if (!res.ok) return;
    const { sites } = (await res.json()) as { sites: { host: string; sessions: number }[] };
    for (const s of sites) addSiteOption(s.host, s.sessions);
    select("q-site").value = query.get("site") || "";
  } catch {
    /* the site filter stays hidden */
  }
}

function setPanel(open: boolean) {
  more.hidden = !open;
  moreBtn.setAttribute("aria-expanded", String(open));
}

function search(p: URLSearchParams) {
  query = p;
  storeSite(p.get("site") || "");
  history.pushState(null, "", p.toString() ? "?" + p : location.pathname);
  clearBtn.hidden = siteOnly(p);
  void load();
}

form.addEventListener("submit", (e) => {
  e.preventDefault();
  search(formQuery());
});
moreBtn.onclick = () => setPanel(more.hidden);
select("q-site").onchange = () => search(formQuery());
clearBtn.onclick = () => {
  const p = new URLSearchParams();
  if (query.get("site")) p.set("site", query.get("site")!);
  fillForm(p);
  search(p);
};
// Back and forward between searches, and back from a replay when the page is restored from cache.
addEventListener("popstate", () => {
  query = new URLSearchParams(location.search);
  fillForm(query);
  void load();
});
fillForm(query);
void loadSites();

function render() {
  const shown = sessions;
  const site = query.get("site");
  const sub = document.getElementById("subtitle")!;
  sub.textContent = query.get("issue") ? "Visits with " : !siteOnly(query) ? "Matching visits, newest first." : site ? "Recorded visits to " + site + ", newest first." : "Recorded visits, newest first.";
  if (query.get("issue")) sub.append(h("a", { href: issuesPage + "?fp=" + encodeURIComponent(query.get("issue")!) }, "this issue"), ", newest first.");
  const empty = !sessions.length && !query.toString();
  document.body.classList.toggle("setting-up", empty);
  if (empty) {
    sub.textContent = "Nothing recorded yet.";
    if (setup) return;
    const snippet = config.snippet || '<script src="' + location.origin + '/recorder.js" data-endpoint="' + location.origin + '/api/ingest" defer></script>';
    setup = setupGuide(snippet, (first) => {
      document.querySelector(".setup-done")?.remove();
      list.before(firstRecording(first));
      void load();
      void loadSites();
    });
    list.replaceChildren(setup.element);
    return;
  }
  setup?.stop();
  setup = null;
  list.innerHTML = "";
  list.append(
    h("div", { class: "row head" }, h("span"), h("span", {}, "Entry page"), h("span", { class: "hide-sm" }, "User"), h("span", { class: "hide-sm" }, "Started"), h("span", {}, "Duration"), h("span", { class: "hide-sm" }, "Device"), h("span", { class: "hide-sm" }, "Signals"), h("span")),
  );
  if (!shown.length) {
    list.append(h("div", { class: "empty-panel" }, "No sessions match this search."));
    return;
  }
  for (const s of shown) {
    const signals = h("span", { class: "signals hide-sm" });
    if (s.errors) signals.append(h("span", { class: "tag red" }, s.errors + (s.errors === 1 ? " error" : " errors")));
    if (s.rageClicks) signals.append(h("span", { class: "tag red" }, s.rageClicks + " rage " + (s.rageClicks === 1 ? "click" : "clicks")));
    if (s.pages > 1) signals.append(h("span", { class: "tag plum" }, s.pages + " pages"));
    signals.append(h("span", { class: "tag" }, s.clicks + (s.clicks === 1 ? " click" : " clicks")));
    const del = h("button", { class: "del", title: "Delete session", "aria-label": "Delete session" }, svg(TRASH));
    del.onclick = async (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!confirm("Delete this session? This cannot be undone.")) return;
      const res = await api(sessionsApi + "/" + encodeURIComponent(s.id), { method: "DELETE" });
      if (!res.ok) {
        alert("Could not delete the session. " + (await errorText(res)));
        return;
      }
      sessions = sessions.filter((x) => x.id !== s.id);
      render();
    };
    const user = h("span", { class: "user hide-sm" });
    for (const uid of s.userIds.slice(0, 2)) {
      const b = h("button", { type: "button", class: "user-link", title: "Show sessions of " + uid }, uid);
      b.onclick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        const p = new URLSearchParams();
        if (query.get("site")) p.set("site", query.get("site")!);
        p.set("user", uid);
        fillForm(p);
        search(p);
      };
      user.append(b);
    }
    if (s.userIds.length > 2) user.append(h("small", { class: "muted", title: s.userIds.slice(2).join(", ") }, "+" + (s.userIds.length - 2)));
    if (!s.userIds.length) user.append(h("span", { class: "muted" }, "Anonymous"));
    list.append(
      h("a", { class: "row", href: replayPage(s.id) },
        h("span", { class: "play-dot" }, svg(PLAY)),
        h("span", { class: "entry" }, h("b", {}, pathOf(s.firstUrl) || "/"), h("small", {}, hostOf(s.firstUrl) + (s.lastUrl !== s.firstUrl ? "  to " + pathOf(s.lastUrl) : ""))),
        user,
        h("span", { class: "muted hide-sm", title: new Date(s.startedAt).toLocaleString() }, relativeTime(s.startedAt)),
        h("span", { class: "num" }, formatDuration(s.duration)),
        h("span", { class: "muted hide-sm" }, describeUA(s.ua), h("br"), h("small", { class: "num" }, s.w + " × " + s.h)),
        signals,
        config.canDelete ? del : h("span"),
      ),
    );
  }
  if (nextCursor) {
    const more = h("button", { class: "btn", type: "button" }, "Load older sessions");
    more.onclick = () => loadMore(more);
    list.append(h("div", { class: "load-more" }, more));
  }
}

async function fetchPage(cursor: string | null): Promise<{ sessions: SessionSummary[]; next: string | null }> {
  const p = new URLSearchParams(query);
  if (cursor) p.set("cursor", cursor);
  const res = await api(sessionsApi + (p.toString() ? "?" + p : ""));
  if (!res.ok) throw new Error(await errorText(res));
  return res.json();
}

async function load() {
  const gen = ++generation;
  try {
    const page = await fetchPage(null);
    if (gen !== generation) return;
    sessions = page.sessions;
    nextCursor = page.next;
    pagesLoaded = 1;
    render();
  } catch (e) {
    if (gen !== generation) return;
    setup?.stop();
    setup = null;
    list.innerHTML = "";
    list.append(h("div", { class: "empty-panel" }, "Could not load sessions. " + (e as Error).message));
  }
}

async function loadMore(btn: HTMLButtonElement) {
  if (!nextCursor) return;
  btn.disabled = true;
  const gen = ++generation;
  try {
    const page = await fetchPage(nextCursor);
    if (gen !== generation) return;
    sessions = sessions.concat(page.sessions);
    nextCursor = page.next;
    pagesLoaded++;
    render();
  } catch (e) {
    if (gen !== generation) return;
    btn.disabled = false;
    btn.textContent = "Could not load more. Try again";
  }
}

void load();
// Sessions grow while visitors are active; refresh the first page quietly unless the user is searching or paging.
setInterval(() => {
  if (document.visibilityState === "visible" && !setup && siteOnly(query) && pagesLoaded === 1) void load();
}, 5000);

// Cleanup: delete sessions by last activity or start date, with the automatic policy shown when there is one.
if (config.canDelete) setupCleanup();

interface CleanupInfo {
  automatic?: { inactiveDays?: number; maxAgeDays?: number } | null;
  matching: number | null;
}

function setupCleanup() {
  const btn = document.getElementById("cleanup-btn")!;
  const dialog = document.getElementById("cleanup") as HTMLDialogElement;
  const form = document.getElementById("cleanup-form") as HTMLFormElement;
  const inactive = input("cleanup-inactive");
  const age = input("cleanup-age");
  const auto = document.getElementById("cleanup-auto")!;
  const count = document.getElementById("cleanup-count")!;
  const error = document.getElementById("cleanup-error")!;
  const ok = document.getElementById("cleanup-ok")!;
  const submit = document.getElementById("cleanup-submit") as HTMLButtonElement;
  const days = (n: number) => n + (n === 1 ? " day" : " days");
  let matching = 0;
  let counting = 0;
  let timer = 0;
  let busy = false;
  btn.hidden = false;

  const params = () => {
    const p = new URLSearchParams();
    if (inactive.value.trim()) p.set("inactiveDays", inactive.value.trim());
    if (age.value.trim()) p.set("maxAgeDays", age.value.trim());
    return p;
  };
  const fail = (msg: string) => {
    error.textContent = msg;
    error.hidden = false;
  };

  function describe(a: CleanupInfo["automatic"]) {
    if (a === undefined) {
      auto.textContent = "Deleting cannot be undone.";
      return;
    }
    if (!a) {
      auto.textContent = "Automatic cleanup is off. Set RETENTION_INACTIVE_DAYS or RETENTION_MAX_AGE_DAYS on the server to turn it on. Deleting cannot be undone.";
      return;
    }
    const rules: string[] = [];
    if (a.inactiveDays !== undefined) rules.push("after " + days(a.inactiveDays) + " without activity");
    if (a.maxAgeDays !== undefined) rules.push(days(a.maxAgeDays) + " after they started");
    auto.textContent = "Sessions are deleted automatically " + rules.join(", or ") + ". Deleting cannot be undone.";
  }

  async function refresh() {
    const p = params();
    const gen = ++counting;
    submit.disabled = true;
    error.hidden = true;
    if (!p.toString()) {
      count.textContent = "Fill in one or both. A session that matches either is deleted.";
      return;
    }
    count.textContent = "Counting matching sessions";
    try {
      const res = await api(sessionsApi + "/cleanup?" + p);
      if (gen !== counting) return;
      if (!res.ok) {
        count.textContent = "";
        return fail(await errorText(res));
      }
      const info = (await res.json()) as CleanupInfo;
      matching = info.matching || 0;
      count.textContent = matching === 0 ? "No sessions match." : matching === 1 ? "1 session matches." : matching.toLocaleString() + " sessions match.";
      submit.textContent = matching ? "Delete " + matching.toLocaleString() + (matching === 1 ? " session" : " sessions") : "Delete sessions";
      submit.disabled = busy || matching === 0;
    } catch (e) {
      if (gen === counting) fail((e as Error).message);
    }
  }

  btn.onclick = async () => {
    form.reset();
    error.hidden = true;
    ok.hidden = true;
    submit.textContent = "Delete sessions";
    submit.disabled = true;
    auto.textContent = "";
    dialog.showModal();
    try {
      const res = await api(sessionsApi + "/cleanup");
      const info = res.ok ? ((await res.json()) as CleanupInfo) : { matching: null };
      describe(info.automatic);
      // Start from the automatic policy, so the count shows what it will remove next.
      if (info.automatic) {
        if (info.automatic.inactiveDays !== undefined) inactive.value = String(info.automatic.inactiveDays);
        if (info.automatic.maxAgeDays !== undefined) age.value = String(info.automatic.maxAgeDays);
      }
    } catch {
      describe(undefined);
    }
    void refresh();
  };
  for (const el of [inactive, age]) {
    el.addEventListener("input", () => {
      ok.hidden = true;
      clearTimeout(timer);
      timer = setTimeout(() => void refresh(), 300) as unknown as number;
    });
  }
  document.getElementById("cleanup-cancel")!.onclick = () => dialog.close();
  dialog.addEventListener("cancel", (e) => {
    if (busy) e.preventDefault();
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (busy || !matching) return;
    if (!confirm("Delete " + matching.toLocaleString() + (matching === 1 ? " session" : " sessions") + "? This cannot be undone.")) return;
    const p = params();
    const body = { inactiveDays: p.get("inactiveDays") || undefined, maxAgeDays: p.get("maxAgeDays") || undefined };
    busy = true;
    submit.disabled = true;
    error.hidden = true;
    ok.hidden = true;
    let removed = 0;
    try {
      // The server deletes a batch per call; repeat until nothing matching is left.
      for (;;) {
        const r = await postJson(sessionsApi + "/cleanup", body);
        if (r.status === 401) {
          location.href = "/login?next=" + encodeURIComponent(location.pathname + location.search);
          return;
        }
        if (!r.ok) {
          fail(r.data.error || "Could not delete sessions (HTTP " + r.status + ").");
          break;
        }
        removed += Number(r.data.removed) || 0;
        count.textContent = "Deleted " + removed.toLocaleString() + " of " + matching.toLocaleString();
        if (!r.data.more || !r.data.removed) break;
      }
    } catch (err) {
      fail((err as Error).message);
    } finally {
      busy = false;
    }
    if (removed) {
      ok.textContent = removed === 1 ? "Deleted 1 session." : "Deleted " + removed.toLocaleString() + " sessions.";
      ok.hidden = false;
      void load();
    }
    // A failure stays on screen; otherwise recount, which also re-enables the button if any are left.
    if (error.hidden) void refresh();
    else submit.disabled = false;
  });
}

// Account: sign out and password change. With OAuth sign-in there is no password to change.
if (config.account) setupAccount();
else for (const id of ["account-btn", "logout-btn"]) document.getElementById(id)?.remove();

function setupAccount() {
  const accountBtn = document.getElementById("account-btn")!;
  accountBtn.hidden = true;
  void fetch("/api/auth/status", { credentials: "same-origin" })
    .then((r) => r.json())
    .then((s: { password?: boolean }) => (accountBtn.hidden = !s.password))
    .catch(() => {});
  document.getElementById("logout-btn")!.onclick = async () => {
    await postJson("/api/auth/logout", {});
    location.href = "/login";
  };
  const dialog = document.getElementById("account") as HTMLDialogElement;
  const pw = (id: string) => document.getElementById(id) as HTMLInputElement;
  const pwError = document.getElementById("pw-error")!;
  const pwOk = document.getElementById("pw-ok")!;
  accountBtn.onclick = () => {
    (document.getElementById("pw-form") as HTMLFormElement).reset();
    pwError.hidden = true;
    pwOk.hidden = true;
    dialog.showModal();
    pw("pw-current").focus();
  };
  document.getElementById("pw-cancel")!.onclick = () => dialog.close();
  document.getElementById("pw-form")!.addEventListener("submit", async (e) => {
    e.preventDefault();
    pwOk.hidden = true;
    const fail = (msg: string) => {
      pwError.textContent = msg;
      pwError.hidden = false;
    };
    if (pw("pw-new").value.length < 8) return fail("Use at least 8 characters for the new password.");
    if (pw("pw-new").value !== pw("pw-confirm").value) return fail("The two new passwords do not match.");
    const btn = document.getElementById("pw-submit") as HTMLButtonElement;
    btn.disabled = true;
    try {
      const r = await postJson("/api/auth/password", { current: pw("pw-current").value, password: pw("pw-new").value });
      if (!r.ok) return fail(r.data.error || "Could not change the password (HTTP " + r.status + ").");
      pwError.hidden = true;
      pwOk.hidden = false;
      (document.getElementById("pw-form") as HTMLFormElement).reset();
    } finally {
      btn.disabled = false;
    }
  });
}
