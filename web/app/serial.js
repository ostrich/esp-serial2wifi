import { createTerminalConsole } from "./terminal.js";
import {
  DraftForm,
  copy as copyText,
  download as downloadText,
  readPreference,
  savePreference
} from "./core.js";
import { prepareHex, ProgramTransaction } from "./program-model.js";
import { reportedAddress } from "./status.js";
import {
  CaptureLog,
  CommandHistory,
  commandBody,
  validSerial,
  validateUART
} from "./serial-model.js";
let retainedTerminal = null;
import { el } from "./core.js";
export function mountSerial(container, api, notice, initialStatus, initialCapabilities = null) {
  let destroyed = false,
    timer = null,
    flight = null,
    failures = 0,
    follow = true,
    paused = false,
    config = null,
    loading = null,
    changing = false,
    uartBusy = false;
  let configReadAt = 0,
    configRetry = null,
    deviceAddress = null;
  const lifetime = new AbortController();
  const log = new CaptureLog(),
    histories = { text: new CommandHistory(), hex: new CommandHistory() },
    programTx = new ProgramTransaction(api);
  let prepared = null,
    fileGeneration = 0,
    programController = null,
    programCapabilities = initialCapabilities;
  const views = el("div", "", "form-actions"),
    expand = el("button", "Expand", "quiet");
  let view =
    readPreference("serial-mode", ["raw", "terminal"], "terminal") === "raw"
      ? readPreference("raw-format", ["hex", "text"], "text")
      : "terminal";
  const drafts = { text: "", hex: "" };
  let inputMode = readPreference("send-format", ["hex", "text"], "text"),
    composing = false,
    sending = false;
  const hasDraft = () => command.value || drafts[inputMode === "text" ? "hex" : "text"];
  const errorState = el("p");
  errorState.id = "serial-health";
  errorState.hidden = true;
  errorState.setAttribute("role", "status");
  const capture = el("section");
  capture.setAttribute("aria-label", "Serial console");
  const toolbar = el("div", "", "form-actions"),
    followButton = el("button", "Following output"),
    pause = el("button", "Pause capture"),
    retry = el("button", "Retry capture", "quiet");
  followButton.type = pause.type = retry.type = "button";
  followButton.setAttribute("aria-pressed", "true");
  retry.hidden = true;
  toolbar.append(followButton, pause, retry);
  const pre = el("pre", "", "serial-output");
  pre.id = "serial-output";
  pre.tabIndex = 0;
  pre.setAttribute("aria-label", "UTF-8 serial capture");
  pre.setAttribute("aria-live", "off");
  const state = el("p", "Loading device capture…");
  state.id = "serial-capture-state";
  state.setAttribute("role", "status");
  const trimmed = el("p");
  trimmed.id = "serial-trimmed";
  trimmed.hidden = true;
  const actions = el("div", "", "form-actions"),
    copy = el("button", "Copy view", "quiet"),
    download = el("button", "Download view", "quiet"),
    clear = el("button", "Clear browser view", "quiet"),
    clearDevice = el("button", "Clear device capture", "quiet");
  for (const b of [copy, download, clear, clearDevice]) {
    b.type = "button";
    actions.append(b);
  }
  const raw = el("section");
  raw.id = "serial-raw-capture";
  raw.hidden = view === "terminal";
  const terminalHandlers = {
    blocked: () =>
      !config
        ? "Loading serial settings…"
        : !raw.hidden
          ? "Terminal paused while raw serial tools are open."
          : changing || uartBusy
            ? "Applying serial settings…"
            : programTx.busy
              ? "Terminal paused during MCU programming."
              : false,
    activeChanged: (active) => {
      if (active) stop();
      else if (!destroyed && !paused) tick();
    }
  };
  if (retainedTerminal?.failed) {
    retainedTerminal.destroy();
    retainedTerminal = null;
  }
  const terminal =
    retainedTerminal || (retainedTerminal = createTerminalConsole(api, terminalHandlers));
  terminal.attach(terminalHandlers);
  const format = el("select"),
    direct = el("button", "Direct", "quiet"),
    compose = el("button", "Compose", "quiet");
  format.id = "serial-raw-format";
  views.setAttribute("role", "group");
  views.setAttribute("aria-label", "Output view and serial settings");
  format.setAttribute("aria-label", "Send format");
  for (const value of ["text", "hex"]) {
    const o = el("option", value === "hex" ? "Hex" : "Text");
    o.value = value;
    format.append(o);
  }
  format.value = inputMode;
  const modes = el("div", "", "form-actions");
  direct.id = "direct-mode";
  compose.id = "compose-mode";
  modes.setAttribute("role", "group");
  modes.setAttribute("aria-label", "Terminal input");
  modes.append(el("span", "Input", "control-label"), direct, compose);
  const keys = el("div", "", "form-actions mobile-keys");
  for (const [name, value] of Object.entries({
    Esc: "\x1b",
    Tab: "\t",
    "Ctrl+C": "\x03",
    "Ctrl+D": "\x04",
    "↑": "\x1b[A",
    "↓": "\x1b[B",
    "←": "\x1b[D",
    "→": "\x1b[C"
  })) {
    const button = el("button", name, "quiet");
    button.onclick = () => terminal.key(value);
    keys.append(button);
  }
  const commandForm = el("form");
  commandForm.id = "serial-command";
  commandForm.setAttribute("aria-label", "Send command");
  const commandLabel = el("label", "Command");
  commandLabel.htmlFor = "serial-command-text";
  const command = el("input");
  command.type = "text";

  command.id = "serial-command-text";
  command.autocomplete = "off";
  command.spellcheck = false;
  const suffixLabel = el("label", "Line ending");
  suffixLabel.htmlFor = "serial-suffix";
  const suffix = el("select");
  suffix.id = "serial-suffix";
  for (const [v, t] of [
    ["none", "No ending"],
    ["cr", "CR"],
    ["lf", "LF"],
    ["crlf", "CR + LF"]
  ]) {
    const o = el("option", t);
    o.value = v;
    suffix.append(o);
  }
  function loadInput() {
    command.value = drafts[inputMode];
    suffix.value = readPreference(
      "ending-" + inputMode,
      ["crlf", "lf", "cr", "none"],
      inputMode === "hex" ? "none" : "crlf"
    );
    commandLabel.textContent = inputMode === "hex" ? "Hex bytes" : "Command";
    command.placeholder = inputMode === "hex" ? "00 FF 1B" : "UTF-8 text";
    preview();
  }
  const send = el("button", "Send"),
    sendState = el("p");
  send.type = "submit";
  sendState.setAttribute("role", "status");
  const formatLabel = el("label", "Send format");
  formatLabel.append(format);
  suffixLabel.append(suffix);
  const messageField = el("div");
  messageField.append(commandLabel, command);
  commandForm.append(formatLabel, messageField, suffixLabel, send, sendState);
  const more = el("details");
  more.append(el("summary", "Device buffer"), clearDevice);
  actions.append(more);
  raw.append(
    toolbar,
    pre,
    state,
    trimmed,
    actions,
    el(
      "p",
      "Raw capture keeps up to 1 MiB or 10,000 lines. It never replies to terminal queries.",
      "field-hint"
    )
  );
  const ascii = el("button", "ASCII column", "quiet");
  ascii.setAttribute("aria-pressed", "false");
  ascii.onclick = () => {
    ascii.setAttribute("aria-pressed", String(ascii.getAttribute("aria-pressed") !== "true"));
    show();
  };
  toolbar.append(ascii);
  for (const name of ["Terminal", "Text", "Hex"]) {
    const b = el("button", name, "quiet");
    b.dataset.view = name.toLowerCase();
    b.onclick = () => {
      if (
        view === b.dataset.view ||
        (terminal.pending &&
          !confirm("Switch views and cancel queued input? Some bytes may already have arrived."))
      )
        return;
      view = b.dataset.view;
      raw.hidden = view === "terminal";
      savePreference("serial-mode", raw.hidden ? "terminal" : "raw");
      if (!raw.hidden) savePreference("raw-format", view);
      workspace();
      terminal.refresh();
      if (raw.hidden) stop();
      else tick();
    };
    views.append(b);
  }
  const identity = el("strong"),
    fit = el("button", "Fit width", "quiet");
  fit.id = "terminal-fit";
  expand.id = "console-expand";
  fit.onclick = () => terminal.fit();
  terminal.format.title = "Open serial settings";
  terminal.format.onclick = () => {
    if (capture.classList.contains("expanded")) expand.click();
    details.open = true;
    form.elements.baud.focus();
    details.scrollIntoView({ block: "start" });
  };
  expand.onclick = () => {
    const full = capture.classList.toggle("expanded");
    identity.textContent = document.getElementById("device-name").textContent;
    expand.textContent = full ? "Exit expanded" : "Expand";
    capture.scrollIntoView({ block: "start" });
  };
  views.prepend(identity, el("span", "View", "control-label"));
  const terminalBar = el("div", "", "terminal-toolbar"),
    sizing = el("div"),
    actionsGroup = el("div");
  sizing.append(terminal.sizeLabel, fit);
  actionsGroup.append(terminal.toggle);
  terminalBar.append(sizing, actionsGroup);
  views.append(terminal.format);
  capture.className = "console";
  capture.append(views, terminalBar, terminal.root, raw, modes, keys, commandForm);
  function workspace() {
    for (const b of views.querySelectorAll("[data-view]"))
      b.setAttribute("aria-pressed", String(b.dataset.view === view));
    (raw.hidden ? actionsGroup : views).append(expand);
    terminalBar.hidden =
      terminal.root.hidden =
      modes.hidden =
      terminal.options.hidden =
        !raw.hidden;
    commandForm.hidden = raw.hidden && !composing;
    keys.hidden = !commandForm.hidden;
    compose.setAttribute("aria-pressed", String(composing));
    direct.setAttribute("aria-pressed", String(!composing));
    terminal.direct(commandForm.hidden);
    ascii.hidden = view !== "hex";
    pre.setAttribute("aria-label", view === "hex" ? "Hex serial capture" : "UTF-8 serial capture");
    show();
    updateSend();
  }
  direct.onclick = () => {
    composing = false;
    workspace();
    terminal.root.querySelector("textarea")?.focus();
  };
  compose.onclick = () => {
    composing = true;
    workspace();
    command.focus();
  };
  function preview() {
    try {
      if (!command.value) {
        sendState.textContent =
          "Up to 256 bytes including the line ending. ↑/↓ recalls earlier commands." +
          (suffix.value === "none" ? "" : " Enter on a blank line sends only the ending.");
        return;
      }
      const h = commandBody(command.value, suffix.value, inputMode).get("hex");
      sendState.textContent = h.length / 2 + " / 256 bytes · " + h.match(/../g).join(" ");
    } catch (e) {
      sendState.textContent = e.message;
    }
  }
  command.oninput = preview;
  command.onpaste = (e) => {
    if (/[\r\n]/.test(e.clipboardData.getData("text")) && inputMode === "text") {
      e.preventDefault();
      sendState.textContent = "Paste one line at a time.";
    }
  };
  format.onchange = () => {
    if (inputMode === format.value) return;
    drafts[inputMode] = command.value;
    inputMode = format.value;
    savePreference("send-format", inputMode);
    loadInput();
  };
  suffix.onchange = () => {
    savePreference("ending-" + inputMode, suffix.value);
    preview();
  };
  function updateSend() {
    send.disabled =
      sending ||
      changing ||
      programTx.busy ||
      uartBusy ||
      !config ||
      config.programming ||
      config.queued_bytes > 0 ||
      (raw.hidden && !terminal.canSend());
    direct.disabled = compose.disabled = format.disabled = suffix.disabled = sending;
    for (const b of views.querySelectorAll("button[data-view]"))
      b.disabled = sending || changing || programTx.busy;
    for (const b of keys.children) b.disabled = !terminal.canSend();
  }
  terminal.root.addEventListener("availability", updateSend);
  const connections = el("details", "", "serial-disclosure");
  connections.id = "serial-tcp";
  const endpoints = el("div"),
    clients = el("p"),
    telnetCommand = el("pre", "", "serial-guide");
  connections.append(
    el("summary", "Telnet and TCP access"),
    endpoints,
    clients,
    el(
      "p",
      "Use one interactive client at a time. The web terminal waits while a TCP client is connected."
    )
  );
  const details = el("details", "", "serial-disclosure");
  details.id = "serial-uart-details";
  details.append(el("summary", "Serial settings"));
  const form = el("form");
  form.id = "serial-uart";
  form.noValidate = true;
  form.setAttribute("aria-label", "UART settings");
  const fields = [
    ["baud", "Baud rate", null],
    [
      "data_bits",
      "Data bits",
      [
        ["5", "5"],
        ["6", "6"],
        ["7", "7"],
        ["8", "8"]
      ]
    ],
    [
      "parity",
      "Parity",
      [
        ["N", "None"],
        ["O", "Odd"],
        ["E", "Even"]
      ]
    ],
    [
      "stop_bits",
      "Stop bits",
      [
        ["1", "1"],
        ["1.5", "1.5"],
        ["2", "2"]
      ]
    ]
  ];
  for (const [name, label, choices] of fields) {
    const wrap = el("div", "", "form-field"),
      lab = el("label", label),
      field = el(choices ? "select" : "input");
    lab.htmlFor = "serial-" + name;
    field.id = lab.htmlFor;
    field.name = name;
    if (choices)
      for (const [v, t] of choices) {
        const option = el("option", t);
        option.value = v;
        field.append(option);
      }
    else {
      field.type = "text";
      field.inputMode = "numeric";
      field.maxLength = 7;
    }
    const error = el("p", "", "field-error");
    error.id = field.id + "-error";
    error.dataset.error = name;
    error.hidden = true;
    field.setAttribute("aria-describedby", error.id);
    wrap.append(lab, field, error);
    form.append(wrap);
  }
  const uartMessage = el("p");
  uartMessage.setAttribute("role", "status");
  const save = el("button", "Save UART settings");
  save.type = "submit";
  const cancel = el("button", "Discard changes", "quiet");
  cancel.type = "button";
  cancel.dataset.cancel = "";
  const formActions = el("div", "", "form-actions");
  formActions.append(save, cancel);
  form.append(formActions, uartMessage);
  details.append(
    el(
      "p",
      "Match the baud rate and framing of the attached device. Saving applies these settings immediately."
    ),
    form
  );
  const resetSection = el("section", "", "network-section");
  const reset = el("button", "Reset attached MCU", "quiet");
  reset.type = "button";
  reset.disabled = true;
  const resetState = el("p", "Loading the attached-MCU reset pin…");
  resetState.setAttribute("role", "status");
  resetSection.append(
    el("h2", "Reset the attached MCU"),
    el("p", "Pulses the configured reset pin. The ESP keeps running."),
    reset,
    resetState
  );
  const programming = el("section", "", "network-section");
  programming.id = "serial-programming";
  programming.append(
    el("h2", "Program attached MCU"),
    el(
      "p",
      "The browser programmer replaces the application on an ATmega328P with Optiboot and a 512-byte bootloader area. The ESP firmware stays unchanged."
    )
  );
  const fileLabel = el("label", "Application firmware (Intel HEX)");
  fileLabel.htmlFor = "serial-program-file";
  const file = el("input");
  file.id = fileLabel.htmlFor;
  file.type = "file";
  file.accept = ".hex";
  const fileInfo = el("p", "Select and validate the file before requesting an MCU reset.");
  fileInfo.id = "serial-program-file-info";
  fileInfo.setAttribute("role", "status");
  const programReadiness = el("p", "Checking programmer availability…");
  programReadiness.id = "serial-program-readiness";
  const programButton = el("button", "Program attached ATmega328P");
  programButton.type = "button";
  programButton.id = "serial-program-start";
  programButton.disabled = true;
  const programState = el("p");
  programState.id = "serial-program-state";
  programState.setAttribute("role", "status");
  programming.append(
    fileLabel,
    file,
    fileInfo,
    el(
      "p",
      "Writes complete 128-byte pages, filling any gaps in those pages with FF. The bootloader and other pages are left alone. TCP access pauses while programming.",
      "field-hint"
    ),
    programReadiness,
    programButton,
    programState
  );
  const guide = el("details", "", "network-section");
  guide.id = "serial-external-guide";
  guide.append(el("summary", "External programmers and other AVR targets"));
  guide.append(
    el(
      "p",
      "For another MCU, use the appropriate programmer and bootloader. Match the UART baud rate to the bootloader and close other serial clients before flashing. The AVRDUDE examples below verify the written data."
    )
  );
  const guideLabel = el("label", "Example target / bootloader");
  guideLabel.htmlFor = "serial-guide-target";
  const target = el("select");
  target.id = guideLabel.htmlFor;
  for (const [value, label] of [
    ["uno", "ATmega328P / Arduino Optiboot (115200 baud)"],
    ["mega", "ATmega2560 / Wiring STK500v2 (115200 baud)"]
  ]) {
    const option = el("option", label);
    option.value = value;
    target.append(option);
  }
  const commandGuide = el("pre", "", "serial-guide");
  commandGuide.id = "serial-guide-command";
  commandGuide.tabIndex = 0;
  const copyGuide = el("button", "Copy programmer command", "quiet");
  copyGuide.type = "button";
  const guideState = el("p");
  guideState.setAttribute("role", "status");
  guide.append(
    guideLabel,
    target,
    commandGuide,
    copyGuide,
    el(
      "p",
      "Replace firmware.hex with your application file and confirm its MCU/bootloader and baud before running. Port 2323 enters programming mode and pulses the configured target reset/ISP signals. Check the wiring and bootloader for your board.",
      "field-hint"
    ),
    guideState
  );
  const guideLink = el("a", "AVRDUDE command reference");
  guideLink.href = "https://avrdudes.github.io/avrdude/8.0/avrdude.pdf";
  guideLink.target = "_blank";
  guideLink.rel = "noopener";
  guide.append(guideLink);
  const updateGuide = () => {
    copyGuide.disabled = !deviceAddress;
    commandGuide.textContent = deviceAddress
      ? "avrdude -p " +
        (target.value === "mega" ? "atmega2560 -c wiring" : "atmega328p -c arduino") +
        " -P net:" +
        deviceAddress +
        ":2323 -b 115200 -D -U flash:w:firmware.hex:i"
      : "Waiting for the device IP address…";
  };
  target.addEventListener("change", updateGuide);
  updateGuide();
  copyGuide.addEventListener("click", async () => {
    guideState.textContent = await copyText(commandGuide);
  });
  const mcu = el("details", "", "serial-disclosure");
  mcu.id = "serial-mcu-tools";
  mcu.append(el("summary", "MCU programming and reset"), resetSection, programming, guide);
  const tools = el("div", "", "serial-tools");
  tools.append(terminal.options, details, connections, mcu);
  container.replaceChildren(errorState, capture, tools);
  details.addEventListener("toggle", () => {
    if (details.open) refresh();
  });
  function show() {
    const position = pre.scrollTop;
    log.render(pre, view === "hex", ascii.getAttribute("aria-pressed") === "true");
    pre.scrollTop = follow ? pre.scrollHeight : position;
    trimmed.hidden = !(view === "hex" ? log.hexTrimmedBytes : log.trimmedBytes);
    trimmed.textContent =
      view === "hex"
        ? `Locally trimmed ${log.hexTrimmedBytes.toLocaleString()} raw bytes. Earlier bytes are no longer in this browser view.`
        : `Locally trimmed ${log.trimmedBytes.toLocaleString()} displayed UTF-8 bytes (${log.trimmedLines.toLocaleString()} newlines). Earlier text is no longer in this browser view.`;
  }
  function followState(value) {
    follow = value;
    followButton.setAttribute("aria-pressed", String(value));
    followButton.textContent = value ? "Following output" : "Resume following output";
  }
  followButton.addEventListener("click", () => {
    followState(!follow);
    if (follow) pre.scrollTop = pre.scrollHeight;
  });
  pre.addEventListener("scroll", () => {
    if (pre.scrollHeight - pre.clientHeight - pre.scrollTop > 4) followState(false);
  });
  function stop() {
    clearTimeout(timer);
    timer = null;
    flight?.abort();
  }
  async function tick() {
    clearTimeout(timer);
    if (destroyed || paused || document.hidden || raw.hidden || flight || terminal.active) return;
    const controller = new AbortController();
    flight = controller;
    try {
      const packet = await api.request(log.path, {
        signal: controller.signal,
        retries: 0,
        timeout: 4000,
        operation: "/api/v1/serial/capture"
      });
      if (controller.signal.aborted || destroyed) return;
      if (log.ingest(packet)) show();
      failures = 0;
      retry.hidden = true;
      if (config && (config.queued_bytes > 0 || Date.now() - configReadAt > 3000))
        await readConfig(controller.signal);
      state.textContent =
        packet.reason === "gap"
          ? packet.lost.toLocaleString() + " bytes are missing from the device capture."
          : follow
            ? ""
            : "Capture continues while you review earlier output.";
    } catch (error) {
      if (controller.signal.aborted || destroyed) return;
      failures++;
      state.textContent =
        "Couldn’t read the capture. Earlier output is still shown." +
        (failures >= 3 ? " Click Retry capture to check again." : " Trying again shortly.");
      retry.hidden = false;
    } finally {
      if (flight === controller) flight = null;
      if (
        !destroyed &&
        !paused &&
        !document.hidden &&
        !raw.hidden &&
        !terminal.active &&
        failures < 3
      )
        timer = setTimeout(tick, 500);
    }
  }
  pause.addEventListener("click", () => {
    paused = !paused;
    pause.textContent = paused ? "Resume capture" : "Pause capture";
    if (paused) {
      stop();
      state.textContent =
        "Capture paused. The ESP continues buffering output. Older bytes may be lost before you resume.";
    } else {
      failures = 0;
      tick();
    }
  });
  retry.addEventListener("click", () => {
    failures = 0;
    tick();
  });
  const visibility = () => {
    if (document.hidden) stop();
    else if (!paused && failures < 3) tick();
  };
  document.addEventListener("visibilitychange", visibility);
  clear.addEventListener("click", () => {
    log.clear();
    show();
    state.textContent = "Browser view cleared.";
  });
  copy.addEventListener("click", async () => notice.show(await copyText(pre)));
  download.addEventListener("click", () =>
    downloadText(pre.textContent, "esp-serial2wifi-console.txt", "text/plain;charset=utf-8")
  );
  function showConnections() {
    endpoints.replaceChildren();
    for (const port of config?.ports || []) {
      const label = el("p");
      label.append(
        el("strong", port === 23 ? "Serial console" : "MCU programming"),
        " — " + (deviceAddress ? deviceAddress + ":" + port : "Port " + port)
      );
      endpoints.append(
        label,
        el(
          "p",
          port === 23
            ? "Connect with Telnet or a raw TCP client."
            : "Programming tools can pulse the configured reset and ISP pins on this port."
        )
      );
      if (port === 23) endpoints.append(telnetCommand);
    }
    if (config && !config.ports.length)
      endpoints.append(el("p", "No serial TCP listeners are ready."));
    if (!config?.ports.includes(23)) endpoints.append(telnetCommand);
    telnetCommand.hidden = !deviceAddress || !config?.ports.includes(23);
    telnetCommand.textContent = deviceAddress ? "telnet -8 " + deviceAddress + " 23" : "";
  }
  function updateAddress(s) {
    deviceAddress = reportedAddress(s?.wifi, location.hostname);
    showConnections();
    updateGuide();
  }
  function applyConfig(v) {
    if (destroyed) return;
    config = v;
    configReadAt = Date.now();
    terminal.setSettings(v);
    terminal.refresh(v);

    reset.disabled = programTx.busy || v.reset_pin === null || v.programming || v.queued_bytes > 0;
    updateProgramControls();
    showConnections();
    clients.textContent =
      v.clients.toLocaleString() +
      (v.clients === 1 ? " active TCP client." : " active TCP clients.") +
      (v.programming ? " MCU programming is active." : "") +
      (v.queued_bytes ? ` ${v.queued_bytes.toLocaleString()} command bytes queued for UART.` : "") +
      (v.cancelled_bytes
        ? ` ${v.cancelled_bytes.toLocaleString()} queued bytes were cancelled by programming activity.`
        : "");
    resetState.textContent =
      v.reset_pin === null ? "No MCU reset pin is set." : `MCU reset pin: GPIO ${v.reset_pin}.`;
  }
  let uartRevision;
  async function readConfig(signal = lifetime.signal, forDraft = false) {
    const v = await api.request("/api/v1/serial", { signal, validate: validSerial, retries: 0 });
    if (forDraft && !draft.busy) uartRevision = v.sequence;
    if (!destroyed) applyConfig(v);
    return Object.fromEntries(
      ["baud", "data_bits", "parity", "stop_bits"].map((k) => [k, String(v[k])])
    );
  }
  const draft = new DraftForm(form, {
    read: (signal) => readConfig(signal, true),
    validate: validateUART,
    write: async (v, signal) => {
      terminal.disconnect("Disconnected for UART settings change.");
      const saved = await api.request("/api/v1/serial/uart", {
        revision: uartRevision,
        method: "POST",
        body: new URLSearchParams(v),
        signal,
        validate: validSerial,
        retries: 0
      });
      uartRevision = saved.sequence;
      applyConfig(saved);
      return saved;
    },
    verify: (values, saved) =>
      ["baud", "data_bits", "parity", "stop_bits"].every(
        (k) => String(values[k]) === String(saved[k])
      ),
    message: uartMessage,
    notice,
    describe: () => "UART settings saved."
  });
  draft.sectionActions("uart", () => ({ baud: 115200, data_bits: 8, parity: "N", stop_bits: 1 }));
  async function refresh() {
    if (destroyed) return;
    if (loading) return loading;
    clearTimeout(configRetry);
    configRetry = null;
    const retryConfig = () => {
      if (destroyed) return;
      resetState.textContent = "Serial settings are unavailable. Retrying…";
      if (!destroyed) configRetry = setTimeout(refresh, 3000);
    };
    loading = (draft.dirty || draft.busy || programTx.busy ? readConfig() : draft.load())
      .then(async () => {
        if (!config || draft.state === "error") {
          retryConfig();
          return;
        }
        updateProgramControls();
      })
      .catch(retryConfig)
      .finally(() => {
        loading = null;
      });
    return loading;
  }
  function updateProgramControls() {
    if (destroyed) return;
    terminal.refresh();
    const supported =
      programCapabilities?.features.optiboot_upload &&
      programCapabilities.features.optiboot_readback;
    const occupied = changing || draft.busy || programTx.busy;
    updateSend();
    reset.disabled =
      occupied ||
      !config ||
      config.reset_pin === null ||
      config.programming ||
      config.queued_bytes > 0;
    clearDevice.disabled = occupied || !config;
    programButton.disabled =
      occupied ||
      !prepared ||
      !supported ||
      !config ||
      config.reset_pin === null ||
      config.programming ||
      config.queued_bytes > 0 ||
      config.clients > 0 ||
      draft.dirty ||
      draft.busy;
    file.disabled = occupied;
    if (programTx.busy) {
      for (const control of form.querySelectorAll("input,select,button")) control.disabled = true;
      send.disabled = reset.disabled = true;
    }
    programReadiness.textContent = !programCapabilities
      ? "Couldn’t check the programmer. Click Refresh status to try again."
      : !supported
        ? "The browser programmer isn’t included in this firmware. Use the external-tool guide below."
        : !config
          ? "Load serial settings first."
          : config.reset_pin === null
            ? "Configure the attached-MCU reset pin first."
            : config.clients || config.programming || config.queued_bytes
              ? "Close TCP serial/programming clients and wait for queued input before programming."
              : draft.dirty || draft.busy
                ? "Save or discard your UART changes before programming."
                : "Ready to program an ATmega328P. Select a HEX file to continue.";
  }
  draft.addEventListener("state", () => {
    uartBusy = draft.busy;
    updateProgramControls();
  });
  file.addEventListener("change", async () => {
    const generation = ++fileGeneration;
    prepared = null;
    updateProgramControls();
    const selected = file.files[0];
    if (!selected) {
      fileInfo.textContent = "Select and validate the file before requesting an MCU reset.";
      return;
    }
    fileInfo.textContent = "Validating the selected Intel HEX file…";
    try {
      if (selected.size > 262144) throw new Error("Choose a HEX file of at most 256 KiB.");
      const value = prepareHex(await selected.text());
      if (destroyed || generation !== fileGeneration) return;
      prepared = value;
      fileInfo.textContent = `Validated ${value.payloadBytes.toLocaleString()} application bytes; ${value.pages.toLocaleString()} pages (${value.programBytes.toLocaleString()} bytes to write). The MCU hasn’t been reset.`;
    } catch (error) {
      if (!destroyed && generation === fileGeneration) fileInfo.textContent = error.message;
    }
    if (!destroyed) updateProgramControls();
  });
  programTx.addEventListener("stage", (event) => {
    if (destroyed) return;
    programState.dataset.state = event.detail.state;
    programState.textContent = event.detail.message;
    updateProgramControls();
  });
  programButton.addEventListener("click", async () => {
    if (programButton.disabled || !prepared) return;
    if (
      !confirm(
        "Replace the attached ATmega328P application with " +
          prepared.programBytes.toLocaleString() +
          " bytes and verify every page? This resets the MCU; ESP Serial2WiFi firmware is unchanged."
      )
    )
      return;
    terminal.disconnect("Disconnected for MCU programming.");
    const wasPaused = paused;
    paused = true;
    stop();
    pause.disabled = true;
    state.textContent = "Capture checks paused during MCU programming.";
    programController = new AbortController();
    try {
      await programTx.run(prepared, programController.signal);
    } catch (_) {
      /* The transaction retains a specific terminal outcome. */
    } finally {
      if (!destroyed) {
        paused = wasPaused;
        pause.disabled = false;
        draft.change(draft.state);
        await refresh();
        updateProgramControls();
        if (!paused) tick();
      }
    }
  });
  command.addEventListener("keydown", (event) => {
    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault();
      const item = histories[inputMode].move(
        event.key === "ArrowUp" ? -1 : 1,
        suffix.value + "\n" + command.value
      );
      if (item) {
        [suffix.value, command.value] = item.split("\n");
        preview();
      }
    }
  });
  function beginChange() {
    if (destroyed || changing || draft.busy || programTx.busy) return false;
    changing = true;
    terminal.disconnect();
    draft.setLocked(true);
    updateProgramControls();
    return true;
  }
  async function endChange() {
    changing = false;
    if (!destroyed) {
      draft.setLocked(false);
      await refresh();
      updateProgramControls();
      if (!raw.hidden) tick();
    }
  }
  commandForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (changing || send.disabled) return;
    let body;
    try {
      body = commandBody(command.value, suffix.value, inputMode);
    } catch (error) {
      sendState.textContent = error.message;
      return;
    }
    const live = raw.hidden;
    if (!live && !beginChange()) return;
    sending = true;
    updateSend();
    const text = command.value,
      ending = suffix.value;
    try {
      const bytes = Uint8Array.from(body.get("hex").match(/../g), (x) => parseInt(x, 16));
      if (live) {
        if (!(await terminal.compose(bytes))) throw { ambiguous: true };
      } else
        await api.request("/api/v1/serial/send", {
          method: "POST",
          body,
          signal: lifetime.signal,
          retries: 0,
          validate: (v) =>
            v?.schema === 1 &&
            Number.isInteger(v.accepted_bytes) &&
            v.accepted_bytes === body.get("hex").length / 2
        });
      if (destroyed) return;
      if (text) histories[inputMode].sent(ending + "\n" + text);
      if (command.value === text) {
        drafts[inputMode] = command.value = "";
        sendState.textContent = "Bytes queued: " + bytes.length;
      }
    } catch (error) {
      if (destroyed) return;
      sendState.textContent = error.ambiguous
        ? "ESP Serial2WiFi didn’t reply. The command may have been sent; check the device before sending it again. Your text is still here."
        : "The command wasn’t sent. Check the serial settings and try again. Your text is still here.";
    } finally {
      sending = false;
      if (!live) await endChange();
      else updateSend();
    }
  });
  clearDevice.addEventListener("click", async () => {
    if (
      !confirm(
        "Clear the device rolling capture for every browser client? Transparent TCP traffic is unaffected."
      )
    )
      return;
    if (!beginChange()) return;
    try {
      const value = await api.request("/api/v1/serial/clear", {
        method: "POST",
        body: new URLSearchParams({ action: "clear_capture" }),
        signal: lifetime.signal,
        retries: 0,
        validate: validSerial
      });
      if (destroyed) return;
      applyConfig(value);
      state.textContent = "Device capture cleared. The next capture read marks the new generation.";
    } catch (error) {
      if (destroyed) return;
      state.textContent = error.ambiguous
        ? "ESP Serial2WiFi didn’t reply. Check the capture before clearing it again."
        : "Device capture could not be cleared.";
    } finally {
      await endChange();
    }
  });
  reset.addEventListener("click", async () => {
    if (
      !config ||
      !confirm(
        "Reset the attached MCU using GPIO " +
          config.reset_pin +
          "? ESP Serial2WiFi will keep running."
      )
    )
      return;
    if (!beginChange()) return;
    try {
      const value = await api.request("/api/v1/serial/reset-mcu", {
        method: "POST",
        body: new URLSearchParams({ action: "reset_mcu" }),
        signal: lifetime.signal,
        retries: 0,
        validate: validSerial
      });
      if (destroyed) return;
      applyConfig(value);
      resetState.textContent = "Reset signal sent to the MCU.";
    } catch (error) {
      if (destroyed) return;
      resetState.textContent = error.ambiguous
        ? "ESP Serial2WiFi didn’t reply. Check whether the MCU reset before trying again."
        : "Attached-MCU reset was not accepted.";
    } finally {
      await endChange();
    }
  });
  const beforeUnload = (event) => {
    if (hasDraft() || terminal.pending || changing || programTx.busy) {
      event.preventDefault();
      event.returnValue = "";
    }
  };
  window.addEventListener("beforeunload", beforeUnload);
  updateAddress(initialStatus);
  loadInput();
  workspace();
  // Finish the small settings/capability reads before starting the larger
  // capture responses; the ESP shares its heap with the active TCP bridge.
  refresh().then(() => {
    if (!destroyed) {
      terminal.refresh();
      if (!raw.hidden) tick();
    }
  });
  return {
    refresh,
    updateStatus(s, c, report) {
      programCapabilities = c || null;
      updateProgramControls();
      updateAddress(s);
      identity.textContent = s.hostname;
      errorState.hidden = !report?.hasErrors;
      if (report) errorState.textContent = report.label + ". " + report.detail;
    },
    updateFailure() {
      if (!errorState.hidden)
        errorState.textContent =
          "Serial error readings are out of date. Refresh after reconnecting.";
    },
    canLeave: () =>
      !(
        draft.dirty ||
        draft.busy ||
        hasDraft() ||
        terminal.pending ||
        changing ||
        programTx.busy
      ) ||
      confirm(
        "Leave Serial console? You’ll lose unsaved changes. Leaving during programming can leave the MCU partly written."
      ),
    destroy() {
      destroyed = true;
      lifetime.abort();
      clearTimeout(configRetry);
      terminal.format.onclick = null;
      terminal.suspend();
      fileGeneration++;
      programController?.abort();
      prepared = null;
      file.value = "";
      stop();
      draft.destroy();
      command.value = "";
      terminal.root.removeEventListener("availability", updateSend);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("beforeunload", beforeUnload);
    }
  };
}
