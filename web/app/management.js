import {
  deviceRestarted,
  serialErrorFields,
  serialErrorSummary,
  uptime,
  bytes,
  wifiStatus,
  resets,
  signalText
} from "./status.js";
import { ApiError, DraftForm, copy, download, configurationFile, reviewSection } from "./core.js";
import { CaptureLog, validSerial, validateUART } from "./serial-model.js";
import {
  draftFrom,
  fields as networkFields,
  validNetwork,
  validateNetwork
} from "./network-model.js";
import { el } from "./core.js";
const integer = (v) => Number.isSafeInteger(v),
  object = (v) => v !== null && typeof v === "object",
  text = (v) => typeof v === "string";
export function validSettings(v) {
  return (
    object(v) &&
    v.schema === 1 &&
    integer(v.sequence) &&
    typeof v.restart_required === "boolean" &&
    object(v.identity) &&
    text(v.identity.hostname) &&
    text(v.identity.description) &&
    object(v.pins) &&
    ["reset", "isp", "conn", "ser"].every((k) => integer(v.pins[k])) &&
    typeof v.pins.swap === "boolean" &&
    typeof v.pins.rx_pullup === "boolean" &&
    object(v.services) &&
    text(v.services.sntp_server) &&
    integer(v.services.timezone_offset) &&
    text(v.services.mdns_name) &&
    typeof v.services.mdns_enable === "boolean" &&
    (v.services.syslog === null || (object(v.services.syslog) && text(v.services.syslog.host)))
  );
}
export function validIntegrations(v) {
  return (
    object(v) &&
    v.schema === 1 &&
    integer(v.sequence) &&
    object(v.slip) &&
    typeof v.slip.enabled === "boolean" &&
    (v.mqtt === null ||
      (object(v.mqtt) &&
        typeof v.mqtt.enabled === "boolean" &&
        text(v.mqtt.host) &&
        text(v.mqtt.client_id) &&
        text(v.mqtt.username) &&
        typeof v.mqtt.password_configured === "boolean" &&
        ["port", "timeout", "keepalive"].every((k) => integer(v.mqtt[k])) &&
        object(v.mqtt.reporting) &&
        text(v.mqtt.reporting.topic)))
  );
}
const pinValues = [-1, 0, 1, 2, 3, 4, 5, 12, 13, 14, 15],
  encoder = new TextEncoder();
