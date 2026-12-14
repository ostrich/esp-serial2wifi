import { sleep } from "../support/headless_browser.mjs";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
export async function testManagementBrowser({ page, run, check, viewport, noOverflow }) {
  const fixtures = JSON.parse(
    await readFile(new URL("../support/fixtures/api-v1.json", import.meta.url))
  );
  const mock = () => {
    const real = window.fetch.bind(window);
    window.__managementOriginalFetch = real;
    const clock = (window.__managementTest.clock = {
      posts: [],
      time_source: "unsynced",
      unix_time: null,
      boot: 1
    });
    window.fetch = async (url, options = {}) => {
      const path = new URL(url, location.href).pathname,
        state = window.__managementTest;
      const response = (value, status = 200) =>
        new Response(JSON.stringify(value), {
          status,
          headers: { "Content-Type": "application/json" }
        });
      if (path === "/api/v1/status") {
        const data = await (await real(url, options)).json();
        data.serial.boot_id = clock.boot;
        data.system.browser_sync = state["/api/v1/settings"].services.browser_sync;
        data.system.time_source = clock.time_source;
        data.system.unix_time = clock.unix_time;
        return response(data);
      }
      if (path === "/api/v1/time" && options.method === "POST") {
        clock.posts.push(
          Number(new URLSearchParams(options.body).get("unix_time")) - Date.now() / 1000
        );
        if (clock.reject) return response({}, 503);
        clock.time_source = "browser";
        clock.unix_time = Date.UTC(2026, 6, 1, 16) / 1000;
        return response({ schema: 1, accepted: true });
      }
      if (path === "/api/v1/diagnostics/uart-log") {
        state.mode ||= { schema: 1, mode: "off", uart_enabled: false };
        if (options.method === "POST") {
          state.mode.mode = new URLSearchParams(options.body).get("mode");
          state.mode.uart_enabled = state.mode.mode !== "off";
        }
        return response(state.mode);
      }
      const group = path.split("/")[3],
        root = "/api/v1/" + group;
      if (group === "network" && options.method === "POST") {
        state.posts.push({ path });
        return response({}, 405);
      }
      if (path === "/api/v1/network" && state.networkMode) {
        const data = await (await real(url, options)).json();
        data.saved_mode = state.networkMode;
        data.mode = state.networkMode === "station" ? "station_ap" : "ap";
        return response(data);
      }
      if (!["settings", "integrations"].includes(group)) return real(url, options);
      const config = state[root];
      if (options.method !== "POST") return response(config);
      const values = Object.fromEntries(new URLSearchParams(options.body));
      state.posts.push({ path, values });
      if (state.reject) return response({ error: { code: "SAVE_FAILED" } }, 503);
      const key = path.split("/")[4];
      if (options.headers["X-Settings-Revision"] !== String(config.sequence))
        return response({}, 412);
      config.sequence++;
      if (key === "description") config.identity.description = values.description;
      else if (key === "clock") {
        config.services.browser_sync = values.browser_sync === "true";
        config.services.timezone_offset = Number(values.timezone_offset);
        config.services.sntp_server = values.sntp_server;
      } else if (key === "mqtt")
        for (const [k, v] of Object.entries(values)) {
          if (k === "password" || k === "password_action") continue;
          config.mqtt[k] = ["port", "timeout", "keepalive"].includes(k)
            ? Number(v)
            : ["enabled", "clean_session"].includes(k)
              ? v === "true"
              : v;
        }
      return response(config);
    };
    location.hash = "#/settings";
  };
  const source = `window.__managementTest=${JSON.stringify({ ...Object.fromEntries(["settings", "integrations"].map((k) => ["/api/v1/" + k, fixtures["/api/v1/" + k]])), posts: [], reject: false })};(${mock.toString()})();`;
  const script = await page.send("Page.addScriptToEvaluateOnNewDocument", { source });
  await page.send("Emulation.setTimezoneOverride", { timezoneId: "America/New_York" });
  await page.send("Page.reload", { ignoreCache: true });
  await page.wait("document.querySelector('#management-description')?.dataset.state==='clean'");
  await check("Section defaults are drafts until saved and can be discarded", async () => {
    await run(() => document.querySelector("#management-description [data-defaults]").click());
    await page.wait("document.querySelector('#management-description').dataset.state==='dirty'");
    assert.equal(
      await run(() => document.querySelector("#management-description-description").value),
      ""
    );
    await run(() => document.querySelector("#management-description [data-cancel]").click());
    assert.equal(
      await run(() => document.querySelector("#management-description-description").value),
      "Recovery console"
    );
    assert.equal(await run(() => window.__managementTest.posts.length), 0);
  });
  await check(
    "Configuration export, password filtering, comparison and draft-only import",
    async () => {
      await run(() => {
        const panel = document.querySelector("#configuration");
        panel.open = true;
        const create = URL.createObjectURL,
          click = HTMLAnchorElement.prototype.click;
        URL.createObjectURL = (blob) => {
          window.exported = blob;
          return create.call(URL, blob);
        };
        HTMLAnchorElement.prototype.click = () => {};
        window.restoreDownload = () => {
          URL.createObjectURL = create;
          HTMLAnchorElement.prototype.click = click;
        };
        window.__managementTest["/api/v1/integrations"].mqtt.password = "NEVER-EXPORT";
        panel.querySelector("button").click();
      });
      await page.wait("!!window.exported");
      const json = await run(async () => {
        window.restoreDownload();
        return await window.exported.text();
      });
      assert(!/password|NEVER-EXPORT|sample|sequence/i.test(json));
      const config = JSON.parse(json);
      assert.equal(config.wifi, "ap");
      assert.equal(config.sections.clock.browser_sync, true);
      assert.deepEqual(config.sections.debug, { mode: "off" });
      const fields = {
        ap: "ssid security channel hidden address",
        station: "ssid security bssid dhcp address mask gateway dns1 dns2",
        identity: "hostname mdns mdns_name",
        uart: "baud data_bits parity stop_bits",
        pins: "reset isp conn ser swap rx_pullup",
        clock: "browser_sync sntp_server timezone_offset",
        description: "description",
        syslog: "syslog_host syslog_min_heap syslog_filter syslog_show_tick syslog_show_date",
        mqtt: "enabled host port client_id username clean_session timeout keepalive",
        reporting: "enabled topic",
        slip: "enabled",
        debug: "mode",
        browser: "theme startup serial-mode raw-format send-format ending-text ending-hex"
      };
      assert.deepEqual(Object.keys(config.sections).sort(), Object.keys(fields).sort());
      for (const [key, names] of Object.entries(fields))
        assert.deepEqual(Object.keys(config.sections[key]).sort(), names.split(" ").sort(), key);
      assert.equal(config.sections.uart.baud, 115200);
      assert.equal(config.sections.station.ssid, "demo-router");
      assert.equal(config.sections.mqtt.port, 1883);
      await run(async () => {
        const data = JSON.parse(await window.exported.text());
        window.compareFile = (file = data) => {
          const input = document.querySelector("#configuration input"),
            transfer = new DataTransfer();
          transfer.items.add(new File([JSON.stringify(file)], "settings.json"));
          input.files = transfer.files;
          input.dispatchEvent(new Event("change"));
        };
        window.compareFile();
      });
      await page.wait(
        "document.querySelector('#configuration').textContent.includes('No differences')"
      );
      await run(async () => {
        const data = JSON.parse(await window.exported.text());
        delete data.sections.clock.browser_sync;
        delete data.sections.browser;
        delete data.sections.debug;
        delete data.wifi;
        data.sections.clock.timezone_offset = -5;
        window.compareFile(data);
      });
      await page.wait("!!document.querySelector('[data-review=clock]')");
      await run(() => document.querySelector("[data-review=clock]").click());
      assert.equal(
        await run(() => document.querySelector("#management-clock-browser_sync").checked),
        true
      );
      await run(async () => {
        document.querySelector("#management-clock [data-cancel]").click();
        const data = JSON.parse(await window.exported.text());
        const s = data.sections;
        data.wifi = "station";
        s.ap.hidden = true;
        s.identity.mdns = true;
        s.uart.baud = 9600;
        s.pins.reset = 4;
        s.clock.browser_sync = false;
        s.description.description = "New label";
        s.syslog.syslog_filter = 4;
        s.mqtt.port = 1884;
        s.reporting.enabled = true;
        s.slip.enabled = true;
        s.debug.mode = "on1";
        s.browser["ending-hex"] = "cr";
        window.compareFile(data);
      });
      await page.wait("document.querySelectorAll('#configuration [data-review]').length===13");
      assert.deepEqual(
        await run(() =>
          [...document.querySelectorAll("#configuration [data-review]")]
            .map((b) => b.dataset.review)
            .sort()
        ),
        Object.keys(fields).sort()
      );
      await run(() => {
        const panel = document.querySelector("#configuration");
        panel.querySelector("[data-review=clock]").closest("details").open = true;
        panel.scrollIntoView();
      });
      await page.screenshot("settings-import.png");
      await viewport(360);
      await noOverflow();
      await run(() => document.querySelector("#configuration").scrollIntoView());
      await page.screenshot("settings-import-mobile.png");
      await viewport(1440);
      await run(() => document.querySelector("[data-review=station]").click());
      await page.wait(
        "document.querySelector('#network-station')?.textContent.includes('activate this Wi-Fi mode')"
      );
      assert.equal(await run(() => document.querySelector("#network-station-panel").hidden), false);
      await run(() => (location.hash = "#/settings"));
      await page.wait("document.querySelector('#management-description')?.dataset.state==='clean'");
      await run(() => document.querySelector("[data-review=clock]").click());
      assert.equal(
        await run(() => document.querySelector("#management-clock-browser_sync").checked),
        false
      );
      await run(() => {
        document.querySelector("#management-clock [data-cancel]").click();
        document.querySelector("[data-review=browser]").click();
      });
      assert.equal(await run(() => localStorage.getItem("esp-serial2wifi-ending-hex")), "cr");
      await run(() => {
        localStorage.removeItem("esp-serial2wifi-ending-hex");
        document.querySelector("[data-review=debug]").click();
      });
      await page.wait("document.querySelector('[data-mode=on1]')?.closest('details').open");
      assert.equal(await run(() => window.__managementTest.mode.mode), "off");
      await run(() => (location.hash = "#/settings"));
      await page.wait("document.querySelector('#management-description')?.dataset.state==='clean'");
      await run(async () => {
        const data = JSON.parse(await window.exported.text());
        window.compareBad = () => window.compareFile(data);
        data.sections.description.description = "<b>New device</b>";
        data.sections.mqtt.host = "new.example";
        data.sections.clock.timezone_offset = 99;
        data.sections.mqtt.password = "rejected";
        window.compareBad();
        delete data.sections.mqtt.password;
      });
      await page.wait(
        "document.querySelector('#configuration').textContent.includes('Cannot compare')"
      );
      await run(() => window.compareBad());
      await page.wait(
        "document.querySelector('#configuration').textContent.includes('New device')"
      );
      assert.equal(await run(() => document.querySelector("#configuration b")), null);
      assert.equal(
        await run(() => document.querySelector("#management-clock [data-import]").hidden),
        true
      );
      assert.match(
        await run(() => document.querySelector("#configuration").textContent),
        /Cannot load.*whole-hour offset/
      );
      assert.equal(
        await run(() => document.querySelector("#management-description").dataset.state),
        "clean"
      );
      await run(() => document.querySelector("#configuration [data-review=description]").click());
      assert.equal(
        await run(() => document.querySelector("#management-description-description").value),
        "<b>New device</b>"
      );
      assert.equal(await run(() => window.__managementTest.posts.length), 0);
      await run(() => {
        document.querySelector("#management-description [data-cancel]").click();
        document.querySelector("#configuration [data-review=mqtt]").click();
      });
      await page.wait("document.querySelector('#management-mqtt')?.dataset.state==='dirty'");
      assert.deepEqual(
        await run(() => {
          const f = document.querySelector("#management-mqtt");
          return [
            f.elements.host.value,
            f.elements.password_action.value,
            f.elements.password.value,
            f.querySelector("[type=submit]").disabled
          ];
        }),
        ["new.example", "replace", "", true]
      );
      await run(() => {
        document.querySelector("#management-mqtt [data-cancel]").click();
        location.hash = "#/settings";
      });
      await page.wait("document.querySelector('#management-description')?.dataset.state==='clean'");
      await run(() => {
        document.querySelector("#configuration .config-review button").click();
        document.querySelector("#configuration").open = false;
      });
      assert.equal(
        await run(() => document.querySelector("#management-description [data-import]").hidden),
        true
      );
    }
  );
  await check(
    "Import keeps the saved Wi-Fi mode available as the last network action",
    async () => {
      const posts = await run(() => window.__managementTest.posts.length);
      const results = [];
      try {
        for (const mode of ["ap", "station", null]) {
          await page.evaluate(
            `(${async (mode) => {
              const data = JSON.parse(await window.exported.text());
              window.__managementTest.networkMode = mode ?? "ap";
              if (mode) data.wifi = mode;
              else delete data.wifi;
              if (mode === "station") data.sections.ap.hidden = true;
              else data.sections.station.ssid = "updated-router";
              window.compareFile(data);
            }})(${JSON.stringify(mode)})`
          );
          const changed = mode === "station" ? "ap" : "station";
          await page.wait(`!!document.querySelector('#configuration [data-review=${changed}]')`);
          results.push(
            await run(() =>
              [...document.querySelectorAll("#configuration [data-review]")].map(
                (b) => b.dataset.review
              )
            )
          );
        }
        assert.deepEqual(results, [["station", "ap"], ["ap", "station"], ["station"]]);
        assert.equal(await run(() => window.__managementTest.posts.length), posts);
      } finally {
        await run(() => {
          delete window.__managementTest.networkMode;
          document.querySelector("#configuration .config-review button").click();
        });
      }
    }
  );
  await check("Declining GPIO routing and navigation preserves the editor", async () => {
    await run(() => {
      window.originalConfirm = window.confirm;
      window.confirm = () => false;
      const f = document.querySelector("#management-pins");
      f.closest("details")?.setAttribute("open", "");
      f.elements.rx_pullup.click();
      f.requestSubmit();
    });
    await page.wait(
      "document.querySelector('#management-pins [role=status]').textContent.includes('cancelled')"
    );
    const before = await run(() => {
      const f = document.querySelector("#management-pins");
      f.elements.rx_pullup.focus();
      location.hash = "#/dashboard";
      return document.querySelector("main").scrollTop;
    });
    await page.wait("location.hash==='#/settings'");
    assert.equal(await run(() => document.querySelector("main").scrollTop), before);
    assert.equal(await run(() => document.activeElement.name), "rx_pullup");
    await run(() => {
      window.confirm = window.originalConfirm;
      document.querySelector("#management-pins [data-cancel]").click();
    });
  });
  await check("Settings: grouped save/readback and GPIO conflicts", async () => {
    await run(() => {
      const f = document.querySelector("#management-description");
      f.elements.description.value = "Updated recovery console";
      f.dispatchEvent(new Event("input"));
      window.__managementTest["/api/v1/settings"].identity.hostname = "network-changed";
      f.requestSubmit();
    });
    await page.wait("document.querySelector('#management-description')?.dataset.state==='saved'");
    assert.equal(await run(() => window.__managementTest.posts.length), 1);
    assert.deepEqual(await run(() => window.__managementTest.posts[0].values), {
      description: "Updated recovery console"
    });
    assert.equal(
      await run(() => window.__managementTest["/api/v1/settings"].identity.hostname),
      "network-changed"
    );
    assert.equal(await run(() => document.querySelector("#management-description-hostname")), null);
    assert.equal(await run(() => document.querySelector("#management-discovery")), null);
    assert.equal(
      await run(() =>
        document.querySelector("#management-description").parentElement.querySelector("a")
      ),
      null
    );
    await run(() => {
      const f = document.querySelector("#management-pins");
      f.elements.reset.value = "1";
      f.dispatchEvent(new Event("input"));
    });
    assert.equal(
      await run(() => document.querySelector("#management-pins [type=submit]").disabled),
      true
    );
    assert.equal(
      await run(() =>
        document.querySelector("#management-pins-reset").getAttribute("aria-invalid")
      ),
      "true"
    );
    await run(() => document.querySelector("#management-pins [data-cancel]").click());
    await page.screenshot("settings.png");
  });
  await check("Another session's save preserves both its value and the local draft", async () => {
    await run(() => {
      const f = document.querySelector("#management-description");
      f.elements.description.value = "My draft";
      f.dispatchEvent(new Event("input"));
      const settings = window.__managementTest["/api/v1/settings"];
      settings.identity.description = "Newer setting";
      settings.sequence++;
      f.requestSubmit();
    });
    await page.wait(
      "document.querySelector('#management-description').textContent.includes('Settings changed on the device')"
    );
    assert.deepEqual(
      await run(() => {
        const f = document.querySelector("#management-description");
        const result = [
          f.elements.description.value,
          window.__managementTest["/api/v1/settings"].identity.description
        ];
        f.querySelector("[data-cancel]").click();
        return result;
      }),
      ["My draft", "Newer setting"]
    );
  });
  await check(
    "Integrations: clear feature groups, collapsed setup, and separate authentication/options",
    async () => {
      await run(() => (location.hash = "#/integrations"));
      await page.wait("document.querySelector('#management-mqtt')?.dataset.state==='clean'");
      assert.deepEqual(
        await run(() =>
          [...document.querySelectorAll("#management-forms h2")].map((n) => n.textContent)
        ),
        ["MQTT broker", "Publish device status", "Microcontroller integration"]
      );
      assert.equal(
        await run(() => document.querySelector("#integration-mqtt-settings").open),
        false
      );
      assert.equal(
        await run(() => document.querySelector("#integration-reporting-settings").open),
        false
      );
      assert.equal(
        await run(() => document.querySelector("#integration-slip-settings").open),
        false
      );
      assert.equal(
        await run(() => document.querySelector("#integration-slip-settings summary").textContent),
        "Serial command protocol"
      );
      assert(
        (await run(() => document.querySelector("#integration-slip").textContent)).includes(
          "Leave this off for ordinary serial devices."
        )
      );

      assert.equal(await run(() => document.querySelector("#management-load").textContent), "");
      assert.equal(
        await run(() => document.querySelector("#integration-mqtt .section-heading").textContent),
        "MQTT brokerOff"
      );
      assert.equal(
        await run(() =>
          document
            .querySelector("#integration-reporting-settings")
            .textContent.includes("Example status message")
        ),
        true
      );
      assert.equal(await run(() => document.querySelector("#management-state").textContent), "Off");
      const count = await run(() => window.__managementTest.posts.length);
      await run(() => {
        document.querySelector("#integration-mqtt-settings").open = true;
      });
      assert.equal(await run(() => window.__managementTest.posts.length), count);
      const panels = await run(() =>
        [...document.querySelectorAll("#management-mqtt .management-options summary")].map(
          (n) => n.textContent
        )
      );
      assert.deepEqual(panels, ["Authentication", "Connection options"]);
      await run(() => {
        const f = document.querySelector("#management-mqtt");
        f.elements.timeout.value = "0";
        f.dispatchEvent(new Event("input"));
      });
      assert.equal(
        await run(() => document.querySelector("#management-mqtt-timeout").closest("details").open),
        true
      );
      assert.equal(
        await run(() =>
          document.querySelector("#management-mqtt-timeout").getAttribute("aria-invalid")
        ),
        "true"
      );
      await run(() => document.querySelector("#management-mqtt [data-cancel]").click());
    }
  );
  await check("Integrations: secret drafts survive failed save, success clears them", async () => {
    await run(() => (location.hash = "#/integrations"));
    await page.wait("document.querySelector('#management-mqtt')?.dataset.state==='clean'");
    await run(() => {
      document.querySelector("#integration-mqtt-settings").open = true;
      document.querySelector("#management-mqtt-password").closest("details").open = true;
    });
    assert.equal(await run(() => document.querySelector("#management-mqtt-password").value), "");
    await run(() => {
      window.__managementTest.reject = true;
      const f = document.querySelector("#management-mqtt");
      f.elements.password_action.value = "replace";
      f.elements.password.value = "DUMMY-TEST-SECRET";
      f.dispatchEvent(new Event("input"));
      f.requestSubmit();
    });
    await page.wait(
      "document.querySelector('#management-mqtt')?.dataset.state==='dirty' && document.querySelector('#management-mqtt [role=status]').textContent.includes('couldn’t confirm the save')"
    );
    assert.equal(
      await run(() => document.querySelector("#management-mqtt-password").value),
      "DUMMY-TEST-SECRET"
    );
    assert.equal(await run(() => window.__managementTest.posts.length), 3);
    await run(() => {
      window.__managementTest.reject = false;
      document.querySelector("#management-mqtt").requestSubmit();
    });
    await page.wait("document.querySelector('#management-mqtt')?.dataset.state==='saved'");
    assert.equal(await run(() => document.querySelector("#management-mqtt-password").value), "");
    assert.equal(await run(() => window.__managementTest.posts.length), 4);
    await page.screenshot("integrations.png");
  });
  await check(
    "Integrations: unavailable MQTT leaves MCU setup usable without empty broker forms",
    async () => {
      await run(() => {
        window.__managementSavedMqtt = window.__managementTest["/api/v1/integrations"].mqtt;
        window.__managementTest["/api/v1/integrations"].mqtt = null;
        document.querySelector("#management-reload").click();
      });
      await page.wait(
        "!document.querySelector('#management-mqtt') && document.querySelector('#management-slip')?.dataset.state==='clean'"
      );
      assert(
        (await run(() => document.querySelector("#management-forms").textContent)).includes(
          "aren’t included"
        )
      );
      assert.equal(await run(() => document.querySelector("#management-reporting")), null);
      await run(() => {
        window.__managementTest["/api/v1/integrations"].mqtt = window.__managementSavedMqtt;
        delete window.__managementSavedMqtt;
        document.querySelector("#management-reload").click();
      });
      await page.wait("document.querySelector('#management-mqtt')?.dataset.state==='clean'");
    }
  );
  await check("Diagnostics: bounded log deduplication and allowlisted export", async () => {
    await run(() => (location.hash = "#/diagnostics"));
    await page.wait(
      "document.querySelector('#diagnostics-log')?.textContent.includes('Device ready.')"
    );
    await page.wait("!document.querySelector('#diagnostics-export').disabled");
    assert.deepEqual(
      await run(() =>
        [...document.querySelectorAll("#diagnostics-health dt")].map((e) => e.textContent)
      ),
      ["Wi-Fi", "Serial bridge", "Serial errors", "Uptime", "Free memory", "Device time"]
    );
    assert.equal(await run(() => document.querySelector(".health-advice").textContent), "");
    assert.equal(
      await run(() => document.querySelector("#diagnostics-serial-health").textContent),
      ""
    );
    assert.match(
      await run(() => document.querySelector("#diagnostics-health").textContent),
      /None since restart/
    );
    const before = await run(() => document.querySelector("#diagnostics-log").textContent);
    await run(() => document.querySelector("#refresh").click());
    await page.wait("!document.querySelector('#refresh').disabled");
    assert.equal(await run(() => document.querySelector("#diagnostics-log").textContent), before);
    const filtered = await run(() => {
      const input = document.querySelector("#diagnostics-log-actions input");
      const log = document.querySelector("#diagnostics-log");
      input.value = "nonexistent message";
      input.dispatchEvent(new Event("input"));
      const empty = log.textContent;
      input.value = "";
      input.dispatchEvent(new Event("input"));
      return [empty, log.textContent];
    });
    assert.deepEqual(filtered, ["", before]);
    const data = await page.evaluate(
      `(async()=>{const m=await import('/__test/management.js');return m.redactedDiagnostics(${JSON.stringify(fixtures["/api/v1/status"])},${JSON.stringify(fixtures["/api/v1/capabilities"])});})()`
    );
    assert.equal("hostname" in data, false);
    assert.equal("ssid" in data.wifi, false);
    assert.equal("description" in data, false);
    await page.wait(
      "document.querySelector('[data-mode=off]')?.getAttribute('aria-pressed')==='true'"
    );
    await run(() => {
      window.confirm = () => true;
      document.querySelector("[data-mode=on1]").click();
    });
    await page.wait(
      "document.querySelector('[data-mode=on1]')?.getAttribute('aria-pressed')==='true'"
    );
    await run(() => {
      document.querySelector("#diagnostics-export").closest("details").open = true;
      document.querySelector("#diagnostics-export").scrollIntoView({ block: "center" });
    });
    await page.screenshot("diagnostics.png");
  });
  await check(
    "Clock sends UTC once per boot and displays browser-local time across DST",
    async () => {
      const reading = "document.querySelector('#device-clock dd').textContent";
      await page.wait(reading + ".includes('Browser sync')");
      const posts = await run(() => window.__managementTest.clock.posts);
      assert.equal(posts.length, 1);
      assert(Math.abs(posts[0]) < 5);
      assert.match(await page.evaluate(reading), /12:00/);
      await run(() => {
        Object.assign(window.__managementTest.clock, {
          boot: 2,
          time_source: "sntp",
          unix_time: Date.UTC(2026, 0, 1, 16) / 1000
        });
        document.querySelector("#refresh").click();
      });
      await page.wait(reading + ".includes('SNTP')");
      assert.match(await page.evaluate(reading), /11:00/);
      assert.equal(await run(() => window.__managementTest.clock.posts.length), 1);
      await run(() => {
        Object.assign(window.__managementTest.clock, {
          boot: 3,
          time_source: "unsynced",
          unix_time: null,
          reject: true
        });
        document.querySelector("#refresh").click();
      });
      await page.wait("window.__managementTest.clock.posts.length===2");
      assert.equal(await page.evaluate(reading), "Not synchronized");
    }
  );
  await check("Disabled browser time suppresses synchronization after a restart", async () => {
    await run(() => (location.hash = "#/settings"));
    await page.wait("document.querySelector('#management-clock')?.dataset.state==='clean'");
    await run(() => {
      const form = document.querySelector("#management-clock");
      form.elements.browser_sync.click();
      form.requestSubmit();
    });
    await page.wait("document.querySelector('#management-clock').dataset.state==='saved'");
    await run(() => {
      window.__managementTest.clock.boot++;
      document.querySelector("#refresh").click();
    });
    await page.wait("!document.querySelector('#refresh').disabled");
    assert.equal(await run(() => window.__managementTest.clock.posts.length), 2);
  });
  await page.send("Emulation.setTimezoneOverride", { timezoneId: "" });
  await page.send("Page.removeScriptToEvaluateOnNewDocument", { identifier: script.identifier });
  await page.send("Page.reload", { ignoreCache: true });
  await page.wait("document.body?.dataset.ready==='true'");
}

