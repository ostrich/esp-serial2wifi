import { ApiClient, createPoll, Notice, readPreference, savePreference } from "./core.js";
import {
  deviceRestarted,
  validStatus,
  validCapabilities,
  reportedAddress,
  signalText,
  health,
  resets,
  uptime,
  bytes,
  count,
  SerialErrorTracker
} from "./status.js";

const $ = (selector) => document.querySelector(selector);
// A response may remain allocated on the ESP until its TCP ACK arrives.
// Serialize API reads/writes so capture/status/forms share one memory budget.
const api = new ApiClient({ concurrency: 1 }),
  notice = new Notice($("#notice"));
const statusPath = "/api/v1/status",
  capabilitiesPath = "/api/v1/capabilities";
let workflowView = null,
  currentRoute = "dashboard",
  routeGeneration = 0;
// The shell owns the fixed navigation links, including hidden feature routes.
const links = document.querySelectorAll("#navigation [data-route]");
const known = Array.from(links, (link) => link.hash);
let deviceOperation = null,
  pageActive = true,
  routeLoading = false,
  capGeneration = 0;
function available() {
  return pageActive && !routeLoading && !deviceOperation;
}
function syncShell() {
  const allowed = available();
  if (allowed) poll?.start();
  else poll?.stop();
  $("#refresh").disabled = !allowed || !poll || !!api.pending.get(statusPath);
  $("#retry").disabled = !allowed || !!api.pending.get(statusPath);
  $("#retry-features").disabled = !allowed || !!api.pending.get(capabilitiesPath);
}
const serialTracker = new SerialErrorTracker();
let serialReport = null;
let poll,
  snapshot = null,
  capabilities = null,
  updated = null,
  stale = false,
  capFlight = null,
  capController;
const time = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit"
});
const narrow = matchMedia("(max-width:48rem)");
$(".skip").addEventListener("click", (event) => {
  event.preventDefault();
  $("#main").focus();
});

function theme(value) {
  document.documentElement.dataset.theme = value;
  $("#theme").setAttribute("aria-label", value === "dark" ? "Use light theme" : "Use dark theme");
  savePreference("theme", value);
}
const savedTheme = readPreference("theme", ["light", "dark"], null);
theme(
  ["light", "dark"].includes(savedTheme)
    ? savedTheme
    : matchMedia("(prefers-color-scheme:dark)").matches
      ? "dark"
      : "light"
);
$("#theme").addEventListener("click", () =>
  theme(document.documentElement.dataset.theme === "dark" ? "light" : "dark")
);
function menu(open) {
  $("#navigation").hidden = narrow.matches && !open;
  $("#menu").setAttribute("aria-expanded", String(open && narrow.matches));
}
$("#menu").addEventListener("click", () =>
  menu($("#menu").getAttribute("aria-expanded") !== "true")
);
document.addEventListener("keydown", (event) => {
  if (
    event.key === "Escape" &&
    narrow.matches &&
    $("#menu").getAttribute("aria-expanded") === "true"
  ) {
    menu(false);
    $("#menu").focus();
  }
});
narrow.addEventListener("change", () => menu(false));
menu(false);