const max = (v, n) => encoder.encode(v || "").length <= n;
const host = (v) => /^[a-z0-9.-]+$/i.test(v);
const number = (v, low, high) => /^-?\d+$/.test(String(v)) && Number(v) >= low && Number(v) <= high;
export function validateManagement(kind, v) {
  const e = {};
  if (kind === "description" && !max(v.description, 128))
    e.description = "Use at most 128 UTF-8 bytes.";
  if (kind === "mqtt") {
    if ((v.enabled && !v.host) || (v.host && !host(v.host)) || !max(v.host, 63))
      e.host = "Enter a hostname or IPv4 address, without a scheme or port.";
    if ((v.enabled && !v.client_id) || !max(v.client_id, 47))
      e.client_id = "Use a client ID of 1–47 UTF-8 bytes when enabled.";
    for (const [key, low, high] of [
      ["port", 1, 65535],
      ["timeout", 1, 255],
      ["keepalive", 1, 65535]
    ])
      if (!number(v[key], low, high)) e[key] = `Use ${low}–${high}.`;
    if (!max(v.username, 69)) e.username = "Use at most 69 UTF-8 bytes.";
    if (
      !["keep", "replace", "clear"].includes(v.password_action) ||
      (v.password_action === "replace" && !v.password) ||
      (v.password_action !== "replace" && v.password)
    )
      e.password =
        "Choose Replace and enter a password, or leave the password empty for Keep/Clear.";
    if (!max(v.password, 69)) e.password = "Use at most 69 UTF-8 bytes.";
  }
  if (
    kind === "reporting" &&
    ((v.enabled && !v.topic) || !max(v.topic, 31) || /[+#]/.test(v.topic))
  )
    e.topic = "Use a publish topic of up to 31 UTF-8 bytes, without + or #.";
  if (kind === "pins") {
    const reserved = v.swap ? [13, 15] : [1, 3],
      seen = new Set(reserved);
    for (const key of ["reset", "isp", "conn", "ser"]) {
      const pin = Number(v[key]);
      if (!number(v[key], -1, 15) || !pinValues.includes(pin))
        e[key] = "Choose an available GPIO or Disabled.";
      else if (pin >= 0) {
        if (seen.has(pin)) e[key] = "This GPIO conflicts with another function or the UART.";
        seen.add(pin);
      }
    }
  }
  if (kind === "clock") {
    if ((v.sntp_server && !host(v.sntp_server)) || !max(v.sntp_server, 31))
      e.sntp_server =
        "Enter a hostname or IP address, or leave blank to turn off time sync. Maximum 31 bytes.";
    if (!number(v.timezone_offset, -11, 13))
      e.timezone_offset = "Use a fixed whole-hour offset from −11 to +13.";
  }
  if (kind === "syslog") {
    if (
      (v.syslog_host && !/^[a-z0-9.-]+(?::\d+)?$/i.test(v.syslog_host)) ||
      !max(v.syslog_host, 31) ||
      (v.syslog_host.includes(":") && !number(v.syslog_host.split(":")[1], 1, 65535))
    )
      e.syslog_host =
        "Enter a host and optional :port, or leave blank to turn off syslog. Maximum 31 bytes.";
    if (!number(v.syslog_min_heap, 0, 65535)) e.syslog_min_heap = "Use 0–65535 bytes.";
    if (!number(v.syslog_filter, 0, 7)) e.syslog_filter = "Use a severity from 0 to 7.";
  }
  return e;
}
const definitions = {
  description: [
    "Device description",
    "A short label to help you identify this device.",
    [["description", "Description", "text", 128]]
  ],
  mqtt: [
    "MQTT broker",
    "Connect the ESP to a broker to exchange MQTT messages. This connection is unencrypted.",
    [
      ["enabled", "Connect to an MQTT broker", "checkbox"],
      ["host", "Broker hostname / IPv4", "text", 63],
      ["port", "Broker TCP port", "number"],
      ["client_id", "Client ID", "text", 47],
      ["username", "Username", "text", 69],
      [
        "password_action",
        "Password action",
        [
          ["keep", "Keep saved password"],
          ["replace", "Replace password"],
          ["clear", "Clear password"]
        ]
      ],
      ["password", "New password", "password", 69],
      ["clean_session", "Clean session", "checkbox"],
      ["timeout", "Send timeout (seconds)", "number"],
      ["keepalive", "Keepalive (seconds)", "number"]
    ]
  ],
  reporting: [
    "Publish device status",
    "Send Wi-Fi signal strength and free memory to an MQTT topic every minute. Requires a connected broker.",
    [
      ["enabled", "Publish device status every minute", "checkbox"],
      ["topic", "Publish topic", "text", 31]
    ]
  ],
  slip: [
    "Microcontroller integration",
    "Allow a compatible microcontroller to use the ESP’s network services and exchange data with custom web pages.",
    [["enabled", "Enable microcontroller integration", "checkbox"]]
  ],
  pins: [
    "GPIO and UART routing",
    "Check your wiring before saving. GPIO 0, 2 and 15 determine how the ESP boots. Swapping UART0 moves RX from GPIO 3 to 13 and TX from GPIO 1 to 15.",
    [
      ["reset", "Attached MCU reset", "pin"],
      ["isp", "Attached MCU ISP", "pin"],
      ["conn", "Connection LED", "pin"],
      ["ser", "Serial activity LED", "pin"],
      ["swap", "Swap UART0 to RX 13 and TX 15", "checkbox"],
      ["rx_pullup", "Enable UART RX pull-up", "checkbox"]
    ]
  ],
  clock: [
    "Time service",
    "The browser sets the clock when you open this interface. A reachable SNTP server takes priority. Leave the server blank for browser time only.",
    [
      ["sntp_server", "SNTP server", "text", 31],
      ["timezone_offset", "Syslog and MCU UTC offset (hours, fixed)", "number"]
    ]
  ],
  syslog: [
    "Syslog",
    "Send debug messages to a syslog server over UDP. Leave the destination blank to turn this off.",
    [
      ["syslog_host", "Destination host[:port]", "text", 31],
      ["syslog_min_heap", "Minimum free heap to queue (bytes)", "number"],
      ["syslog_filter", "Maximum severity (0 emergency – 7 debug)", "number"],
      ["syslog_show_tick", "Include microsecond tick", "checkbox"],
      ["syslog_show_date", "Include date", "checkbox"]
    ]
  ]
};
const presets = [
  ["esp-01", "ESP-01: reset0, connection LED2", [0, -1, 2, -1, false, true]],
  ["esp-12", "ESP-12: reset12, ISP14, LEDs0/2", [12, 14, 0, 2, false, true]],
  ["esp-12-swap", "ESP-12 swapped UART: reset1, ISP3, LEDs0/2", [1, 3, 0, 2, true, true]],
  ["esp-bridge", "ESP bridge: reset12, ISP13, LEDs0/14", [12, 13, 0, 14, false, false]],
  ["wifi-link", "Wi-Fi link12: swapped UART, reset1, ISP3", [1, 3, 0, 2, true, false]]
];
export function managementDraft(kind, c) {
  if (kind === "mqtt") return { ...c.mqtt, password_action: "keep", password: "" };
  if (kind === "reporting") return c.mqtt.reporting;
  if (kind === "slip") return c.slip;
  if (kind === "description") return { description: c.identity.description };
  if (kind === "pins") return c.pins;
  const s = c.services;
  if (kind === "clock") return { sntp_server: s.sntp_server, timezone_offset: s.timezone_offset };
  return Object.fromEntries(Object.entries(s.syslog).map(([k, v]) => ["syslog_" + k, v]));
}
// Project only editable fields. Never serialize raw API responses or unsaved drafts.
const destinations = {
  station: "Network · Join a network",
  ap: "Network · Standalone Wi-Fi",
  identity: "Network · Hostname & discovery",
  uart: "Serial console · Serial settings"
};
function sectionName(key) {
  return (
    destinations[key] ||
    (["mqtt", "reporting", "slip"].includes(key) ? "Integrations · " : "") + definitions[key][0]
  );
}
async function readConfiguration(api, signal) {
  const get = (key, validate) => api.request("/api/v1/" + key, { signal, validate });
  const settings = await get("settings", validSettings),
    integrations = await get("integrations", validIntegrations),
    serial = await get("serial", validSerial),
    network = await get("network", validNetwork);
  if (
    settings.sequence !== integrations.sequence ||
    (serial.sequence !== undefined && serial.sequence !== settings.sequence)
  )
    throw new Error();
  const sections = {};
  function pick(key, values, keys) {
    sections[key] = Object.fromEntries(
      keys.filter((k) => k !== "password" && k !== "password_action").map((k) => [k, values[k]])
    );
  }
  for (const [key, [, , specs]] of Object.entries(definitions)) {
    if (
      (key === "syslog" && !settings.services.syslog) ||
      (["mqtt", "reporting"].includes(key) && !integrations.mqtt)
    )
      continue;
    pick(
      key,
      managementDraft(key, ["mqtt", "reporting", "slip"].includes(key) ? integrations : settings),
      specs.map(([k]) => k)
    );
  }
  pick("uart", serial, ["baud", "data_bits", "parity", "stop_bits"]);
  for (const [key, keys] of Object.entries(networkFields)) {
    const v = draftFrom(key, network);
    if (v) pick(key, v, keys);
  }
  return sections;
}
function configurationTools(api, forms, signal) {
  const panel = el("details", "", "management-options"),
    save = el("button", "Export saved configuration", "quiet"),
    file = el("input"),
    label = el("label", "Preview a configuration file"),
    status = el("p"),
    preview = el("div"),
    clear = el("button", "Close file", "quiet");
  panel.id = "configuration";
  status.setAttribute("role", "status");
  file.type = "file";
  file.accept = ".json";
  label.append(file);
  panel.append(
    el("summary", "Configuration export & import"),
    el(
      "p",
      "The JSON file includes network names, addresses and usernames. Passwords are excluded. Keep the file private."
    ),
    save,
    label,
    status,
    preview,
    clear
  );
  function show() {
    const { changes } = configurationFile;
    preview.replaceChildren();
    clear.hidden = !changes;
    if (changes) {
      panel.open = true;
      status.textContent =
        Object.keys(configurationFile.sections).length +
        " sections available. Review each draft before saving. Enter passwords as needed. Save network changes last.";
      const network = (k) => Number(Boolean(networkFields[k]));
      for (const [key, lines] of Object.entries(changes).sort(
        ([a], [b]) => network(a) - network(b)
      )) {
        const group = el("details", "", "management-options");
        group.append(
          el(
            "summary",
            sectionName(key) +
              " · " +
              (typeof lines[0] === "string" ? lines[0] : lines.length + " changed")
          )
        );
        const table = el("table", "", "pin-table"),
          head = el("tr");
        for (const title of ["Setting", "Saved", "From file"]) head.append(el("th", title));
        table.append(head);
        for (const line of lines)
          if (Array.isArray(line)) {
            const row = el("tr");
            for (const value of line) row.append(el("td", value));
            table.append(row);
          }
        if (table.rows.length > 1) group.append(table);
        if (configurationFile.sections[key]) {
          const review = el("button", "Review changes", "quiet");
          review.dataset.review = key;
          review.onclick = () => {
            const local = forms.find((f) => f.section === key);
            if (local) local.reveal(true);
            else
              reviewSection(
                networkFields[key] ? "network" : key === "uart" ? "serial" : "integrations",
                key,
                true
              );
          };
          group.append(review);
        }
        preview.append(group);
      }
    } else status.textContent = "";
    for (const draft of forms) draft.showImport();
  }
  document.addEventListener("importsaved", show, { signal });
  show();
  function forget() {
    configurationFile.sections = {};
    configurationFile.changes = null;
    file.value = "";
    show();
  }
  clear.onclick = forget;
  async function run(importing) {
    const selected = file.files[0];
    if (importing) forget();
    save.disabled = file.disabled = clear.disabled = true;
    try {
      status.textContent = "Reading saved settings…";
      let data;
      if (importing) {
        if (!selected || selected.size > 16384) throw new Error();
        data = JSON.parse(await selected.text());
        if (
          data?.format !== "esp-serial2wifi/1" ||
          !object(data.sections) ||
          Array.isArray(data.sections)
        )
          throw new Error();
      }
      const saved = await readConfiguration(api, signal);
      if (signal.aborted) return;
      if (!importing) {
        if (!saved.station?.ssid) delete saved.station;
        download(
          JSON.stringify({ format: "esp-serial2wifi/1", sections: saved }, null, 2),
          "esp-serial2wifi.json",
          "application/json"
        );
        status.textContent = "Saved settings exported.";
        return;
      }
      const sections = {},
        changes = {};
      for (const [key, values] of Object.entries(data.sections)) {
        if (!Object.keys(saved).includes(key)) {
          if (!["syslog", "mqtt", "reporting", "ap", "station"].includes(key)) throw new Error();
          changes[key] = ["Unavailable on this device."];
          continue;
        }
        const old = saved[key];
        if (
          !object(values) ||
          Array.isArray(values) ||
          Object.keys(values).length !== Object.keys(old).length
        )
          throw new Error();
        const lines = [];
        for (const [name, before] of Object.entries(old)) {
          const after = values[name];
          if (
            typeof before !== typeof after ||
            (typeof after === "number" && !integer(after)) ||
            (text(after) && /[\x00-\x1f\x7f]/.test(after))
          )
            throw new Error();
          if (before !== after)
            lines.push([
              definitions[key]?.[2].find((f) => f[0] === name)?.[1] ||
                { ssid: "SSID", bssid: "BSSID", dhcp: "DHCP", mdns: "mDNS", baud: "Baud rate" }[
                  name
                ] ||
                name.replaceAll("_", " "),
              JSON.stringify(before),
              JSON.stringify(after)
            ]);
        }
        if (lines.length) {
          const draft = { ...values, password_action: "keep", password: "" };
          const errors =
            key === "uart"
              ? validateUART({ ...values, data_bits: String(values.data_bits) })
              : networkFields[key]
                ? validateNetwork(key, draft)
                : validateManagement(key, draft);
          if (Object.keys(errors).length)
            lines.unshift("Cannot load. Check " + Object.keys(errors).join(", ") + ".");
          else sections[key] = values;
          changes[key] = lines;
        }
      }
      if (!Object.keys(changes).length)
        status.textContent = "No differences in supported sections.";
      else {
        configurationFile.sections = sections;
        configurationFile.changes = changes;
        show();
      }
    } catch {
      status.textContent = importing
        ? "Cannot compare this file. Check the format and device connection."
        : "Couldn’t export settings. Check the device and retry.";
    } finally {
      save.disabled = file.disabled = clear.disabled = false;
    }
  }
  save.onclick = () => run(false);
  file.onchange = () => run(true);
  return panel;
}
export function mountManagement(container, api, notice, kind = "settings") {
  if (kind === "diagnostics") return mountDiagnostics(container, api, notice);
  const integrations = kind === "integrations",
    path = "/api/v1/" + kind,
    validate = integrations ? validIntegrations : validSettings;
  let destroyed = false,
    current = null,
    loading = null,
    loadController = null,
    snapshot = null,
    capabilities = null;
  const forms = [];
  const lifetime = new AbortController();
  let restarting = null,
    restartButton = null,
    restartMessage = null,
    restartText = "";
  function showRestart() {
    if (destroyed) return;
    if (restartButton) restartButton.disabled = !!restarting;
    if (restartMessage)
      restartMessage.textContent =
        restartText ||
        (current?.restart_required
          ? "Restart required to apply the saved hostname or mDNS settings."
          : "");
  }
  function observeRestart(s) {
    if (current && deviceRestarted(snapshot, s)) current.restart_required = false;
    if (restarting && restarting.sent) {
      if (deviceRestarted(restarting.before, s)) {
        restarting = null;
        restartText = "ESP Serial2WiFi restarted and is responding.";
      } else if (Date.now() - restarting.at > 30000) {
        restarting = null;
        restartText =
          "ESP Serial2WiFi is responding, but its restart could not be confirmed. Check the uptime before restarting again.";
      }
    }
    showRestart();
  }
  const message = el("p", "Loading saved settings…");
  message.setAttribute("role", "status");
  message.id = "management-load";
  const state = el("p");
  state.id = "management-state";
  state.className = "field-hint";
  state.setAttribute("role", "status");
  const reload = el("button", "Reload saved settings", "quiet");
  reload.type = "button";
  reload.id = "management-reload";
  const toolbar = el("div", "", "management-toolbar");
  toolbar.append(reload, message);
  const body = el("div", "", "management-forms");
  body.id = "management-forms";
  container.replaceChildren(toolbar, body);
  if (!integrations) toolbar.after(configurationTools(api, forms, lifetime.signal));
  function showIntegrationStatus() {
    if (!integrations) return;
    const mqtt = snapshot?.mqtt,
      labels = {
        disabled: "Off",
        disconnected: "Disconnected",
        connecting: "Connecting…",
        connected: "Connected",
        reconnecting: "Reconnecting…",
        failed: "Connection failed"
      };
    const broker = current?.mqtt;
    const enabled = mqtt?.enabled ?? broker?.enabled;
    const status = enabled ? labels[mqtt?.state] || "Checking…" : "Off";
    state.textContent =
      status + (enabled && broker?.host ? " · " + broker.host + ":" + broker.port : "");
    const available = body.querySelector("#integration-services");
    if (available && capabilities) {
      const services = [
        capabilities.features.rest ? "HTTP requests" : null,
        capabilities.features.mqtt ? "MQTT" : null,
        capabilities.features.socket ? "socket connections" : null
      ].filter(Boolean);
      available.textContent = services.length
        ? "This build supports " + services.join(", ") + "."
        : "No MCU network services are included in this build.";
    }
  }

  function field(form, spec, parent = form) {
    const [name, label, type, limit] = spec,
      id = form.id + "-" + name,
      wrap = el("div", "", "form-field"),
      lab = el("label", label);
    lab.htmlFor = id;
    const input = el(Array.isArray(type) || type === "pin" ? "select" : "input");
    input.id = id;
    input.name = name;
    if (Array.isArray(type) || type === "pin")
      for (const [value, label] of type === "pin"
        ? pinValues.map((p) => [String(p), p < 0 ? "Disabled" : "GPIO " + p])
        : type) {
        const option = el("option", label);
        option.value = value;
        input.append(option);
      }
    else {
      input.type = type === "number" ? "text" : type;
      input.autocomplete = type === "password" ? "new-password" : "off";
      if (type === "number") input.inputMode = "numeric";
      if (limit) input.maxLength = limit;
    }
    const error = el("p", "", "field-error");
    error.id = id + "-error";
    error.dataset.error = name;
    error.hidden = true;
    input.setAttribute("aria-describedby", error.id);
    wrap.append(lab, input, error);
    parent.append(wrap);
    if (type === "checkbox") {
      wrap.classList.add("check-field");
      wrap.prepend(input);
    }
    if (type === "password") {
      input.dataset.secret = "true";
      const show = el("button", "Show password", "quiet");
      show.type = "button";
      show.setAttribute("aria-pressed", "false");
      show.addEventListener("click", () => {
        const visible = input.type === "password";
        input.type = visible ? "text" : "password";
        show.textContent = visible ? "Hide password" : "Show password";
        show.setAttribute("aria-pressed", String(visible));
      });
      wrap.append(show);
    }
  }
  function render(c) {
    let revision = c.sequence;
    forms.forEach((f) => f.destroy());
    forms.length = 0;
    body.replaceChildren();
    const groups = integrations
      ? c.mqtt
        ? ["mqtt", "reporting", "slip"]
        : ["slip"]
      : ["description", "pins", "clock", ...(c.services.syslog ? ["syslog"] : [])];
    if (integrations && !c.mqtt)
      body.append(el("p", "MQTT and device-status publishing aren’t included in this firmware."));
    for (const group of groups) {
      const [title, help, specs] = definitions[group],
        section = el("section", "", "network-section"),
        form = el("form");
      form.id = "management-" + group;
      form.noValidate = true;
      form.setAttribute("aria-label", title);
      const summary = el("summary", title),
        detail = el("details", "", "integration-settings"),
        description = el("span", "", "field-hint");
      if (integrations) {
        const header = el("div", "", "section-heading");
        header.append(el("h2", title));
        if (group === "mqtt") header.append(state);
        header.append(description);
        section.append(header, el("p", help));
      } else {
        summary.append(description);
        detail.append(summary, el("p", help));
        section.append(detail);
        if (group === "description") {
          const identity = el("button", "Hostname & discovery · " + c.identity.hostname, "quiet");
          identity.onclick = () => reviewSection("network", "identity");
          detail.append(identity);
        }
      }
      body.append(section);
      if (group === "pins") {
        const label = el("label", "Board preset (applied when saved)");
        label.htmlFor = "management-preset";
        const select = el("select");
        select.id = label.htmlFor;
        const none = el("option", "Choose a preset");
        none.value = "";
        select.append(none);
        for (const [id, title] of presets) {
          const option = el("option", title);
          option.value = id;
          select.append(option);
        }
        detail.append(label, select);
        select.addEventListener("change", () => {
          const preset = presets.find((p) => p[0] === select.value);
          if (!preset) return;
          ["reset", "isp", "conn", "ser", "swap", "rx_pullup"].forEach((k, i) => {
            const field = form.elements[k];
            if (field.type === "checkbox") field.checked = preset[2][i];
            else field.value = preset[2][i];
          });
          form.dispatchEvent(new Event("input"));
          select.value = "";
        });
      }
      let settings = detail,
        advanced = null,
        auth = null;
      if (integrations) {
        section.id = "integration-" + group;
        settings = el("details", "", "integration-settings");
        settings.id = "integration-" + group + "-settings";
        settings.open =
          group === "mqtt"
            ? c.mqtt.enabled
            : group === "reporting"
              ? c.mqtt.reporting.enabled
              : c.slip.enabled;
        settings.append(
          el(
            "summary",
            group === "mqtt"
              ? "Broker settings"
              : group === "reporting"
                ? "Publishing settings"
                : "Serial command protocol"
          )
        );
        section.append(settings);
        if (group === "mqtt") {
          state.setAttribute("role", "status");
          auth = el("details", "", "management-options");
          auth.append(el("summary", "Authentication"));
          auth.open = !!c.mqtt.username || c.mqtt.password_configured;
          advanced = el("details", "", "management-options");
          advanced.append(el("summary", "Connection options"));
        }
        if (group === "slip") {
          settings.append(
            el(
              "p",
              "Requires ELClient or compatible firmware that understands SLIP commands. Leave this off for ordinary serial devices."
            )
          );
          const available = el("p", "", "field-hint");
          available.id = "integration-services";
          settings.append(available);
        }
      }
      specs.forEach((spec) =>
        field(
          form,
          spec,
          group === "mqtt" && ["username", "password_action", "password"].includes(spec[0])
            ? auth
            : group === "mqtt" && ["clean_session", "timeout", "keepalive"].includes(spec[0])
              ? advanced
              : form
        )
      );
      if (auth) form.append(auth, advanced);

      if (group === "pins") {
        const table = el("table", "", "pin-table"),
          caption = el("caption", "Pin assignments"),
          head = el("thead"),
          row = el("tr"),
          tbody = el("tbody");
        row.append(el("th", "Function"), el("th", "GPIO"), el("th", "Hardware note"));
        for (const th of row.children) th.scope = "col";
        head.append(row);
        table.append(caption, head, tbody);
        form.prepend(table);
        const rows = [
          ["tx", "UART TX"],
          ["rx", "UART RX"],
          ...specs.filter((s) => s[2] === "pin")
        ].map(([key, label]) => {
          const tr = el("tr"),
            pin = el("td"),
            note = el("td"),
            input = form.elements[key];
          if (input) {
            input.setAttribute("aria-label", label);
            pin.append(input.parentElement);
          }
          tr.append(el("td", label), pin, note);
          tbody.append(tr);
          return () => {
            const value = input
              ? Number(input.value)
              : key === "tx"
                ? form.elements.swap.checked
                  ? 15
                  : 1
                : form.elements.swap.checked
                  ? 13
                  : 3;
            if (!input) pin.textContent = "GPIO " + value;
            note.textContent =
              value < 0
                ? "Unassigned"
                : {
                    0: "Keep HIGH during normal boot",
                    2: "Keep HIGH during boot",
                    15: "Keep LOW during boot"
                  }[value] || "—";
          };
        });
        const update = () => rows.forEach((f) => f());
        form.addEventListener("input", update);
        form.addEventListener("change", update);
        form._updatePins = update;
      }
      if (group === "mqtt") {
        const { password, password_action } = form.elements;
        password_action.oninput = () => {
          if (password_action.value !== "replace") password.value = "";
        };
      }
      const feedback = el("p");
      feedback.setAttribute("role", "status");
      const actions = el("div", "", "form-actions"),
        save = el(
          "button",
          integrations
            ? {
                mqtt: "Save MQTT settings",
                reporting: "Save publishing settings",
                slip: "Save integration settings"
              }[group]
            : group === "pins"
              ? "Save GPIO and UART routing"
              : "Save " + title.toLowerCase()
        ),
        cancel = el("button", "Discard changes", "quiet");
      save.type = "submit";
      cancel.type = "button";
      cancel.dataset.cancel = "";
      actions.append(save, cancel);
      form.append(actions, feedback);
      settings.append(form);
      let initial = c,
        sequence = 0;
      const draft = new DraftForm(form, {
        read: async (signal) => {
          const value = initial || (await api.request(path, { signal, retries: 0, validate }));
          initial = null;
          sequence = value.sequence;
          current = value;
          return managementDraft(group, value);
        },
        validate: (v) => validateManagement(group, v),
        write: async (v, signal) => {
          if (
            group === "pins" &&
            !confirm("Apply this GPIO/UART routing? Connected serial devices can be interrupted.")
          )
            throw new ApiError("abort");
          const saved = await api.request(path + "/" + group, {
            revision,
            method: "POST",
            body: new URLSearchParams(v),
            signal,
            retries: 0,
            validate
          });
          revision = saved.sequence;
          return { sequence: saved.sequence };
        },
        verify: (values, saved, receipt) =>
          receipt?.sequence === sequence &&
          specs.every(
            ([key, , type]) =>
              type === "password" ||
              key === "password_action" ||
              String(values[key]) === String(saved[key])
          ),
        message: feedback,
        notice,
        describe: () => (group === "mqtt" ? "MQTT settings saved." : title + " saved.")
      });
      if (group === "mqtt")
        draft.prepareImport = (v) => {
          v.password_action =
            current.mqtt.password_configured &&
            ["host", "port", "username"].some((k) => String(v[k]) !== draft.baseline[k])
              ? "replace"
              : "keep";
        };
      draft.sectionActions(group, async () => {
        const defaults = await api.request("/api/v1/defaults", {
          signal: lifetime.signal,
          validate: (v) => validate(v?.[kind])
        });
        return managementDraft(group, defaults[kind]);
      });
      forms.push(draft);
      draft.addEventListener("state", () => {
        const v = draft.baseline;
        if (v) {
          if (group === "mqtt") {
            const { password, password_action } = form.elements;
            password_action.options[0].textContent = current.mqtt.password_configured
              ? "Keep saved password"
              : "No password saved";
            password.parentElement.hidden = password_action.value !== "replace";
            if ((password.parentElement.hidden || draft.busy) && password.type === "text")
              password.parentElement.querySelector("button").click();
          }
          const savedLabel = () => {
            switch (group) {
              case "description":
                return v.description || "No description";
              case "pins":
                return v.swap ? "RX 13 / TX 15" : "RX 3 / TX 1";
              case "clock":
                return v.sntp_server || "Browser only";
              case "syslog":
                return v.syslog_host || "Off";
              case "mqtt":
                return "";
              case "reporting":
                return v.enabled ? "On · " + v.topic : "Off";
              default:
                return v.enabled ? "On" : "Off";
            }
          };
          description.textContent =
            (integrations ? "" : " · ") + (draft.dirty ? "Unsaved changes" : savedLabel());
          if (draft.dirty || draft.state === "error") settings.open = true;
        }
        for (const field of form.querySelectorAll("[aria-invalid=true]")) {
          for (
            let parent = field.parentElement;
            parent && parent !== section;
            parent = parent.parentElement
          )
            if (parent.tagName === "DETAILS") parent.open = true;
        }
      });
      if (form._updatePins) draft.addEventListener("state", form._updatePins);
      draft.load();
    }
    if (integrations && c.mqtt) {
      const broker = el("button", "Review broker settings", "quiet");
      broker.onclick = () => forms.find((f) => f.section === "mqtt").reveal(false);
      body.querySelector("#integration-reporting-settings").append(broker);
      const reporting = c.mqtt.reporting;
      const sample = el(
        "p",
        "Example status message: " + JSON.stringify(reporting.sample) + ".",
        "field-hint"
      );
      body.querySelector("#integration-reporting-settings").append(sample);
    }
    if (!integrations) {
      const section = el("section", "", "network-section"),
        restart = el("button", "Restart ESP Serial2WiFi", "quiet"),
        outcome = el("p");
      restart.type = "button";
      outcome.setAttribute("role", "status");
      section.classList.add("restart-section");
      section.append(
        el("h2", "Device restart"),
        el(
          "p",
          "Restarting disconnects Wi-Fi and serial sessions. The ESP sends boot messages over serial. If the attached device cannot safely receive them, disconnect ESP TX from its RX pin before restarting."
        ),
        restart,
        outcome
      );
      body.append(section);
      restartButton = restart;
      restartMessage = outcome;
      showRestart();
      restart.addEventListener("click", async () => {
        if (
          destroyed ||
          restarting ||
          !confirm(
            "Restart ESP Serial2WiFi? Wi-Fi/TCP sessions will disconnect and boot messages will be sent to the attached serial device."
          )
        )
          return;
        const own = { before: snapshot, at: Date.now(), sent: false };
        restarting = own;
        restartText = "Requesting restart…";
        showRestart();
        try {
          await api.request("/api/v1/settings/restart", {
            method: "POST",
            body: new URLSearchParams({ action: "restart_esp" }),
            signal: lifetime.signal,
            retries: 0,
            validate: (v) => v?.accepted === true
          });
          if (destroyed) return;
          own.sent = true;
          restartText =
            "Restart requested. Reconnect to the device; its status will confirm the restart.";
        } catch (error) {
          if (destroyed) return;
          own.sent = !!error.ambiguous;
          if (!error.ambiguous) restarting = null;
          restartText = error.ambiguous
            ? "The reply was lost. Checking whether ESP Serial2WiFi restarted."
            : "ESP Serial2WiFi couldn’t restart. Check the connection and try again.";
        }
        showRestart();
      });
    }
    showIntegrationStatus();
  }
  async function refresh(force = false) {
    if (destroyed || loading) return loading;
    if (forms.some((f) => f.busy || (!force && f.dirty))) return;
    if (
      force &&
      forms.some((f) => f.dirty) &&
      !confirm("Discard your changes and reload the saved settings?")
    )
      return;
    forms.forEach((f) => f.setLocked(true));
    body.inert = true;
    reload.disabled = true;
    loadController = new AbortController();
    loading = api
      .request(path, { signal: loadController.signal, validate, retries: 0 })
      .then((c) => {
        if (destroyed) return;
        current = c;
        render(c);
        message.textContent = "";
      })
      .catch(() => {
        if (!destroyed)
          message.textContent =
            "Settings could not be loaded. Check the connection and use Reload saved settings.";
      })
      .finally(() => {
        loading = null;
        loadController = null;
        if (!destroyed) {
          body.inert = false;
          forms.forEach((f) => f.setLocked(false));
          reload.disabled = false;
        }
      });
    return loading;
  }
  reload.addEventListener("click", () => refresh(true));
  refresh();
  return {
    refresh: () => !current && refresh(),
    updateStatus: (s, caps) => {
      observeRestart(s);
      snapshot = s;
      capabilities = caps;
      showIntegrationStatus();
    },
    canLeave: () =>
      !forms.some((f) => f.dirty || f.busy) || confirm("Leave and discard your unsaved changes?"),
    destroy() {
      destroyed = true;
      lifetime.abort();
      loadController?.abort();
      forms.forEach((f) => f.destroy());
    }
  };
}
export function redactedDiagnostics(
  status,
  capabilities,
  report = serialErrorSummary(status),
  includeAddresses = false
) {
  const pick = (source, keys) =>
    Object.fromEntries(keys.filter((k) => source && k in source).map((k) => [k, source[k]]));
  const result = {
    schema: 1,
    firmware: pick(status.firmware, [
      "version",
      "sdk",
      "slot",
      "image_abi",
      "flash_bytes",
      "ota_eligible"
    ]),
    system: pick(status.system, ["uptime_ms", "heap_free_bytes", "reset_reason", "reset_code"]),
    wifi: pick(status.wifi, [
      "mode",
      "state",
      "reason",
      ...(includeAddresses ? ["ip", "ap_ip", "mac"] : []),
      "rssi_dbm",
      "channel"
    ]),
    serial: pick(status.serial, [
      "state",
      "baud",
      "configured_format",
      "clients",
      "loss_detected",
      "boot_id"
    ]),
    mqtt: pick(status.mqtt, ["enabled", "state"]),
    features: pick(capabilities?.features, [
      "mqtt",
      "rest",
      "socket",
      "syslog",
      "custom_pages",
      "ota",
      "optiboot_upload",
      "optiboot_readback"
    ])
  };
  if (report.totals) result.serial.errors = report.totals;
  result.serial.error_observation = {
    interval_ms: report.interval_ms,
    changes: report.changes,
    totals_incomplete: report.incomplete,
    stale: !!report.stale
  };
  return result;
}
function mountDiagnostics(container, api, notice) {
  let snapshot = null,
    caps = null,
    serialReport = null,
    destroyed = false,
    paused = false,
    timer = null,
    controller = null,
    failures = 0,
    logStarted = false;
  let modeController = null,
    modeStarted = false,
    modeBusy = false;
  const modeButtons = [];
  const overview = el("dl", "", "health-readings"),
    hint = el("div", "", "health-advice");
  overview.id = "diagnostics-health";
  const readings = [];
  for (const name of ["Wi-Fi", "Serial bridge", "Serial errors", "Uptime", "Free memory"]) {
    const row = el("div"),
      value = el("dd", "Checking…");
    row.append(el("dt", name), value);
    overview.append(row);
    readings.push(value);
  }
  const clockRow = el("div"),
    clock = el("dd", "Checking…");
  clockRow.id = "device-clock";
  clockRow.append(el("dt", "Device time"), clock);
  overview.append(clockRow);
  let clockTimer;
  function showTime({ unix_time, time_source }) {
    clearInterval(clockTimer);
    if (!unix_time) {
      clock.textContent = time_source === "unsynced" ? "Not synchronized" : "Not reported";
      return;
    }
    const start = performance.now(),
      format = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "long" });
    const drawTime = () => {
      clock.textContent =
        format.format(unix_time * 1000 + performance.now() - start) +
        (time_source === "sntp" ? " · SNTP" : " · Browser sync");
    };
    drawTime();
    clockTimer = setInterval(drawTime, 1000);
  }
  function details(title) {
    const panel = el("details"),
      list = el("dl", "", "details");
    panel.append(el("summary", title), list);
    return {
      panel,
      show(rows) {
        list.replaceChildren();
        for (const [label, value] of rows)
          list.append(el("dt", label), el("dd", value ?? "Not reported"));
      }
    };
  }
  const exportButton = el("button", "Download report");
  exportButton.type = "button";
  exportButton.disabled = true;
  exportButton.id = "diagnostics-export";
  const log = new CaptureLog(),
    pre = el("pre", "", "serial-output");
  pre.id = "diagnostics-log";
  pre.tabIndex = 0;

  const logState = el("p", "Waiting for a device response…");
  logState.setAttribute("role", "status");
  const pause = el("button", "Pause", "quiet");
  pause.type = "button";
  const copyButton = el("button", "Copy", "quiet");
  copyButton.type = "button";
  const serialState = el("p");
  serialState.id = "diagnostics-serial-health";
  serialState.setAttribute("role", "status");
  const errorDetails = el("details", "", "management-options"),
    errorFields = el("dl", "", "details");
  errorDetails.id = "diagnostics-error-counters";
  errorDetails.hidden = true;
  errorDetails.append(
    el("summary", "Serial error counters"),
    el(
      "p",
      "These counts reset when ESP Serial2WiFi restarts. Dropped bytes are counted separately for UART input, TCP clients and the web terminal."
    ),
    errorFields
  );
  const exportActions = el("div", "", "form-actions management-toolbar");
  const addresses = el("input"),
    label = el("label");
  addresses.type = "checkbox";
  addresses.id = "diagnostics-addresses";
  label.append(addresses, " Include IP and MAC addresses");
  exportActions.append(label, exportButton);
  const logHeading = el("h2", "Device log");
  logHeading.id = "diagnostics-log-heading";
  const logActions = el("div", "", "form-actions management-toolbar");
  logActions.id = "diagnostics-log-actions";
  const search = el("input"),
    follow = el("button", "Follow", "quiet"),
    clear = el("button", "Clear view", "quiet");
  search.type = "search";
  search.placeholder = "Filter messages";
  search.setAttribute("aria-label", search.placeholder);
  let following = true;
  function setFollowing(on) {
    following = on;
    follow.setAttribute("aria-pressed", String(on));
    follow.textContent = on ? "Following" : "Jump to latest";
    if (on) pre.scrollTop = pre.scrollHeight;
  }
  function draw() {
    if (search.value) {
      log.display = null;
      pre.textContent = log.text
        .split("\n")
        .filter((line) => line.toLowerCase().includes(search.value.toLowerCase()))
        .join("\n");
    } else log.render(pre);
    if (following) pre.scrollTop = pre.scrollHeight;
    else follow.textContent = "New messages · Jump to latest";
  }
  setFollowing(true);
  pre.onscroll = () => {
    const tail = pre.scrollHeight - pre.scrollTop - pre.clientHeight < 4;
    if (tail !== following) setFollowing(tail);
  };
  follow.onclick = () => setFollowing(!following);
  clear.onclick = () => {
    log.clear();
    setFollowing(true);
    draw();
  };
  search.oninput = () => {
    setFollowing(true);
    draw();
  };
  logActions.append(search, pause, follow, clear, copyButton);
  const network = details("Network details"),
    system = details("System and firmware"),
    features = details("Supported features"),
    reportPanel = el("details"),
    modeGroup = el("details"),
    panels = el("div", "", "disclosures"),
    modeActions = el("div", "", "form-actions"),
    modeState = el("p", "Checking debug output…");
  modeState.setAttribute("role", "status");
  modeGroup.append(
    el("summary", "Debug UART output"),
    el(
      "p",
      "Choose where the ESP sends debug messages. Automatic follows Wi-Fi status. UART0 shares the serial connection to the attached device. UART1 uses GPIO2."
    )
  );
  reportPanel.append(
    el("summary", "Export diagnostics"),
    el(
      "p",
      "The JSON report includes device status, firmware details and serial error counts. It excludes passwords, network names and log messages."
    ),
    exportActions
  );
  panels.append(errorDetails, network.panel, system.panel, features.panel, modeGroup, reportPanel);
  const logGroup = el("section");
  logGroup.setAttribute("aria-labelledby", logHeading.id);
  pre.setAttribute("aria-labelledby", logHeading.id);
  logGroup.append(
    logHeading,
    el("p", "Recent debug messages from the ESP."),
    logActions,
    el(
      "p",
      "Only visible messages are copied or downloaded. Check for passwords before sharing.",
      "field-hint"
    ),
    pre,
    logState
  );
  container.replaceChildren(
    el("h2", "Device health"),
    overview,
    serialState,
    hint,
    logGroup,
    panels
  );
  const validMode = (v) =>
    v?.schema === 1 &&
    ["auto", "off", "on0", "on1"].includes(v.mode) &&
    typeof v.uart_enabled === "boolean";
  function showMode(value) {
    for (const b of modeButtons) {
      b.setAttribute("aria-pressed", String(b.dataset.mode === value.mode));
      b.disabled = false;
    }
    const selected = modeButtons.find((b) => b.dataset.mode === value.mode);
    modeState.textContent =
      value.mode === "auto" ? "Debug output is " + (value.uart_enabled ? "active." : "off.") : "";
    modeGroup.firstChild.textContent = "Debug UART output · " + selected.textContent;
  }
  async function loadMode() {
    if (destroyed || modeController || modeBusy) return;
    const own = new AbortController();
    modeController = own;
    modeButtons.forEach((b) => (b.disabled = true));
    try {
      const v = await api.request("/api/v1/diagnostics/uart-log", {
        signal: own.signal,
        retries: 0,
        validate: validMode
      });
      if (!destroyed) showMode(v);
    } catch (_) {
      if (!destroyed)
        modeState.textContent = "Debug UART mode unavailable. Use Refresh status to retry.";
    } finally {
      if (modeController === own) modeController = null;
    }
  }
  for (const [value, label] of [
    ["off", "Off"],
    ["auto", "Automatic"],
    ["on0", "UART0 TX"],
    ["on1", "UART1 TX"]
  ]) {
    const button = el("button", label, "quiet");
    button.type = "button";
    button.dataset.mode = value;
    button.setAttribute("aria-pressed", "false");
    button.disabled = true;
    modeButtons.push(button);
    modeActions.append(button);
    button.addEventListener("click", async () => {
      if (
        destroyed ||
        modeBusy ||
        modeController ||
        (value !== "off" &&
          !confirm(
            "Enable debug UART output? Messages can interfere with the attached serial device."
          ))
      )
        return;
      modeBusy = true;
      modeButtons.forEach((b) => (b.disabled = true));
      const own = new AbortController();
      modeController = own;
      try {
        const saved = await api.request("/api/v1/diagnostics/uart-log", {
          method: "POST",
          body: new URLSearchParams({ mode: value }),
          signal: own.signal,
          retries: 0,
          validate: validMode
        });
        const checked = await api.request("/api/v1/diagnostics/uart-log", {
          signal: own.signal,
          retries: 0,
          validate: validMode
        });
        if (checked.mode !== saved.mode || checked.mode !== value)
          throw new Error("Mode not verified");
        if (!destroyed) showMode(checked);
      } catch (_) {
        if (!destroyed)
          modeState.textContent =
            "We couldn’t read back the debug UART setting. Refresh before trying again.";
      } finally {
        modeBusy = false;
        if (modeController === own) modeController = null;
      }
    });
  }
  modeGroup.append(modeActions, modeState);
  exportButton.addEventListener("click", () => {
    if (snapshot)
      download(
        JSON.stringify(
          redactedDiagnostics(snapshot, caps, serialReport || undefined, addresses.checked),
          null,
          2
        ),
        "esp-serial2wifi-diagnostics.json",
        "application/json"
      );
  });
  copyButton.addEventListener("click", async () => notice.show(await copy(pre)));
  const logDownload = el("button", "Download", "quiet");
  logDownload.type = "button";
  logDownload.addEventListener("click", () =>
    download(pre.textContent, "esp-serial2wifi-debug-log.txt", "text/plain;charset=utf-8")
  );
  logActions.append(logDownload);
  async function tick() {
    clearTimeout(timer);
    timer = null;
    if (destroyed || paused || document.hidden || controller || failures >= 3) return;
    controller = new AbortController();
    try {
      const packet = await api.request("/api/v1/diagnostics/log", {
        signal: controller.signal,
        retries: 0
      });
      if (destroyed) return;
      if (paused || controller.signal.aborted) return;
      if (log.ingest(packet, { snapshot: true })) draw();
      const connected = log.trimmedBytes ? "Older messages have been removed from this view." : "";
      if (logState.textContent !== connected) logState.textContent = connected;
      failures = 0;
    } catch (error) {
      if (!destroyed && !controller.signal.aborted) {
        failures++;
        logState.textContent =
          "The debug log isn’t responding. Earlier messages are still shown." +
          (failures >= 3 ? " Use Refresh status to retry." : "");
      }
    } finally {
      controller = null;
      if (!destroyed && !paused && !document.hidden && failures < 3) timer = setTimeout(tick, 1500);
    }
  }
  pause.addEventListener("click", () => {
    paused = !paused;
    pause.textContent = paused ? "Resume" : "Pause";
    if (paused) {
      logState.textContent = "Log updates paused.";
      clearTimeout(timer);
      controller?.abort();
    } else {
      failures = 0;
      tick();
    }
  });
  const visibility = () => {
    if (document.hidden) {
      clearTimeout(timer);
      controller?.abort();
    } else if (failures < 3) tick();
  };
  document.addEventListener("visibilitychange", visibility);
  return {
    updateStatus(s, c, report) {
      if (s !== snapshot) showTime(s.system);
      snapshot = s;
      caps = c;
      serialReport = report || serialErrorSummary(s);
      exportButton.disabled = false;
      const wifi = wifiStatus(s.wifi),
        serial = s.serial,
        errors = serialReport.totals;
      const values = [
        wifi.label,
        serial.listener_ready ? "Ready" : "TCP listener unavailable",
        serialReport.hasErrors ? serialReport.label : "None since restart",
        uptime(s.system.uptime_ms),
        bytes(s.system.heap_free_bytes)
      ];
      readings.forEach((node, i) => (node.textContent = values[i]));
      serialState.textContent = serialReport.hasErrors ? serialReport.detail : "";
      hint.replaceChildren();
      const advice = (text) => hint.append(el("p", text));
      if (wifi.reason)
        advice(
          wifi.reason +
            " " +
            ({
              wrong_password: "Check the saved Wi-Fi password.",
              ap_not_found: "Check that the network is operating on 2.4 GHz.",
              dhcp_timeout: "Check the router’s DHCP settings or set a static IP address."
            }[s.wifi.reason] || "")
        );
      if (serialReport.changes?.uart_frames || (!serialReport.changes && errors?.uart_frames))
        advice(
          "UART framing errors can indicate a mismatch. Check the baud rate and framing on both devices."
        );
      if (s.system.reset_reason.includes("watchdog"))
        advice("The watchdog restarted the ESP. Check the device log if this happens repeatedly.");
      if (s.mqtt?.enabled && s.mqtt.state === "failed")
        advice("MQTT connection failed. Check the broker address and credentials in Integrations.");
      system.show([
        ["Firmware", s.firmware.version],
        ["SDK", s.firmware.sdk],
        ["Active slot", s.firmware.slot],
        ["Last restart", resets[s.system.reset_reason] || "Unknown"],
        ["Free heap (bytes)", s.system.heap_free_bytes],
        [
          "UART",
          serial.baud == null
            ? "Not reported"
            : serial.baud + " baud · " + (serial.configured_format || "Unknown framing")
        ],
        ["TCP clients", serial.clients]
      ]);
      network.show([
        ["Network", s.wifi.ssid || "Not reported"],
        ["IP address", s.wifi.ip],
        ...(s.wifi.mode === "station_ap" ? [["Recovery IP address", s.wifi.ap_ip]] : []),
        ["MAC address", s.wifi.mac],
        ...(s.wifi.mode === "ap" ? [] : [["Signal strength", signalText(s.wifi)]])
      ]);
      errorDetails.hidden = !errors;
      errorFields.replaceChildren();
      if (errors)
        for (const [key, label] of serialErrorFields)
          errorFields.append(el("dt", label), el("dd", String(errors[key])));
      features.panel.hidden = !c;
      if (c)
        features.show(
          Object.entries({
            mqtt: "MQTT",
            rest: "MCU HTTP requests",
            socket: "MCU sockets",
            syslog: "Syslog",
            custom_pages: "Custom web pages",
            ota: "Wi-Fi updates",
            optiboot_upload: "MCU programming",
            optiboot_readback: "MCU readback"
          })
            .filter(([key]) => key in c.features)
            .map(([key, label]) => [label, c.features[key] ? "Available" : "Not included"])
        );
      if (!modeStarted) {
        modeStarted = true;
        loadMode();
      }
      if (!logStarted) {
        logStarted = true;
        tick();
      }
    },
    updateFailure() {
      clearInterval(clockTimer);
      if (serialReport) serialReport = { ...serialReport, stale: true };
      hint.replaceChildren();
      serialState.textContent = "Health readings are out of date. Refresh after reconnecting.";
    },
    refresh() {
      failures = 0;
      tick();
      loadMode();
    },
    canLeave: () =>
      !modeBusy || confirm("Leave this page? The debug UART change is still being saved."),
    destroy() {
      destroyed = true;
      modeController?.abort();
      clearInterval(clockTimer);
      clearTimeout(timer);
      controller?.abort();
      document.removeEventListener("visibilitychange", visibility);
    }
  };
}