export async function testManagementRecovery({
  page,
  run,
  check,
  fresh,
  hold,
  release,
  count,
  stage
}) {
  await fresh("diagnostics");
  await page.wait("document.querySelector('[data-mode=off]')?.disabled===false");
  await check("Debug UART refresh excludes writes and keeps controller ownership", async () => {
    const key = "GET /api/v1/diagnostics/uart-log";
    await hold(key);
    await run(() => document.querySelector("#refresh").click());
    await page.wait("!!t.pending['GET /api/v1/diagnostics/uart-log']");
    assert.equal(
      await run(() => [...document.querySelectorAll("[data-mode]")].every((b) => b.disabled)),
      true
    );
    await run(() => document.querySelector("[data-mode=on0]").dispatchEvent(new Event("click")));
    assert.equal(await count("POST /api/v1/diagnostics/uart-log"), 0);
    await release(key);
    await page.wait("!document.querySelector('[data-mode=off]').disabled");
    await run(() => document.querySelector("[data-mode=on0]").click());
    await page.wait(
      "document.querySelector('[data-mode=on0]').getAttribute('aria-pressed')==='true'"
    );
    assert.equal(await count("POST /api/v1/diagnostics/uart-log"), 1);
  });
  await check("Repeated debug-log refreshes retain one timer chain", async () => {
    for (let i = 0; i < 3; i++) {
      await run(() => document.querySelector("#refresh").click());
      await sleep(60);
    }
    const before = await run(() => t.logReads);
    await sleep(1800);
    assert.equal((await run(() => t.logReads)) - before, 1);
  });
  await fresh("settings");
  await page.wait("document.querySelector('#management-description')?.dataset.state==='clean'");
  await check("Settings shows a pending identity restart after reload", async () => {
    await run(() => {
      t.data["/api/v1/settings"].restart_required = true;
      document.querySelector("#management-reload").click();
    });
    await page.wait(
      "document.querySelector('#view').textContent.includes('Restart required to apply')"
    );
  });
  await check(
    "Lost restart reply reconciles from a new boot ID at unchanged uptime without a second POST",
    async () => {
      await run(() => {
        t.dropRestart = true;
        [...document.querySelectorAll("button")]
          .find((b) => b.textContent === "Restart ESP Serial2WiFi")
          .click();
      });
      await page.wait("document.querySelector('#view').textContent.includes('Checking whether')");
      await run(() => document.querySelector("#refresh").click());
      await page.wait(
        "document.querySelector('#view').textContent.includes('restarted and is responding')"
      );
      assert.equal(await count("POST /api/v1/settings/restart"), 1);
      assert.equal(
        await run(
          () =>
            [...document.querySelectorAll("button")].find(
              (b) => b.textContent === "Restart ESP Serial2WiFi"
            ).disabled
        ),
        false
      );
    }
  );
}

export async function testManagementReload({ page, run, check, base }) {
  await page.send("Page.navigate", { url: base + "/index.html#/settings" });
  await page.wait("document.querySelector('#management-description')?.dataset.state==='clean'");
  await check(
    "Forced Settings reload locks edits and submissions until the read completes",
    async () => {
      await run(() => {
        window.delaySettings = true;
        document.querySelector("#management-reload").click();
      });
      await page.wait("typeof window.releaseSettings==='function'");
      assert.equal(
        await run(() => document.querySelector("#management-description-description").disabled),
        true
      );
      await run(() => {
        const f = document.querySelector("#management-description");
        f.elements.description.value = "PROGRAMMATIC-PROBE";
        f.requestSubmit();
      });
      assert.equal(await run(() => window.reviewPosts), 0);
      await run(() => {
        window.delaySettings = false;
        window.releaseSettings();
      });
      await page.wait("!document.querySelector('#management-description-description').disabled");
      assert.notEqual(
        await run(() => document.querySelector("#management-description-description").value),
        "PROGRAMMATIC-PROBE"
      );
    }
  );
}