import { el, configurationFile } from "./core.js";
function field(tag, key, className) {
  const node = el(tag, "", className);
  node.dataset.field = key;
  return node;
}
function action(label, href, primary = false) {
  const link = el("a", label, "action" + (primary ? " primary" : ""));
  link.href = href;
  return link;
}
function setText(node, value) {
  if (node.textContent !== String(value)) node.textContent = value;
}
function state(value, label) {
  $("#connection").dataset.state = value;
  setText($("#connection"), label);
}
const systemFields = [
  ["Firmware", "version"],
  ["SDK", "sdk"],
  ["Active slot", "slot"],
  ["Flash capacity", "flash"],
  ["Free memory", "heap"],
  ["Reset reason", "reset"],
  ["Image compatibility", "abi"],
  ["Web interface address", "address"],
  ["Reported IP", "ip"],
  ["Access point IP", "ap_ip"],
  ["Wi-Fi MAC", "mac"],
  ["Station signal", "rssi"],
  ["Serial TCP ports", "ports"],
  ["Wi-Fi updates", "ota"]
];
function details(parent, rows) {
  const list = document.createElement("dl");
  list.className = "details";
  for (const [label, key] of rows) list.append(el("dt", label), field("dd", key));
  parent.append(list);
}
function mount() {
  const view = $("#view");
  view.replaceChildren();
  view.dataset.loaded = "true";
  const summary = document.createElement("section");
  summary.className = "device-summary";
  summary.append(field("h2", "hostname"), field("p", "description"));
  const quick = document.createElement("nav");
  quick.className = "quick-actions";
  quick.setAttribute("aria-label", "Quick actions");
  quick.append(
    action("Open console", "#/serial", true),
    action("Network settings", "#/network"),
    action("Device settings", "#/settings")
  );
  const firmware = action("Firmware details", "#/firmware");
  firmware.id = "firmware-action";
  quick.append(firmware);
  const up = el("p", "Uptime · ");
  up.append(field("span", "uptime"));
  summary.append(up, quick);
  const alerts = el("div");
  alerts.id = "attention";
  summary.append(alerts);
  view.append(summary);
  const section = document.createElement("section");
  section.setAttribute("aria-labelledby", "health-title");
  section.append(el("h2", "Connections & firmware"));
  section.firstChild.id = "health-title";
  const grid = document.createElement("div");
  grid.className = "health-grid";
  for (const [id, label] of [
    ["wifi", "Wi-Fi"],
    ["serial", "Serial bridge"],
    ["firmware", "Firmware"],
    ["mqtt", "MQTT"]
  ]) {
    const card = document.createElement("article");
    card.className = "health-card";
    card.dataset.card = id;
    card.setAttribute("aria-labelledby", "health-" + id);
    const head = document.createElement("div");
    head.className = "health-heading";
    const title = el("h3"),
      link = el("a", label);
    link.href = "#/" + ({ wifi: "network", mqtt: "integrations" }[id] || id);
    title.append(link);
    title.id = "health-" + id;
    const badge = el("span", "Checking", "health-badge");
    badge.dataset.part = "badge";
    head.append(title, badge);
    card.append(head);
    for (const part of ["primary", "detail", "meta"]) {
      const value = el("p", "", "health-" + part);
      value.dataset.part = part;
      card.append(value);
    }
    grid.append(card);
  }
  section.append(grid);
  view.append(section);
  const advanced = document.createElement("details");
  advanced.className = "advanced";
  advanced.append(el("summary", "Advanced system details"));
  details(advanced, systemFields);
  const preferences = el("details"),
    label = el("label", "Open on startup"),
    start = el("select");
  for (const name of ["Dashboard", "Serial console", "Last page"]) start.append(el("option", name));
  start.selectedIndex = ["dashboard", "serial", "last"].indexOf(startup);
  start.onchange = () => {
    startup = ["dashboard", "serial", "last"][start.selectedIndex];
    savePreference("startup", startup);
    if (startup === "last") savePreference("last-page", currentRoute);
  };
  label.append(start);
  start.id = "startup-page";
  preferences.append(
    el("summary", "Browser preferences"),
    label,
    el(
      "p",
      "Applies in this browser when you open the device without a direct page link.",
      "field-hint"
    )
  );
  view.append(advanced, preferences);
}
function updateNav() {
  const integrations = $("[data-feature=integrations]"),
    pages = $("[data-feature=custom_pages]");
  integrations.hidden =
    !capabilities ||
    !(
      capabilities.features.mqtt ||
      capabilities.features.rest ||
      capabilities.features.socket ||
      capabilities.features.custom_pages
    );
  pages.hidden = !capabilities?.features.custom_pages;
}
function render() {
  updateNav();
  const view = $("#view");
  if (currentRoute !== "dashboard") return;
  if (!snapshot) {
    view.replaceChildren(el("p", "Loading device information…", "empty"));
    return;
  }
  if (view.dataset.loaded !== "true") mount();
  const s = snapshot,
    allowed = capabilities?.features.ota && s.firmware.ota_eligible;
  const values = {
    hostname: s.hostname || "Unnamed device",
    description: s.description || "",
    version: s.firmware.version,
    sdk: s.firmware.sdk,
    slot: s.firmware.slot || "Not reported",
    flash: bytes(s.firmware.flash_bytes),
    heap: bytes(s.system.heap_free_bytes),
    uptime: uptime(s.system.uptime_ms),
    reset: resets[s.system.reset_reason] || "Unknown",
    abi: s.firmware.image_abi,
    address: location.host,
    ip: s.wifi.ip || "Not reported",
    ap_ip: s.wifi.ap_ip || "Not active",
    mac: s.wifi.mac || "Not reported",
    rssi: signalText(s.wifi),
    ports: capabilities
      ? capabilities.serial_tcp_ports.join(", ") || "No ready listeners"
      : "Not confirmed",
    ota: !capabilities
      ? "Checking availability…"
      : allowed
        ? "Enabled"
        : "Unavailable on this build"
  };
  for (const node of view.querySelectorAll("[data-field]"))
    setText(node, values[node.dataset.field] ?? "Not reported");
  const cards = health(s, capabilities, stale, serialReport || undefined);
  const alerts = $("#attention"),
    issues = [];
  if (s.restart_required)
    issues.push(["settings", "Restart needed for hostname or discovery changes"]);
  for (const c of cards)
    if (
      ["failed", "degraded"].includes(c.state) ||
      (c.id === "wifi" && s.wifi.mode === "station_ap")
    )
      issues.push([
        c.id === "wifi" ? "network" : c.id === "mqtt" ? "integrations" : "diagnostics",
        c.title + " · " + c.label
      ]);
  if (stale) issues.length = 0;
  if (alerts.dataset.key !== JSON.stringify(issues)) {
    alerts.dataset.key = JSON.stringify(issues);
    alerts.replaceChildren(...issues.map(([route, label]) => action(label, "#/" + route)));
    alerts.hidden = !issues.length;
  }
  for (const card of view.querySelectorAll("[data-card]")) {
    const model = cards.find((item) => item.id === card.dataset.card);
    card.hidden = !model;
    if (!model) continue;
    const badge = card.querySelector("[data-part=badge]");
    badge.dataset.state = model.badgeState;
    setText(badge, model.badgeLabel);
    for (const part of ["primary", "detail", "meta"]) {
      const node = card.querySelector("[data-part=" + part + "]");
      setText(node, model[part]);
      node.hidden = !model[part];
    }
  }
  const firmware = $("#firmware-action");
  if (firmware) {
    setText(firmware, allowed ? "Update firmware" : "Firmware details");
  }
}
async function loadCapabilities() {
  if (!available() || document.hidden) return;
  if (capFlight) return capFlight;
  capController = new AbortController();
  const controller = capController,
    generation = capGeneration;
  capFlight = api
    .request(capabilitiesPath, { validate: validCapabilities, signal: controller.signal })
    .then((value) => {
      if (controller.signal.aborted || generation !== capGeneration) return;
      capabilities = value;
      $("#cap-error").hidden = true;
      render();
      if (snapshot && !stale) workflowView?.updateStatus?.(snapshot, capabilities, serialReport);
    })
    .catch((error) => {
      if (controller.signal.aborted) return;
      $("#cap-error").hidden = false;
      $("#cap-error-message").textContent =
        "Couldn’t load the device’s features. Reconnect, then try again to enable the remaining controls.";
    })
    .finally(() => {
      capFlight = null;
      if (
        (generation !== capGeneration || controller.signal.aborted) &&
        !capabilities &&
        available() &&
        !document.hidden
      )
        loadCapabilities();
    });
  return capFlight;
}
function updateTitle() {
  document.title = (snapshot?.hostname || "ESP Serial2WiFi") + " · " + $("#title").textContent;
}
let clockSent = false;
function success(value) {
  const restarted = deviceRestarted(snapshot, value);
  serialReport = serialTracker.observe(value);
  snapshot = value;
  updateTitle();
  updated = new Date();
  stale = false;
  if (restarted) {
    clockSent = false;
    capabilities = null;
    capGeneration++;
    capController?.abort();
    loadCapabilities();
  }
  // Seed once per page/boot. Unix seconds already represent UTC in every browser zone.
  const source = value.system.time_source;
  if (value.system.browser_sync === false) clockSent = false;
  else if (!clockSent && (source === "unsynced" || source === "browser")) {
    clockSent = true;
    api
      .request("/api/v1/time", {
        method: "POST",
        body: new URLSearchParams({ unix_time: Math.floor(Date.now() / 1000) }),
        timeout: 5000
      })
      .then(() => poll?.refresh())
      .catch(() => {
        // Clock sync is optional. Only the device's status can confirm the source.
      });
  }
  setText($("#device-name"), value.hostname || "Unnamed device");
  $("#device-name").title = value.hostname;
  setText(
    $("#device-address"),
    reportedAddress(value.wifi, location.hostname) || "Address unavailable"
  );
  $("#error").hidden = true;
  $("#view").setAttribute("aria-busy", "false");
  state("connected", "● Device reachable");
  $("#updated").textContent = "Last checked " + time.format(updated) + ".";
  render();
  workflowView?.updateStatus?.(value, capabilities, serialReport);
  document.body.dataset.ready = "true";
}
function failure(error, stopped) {
  serialTracker.reset();
  stale = true;
  $("#view").setAttribute("aria-busy", "false");
  $("#error").hidden = false;
  const reason =
    error.kind === "malformed"
      ? "Device information could not be read."
      : error.kind === "http"
        ? "ESP Serial2WiFi couldn’t return its status."
        : error.kind === "timeout"
          ? "The device did not reply in time."
          : "The device could not be reached.";
  $("#error-message").textContent =
    reason +
    " Check that you are connected to its Wi-Fi or local network." +
    (stopped ? " Click Retry connection to check again." : " Trying again shortly.");
  state(
    snapshot ? "degraded" : "failed",
    snapshot ? "◒ Showing earlier readings" : "○ Device unreachable"
  );
  workflowView?.updateFailure?.(error, stopped);
  $("#updated").textContent = updated
    ? "Last confirmed " + time.format(updated) + "; waiting for a new update."
    : "No device response yet.";
  if (snapshot || currentRoute !== "dashboard") render();
  else
    $("#view").replaceChildren(
      el("p", "Device details will appear after a successful connection.", "empty")
    );
  document.body.dataset.ready = "true";
}
async function route() {
  const generation = ++routeGeneration;
  const current = known.includes(location.hash) ? location.hash.slice(2) : "dashboard";
  if (workflowView && current !== currentRoute && !workflowView.canLeave()) {
    configurationFile.target = null;
    history.replaceState(null, "", "#/" + currentRoute);
    return false;
  }
  if (current !== currentRoute) notice.clear();
  if (location.hash && !known.includes(location.hash)) {
    history.replaceState(null, "", "#/dashboard");
    notice.show("That page isn’t available. Showing the dashboard instead.");
  }
  if (configurationFile.target?.route !== current) configurationFile.target = null;
  routeLoading = true;
  workflowView?.destroy();
  workflowView = null;
  currentRoute = current;
  if (startup === "last") savePreference("last-page", current);
  poll?.stop();
  for (const link of links) {
    if (link.dataset.route === current) {
      link.setAttribute("aria-current", "page");
      $("#title").textContent = current === "dashboard" ? "Device overview" : link.textContent;
    } else link.removeAttribute("aria-current");
  }
  updateTitle();
  menu(false);
  $("#view").dataset.loaded = "";
  $("#refresh").disabled = true;
  if (current !== "dashboard") {
    $("#view").replaceChildren(
      el("p", "Loading " + $("#title").textContent.toLowerCase() + "…", "empty")
    );
    try {
      const module = await (current === "network"
        ? import("./network.js")
        : current === "serial"
          ? import("./serial.js")
          : ["firmware", "pages"].includes(current)
            ? import("./updates.js")
            : import("./management.js"));
      if (generation !== routeGeneration) return false;
      workflowView =
        current === "network"
          ? module.mountNetwork($("#view"), api, notice)
          : current === "serial"
            ? module.mountSerial($("#view"), api, notice, snapshot, capabilities)
            : ["firmware", "pages"].includes(current)
              ? module.mountUpdates($("#view"), api, notice, current)
              : module.mountManagement($("#view"), api, notice, current);
    } catch (error) {
      if (generation !== routeGeneration) return false;
      const retry = el("button", "Reload interface");
      retry.type = "button";
      retry.addEventListener("click", () => location.reload());
      $("#view").replaceChildren(
        el("p", "This screen could not be loaded. Reload this page to retry."),
        retry
      );
    }
  } else render();
  poll = createPoll(api, statusPath, {
    onData: success,
    onError: failure,
    validate: validStatus,
    interval: current === "integrations" ? 3000 : 12000
  });
  routeLoading = false;
  syncShell();
  if (!capabilities) loadCapabilities();
  return true;
}
$("#view").addEventListener("device-operation", (event) => {
  const owner = event.detail.owner || event.target;
  if (event.detail.busy) {
    deviceOperation = owner;
    capController?.abort();
  } else if (deviceOperation === owner) deviceOperation = null;
  syncShell();
  if (!capabilities) loadCapabilities();
});
api.addEventListener("activity", (event) => {
  syncShell();
  if (event.detail.operation === statusPath)
    $("#refresh > span").textContent = event.detail.pending ? "Checking…" : "Refresh status";
});
$("#refresh").addEventListener("click", () => {
  if (deviceOperation) return;
  poll?.refresh();
  workflowView?.refresh();
});
$("#retry").addEventListener("click", () => {
  if (available()) poll?.refresh();
});
$("#retry-features").addEventListener("click", () => loadCapabilities());
addEventListener("hashchange", async () => {
  if (!(await route())) return;
  $("#main").focus({ preventScroll: true });
  $("#main").scrollTo(0, 0);
});
addEventListener("pagehide", (event) => {
  pageActive = false;
  routeGeneration++;
  syncShell();
  capController?.abort();
  if (!event.persisted) workflowView?.destroy();
});
addEventListener("pageshow", (event) => {
  pageActive = true;
  if (event.persisted) {
    if (workflowView) {
      syncShell();
      if (available()) workflowView.refresh();
    } else route();
    loadCapabilities();
  }
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden) capController?.abort();
  else if (!capabilities) {
    if (capFlight)
      capFlight.finally(() => {
        if (!document.hidden && !capabilities) loadCapabilities();
      });
    else loadCapabilities();
  }
});
let startup = readPreference("startup", ["dashboard", "serial", "last"], "dashboard");
document.addEventListener("preferencesimported", () => {
  theme(readPreference("theme", ["light", "dark"], document.documentElement.dataset.theme));
  startup = readPreference("startup", ["dashboard", "serial", "last"], startup);
});
const home =
  "#/" +
  (startup === "last"
    ? readPreference(
        "last-page",
        Array.from(links, (l) => l.dataset.route),
        "dashboard"
      )
    : startup);
if (!location.hash && known.includes(home) && home !== "#/dashboard")
  history.replaceState(null, "", home);
route();
