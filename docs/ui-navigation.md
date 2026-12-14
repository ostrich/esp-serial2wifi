# UI navigation for development

Verified 2026-12-13 with Chrome for Testing 151.0.7922.34 in an isolated headless
profile. Tested widths: 360/768/1440 px; fractional DPI and 200% text are covered
by the layout suite.

Use isolated loopback fixtures, not an attached device, for routine UI testing.
Run `make ui`, then `.venv/bin/python tests/support/fixture_server.py --port 8765 --assets build/web`.
Prefer the automated test commands in
[development guide](development.md#test-and-develop-the-ui), which create their own server/profile and close them.

## Start → device overview

Open the fixture origin's `/index.html#/dashboard` to override startup preferences. Identify the page by the
`recovery-demo · Device overview` title, `Main navigation` landmark and
`Refresh status` button. Readiness is `body[data-ready=true]` and the connection
status showing the synthetic device `recovery-demo`. An empty description is blank.
`/` redirects to `/index.html`.

Expand **Browser preferences** to find **Open on startup**. A direct route
still opens the requested screen regardless of the saved preference.

## Overview → a settings screen

Use the navigation's named link, or the Menu button on narrow screens. Hash routes
are `#/network`, `#/serial`, `#/integrations`, `#/diagnostics`, `#/settings`,
`#/firmware` and `#/pages`. Check the current-page navigation link and the relevant
form's loaded state before interacting. A dirty-form departure may ask to discard
changes; do not bypass that as a default route.

## Device settings → export and import

Verified 2026-12-14 in headless Chromium at 1440 × 900 and 360 × 900,
device scale factor 1. See `tests/web/test_management_browser.mjs`.

Open `#/settings` and wait for `#management-description[data-state=clean]`.
Expand **Export & import settings**. **Download JSON** exports the saved
settings. For import, choose **Choose JSON file**. The fixture supplies the
file to `#configuration input[type=file]` directly. Wait for the filename
and comparison or an error in `#configuration`. Expand a changed section and
choose **Load into form**. Check the draft in the target form. **Review in
Diagnostics** opens debug UART output without changing it. **Apply browser
preferences** writes local preferences immediately. **Discard changes**
restores saved form values. Return to Device settings and choose **Close
file** to remove the comparison.
For a defaults preview, choose **Restore defaults** in a loaded section, then
discard the draft. These routes need no Save action.

## Serial console → terminal

Open `#/serial`, wait for UART settings to load, and let the terminal restore
recent output before live input becomes available. Entering the screen and
resizing the browser terminal send no serial commands. In **Terminal options**,
check **Terminal size** and the applied column and row counts. **Fit available
width** follows the window at 24 rows. **Custom** reveals the numeric fields
and **Apply terminal size**. **Font size** offers Standard and Small.
**Unix shell compatibility** is collapsed by default. Choose **Expand** above
the terminal and **Exit expanded** to return to the options.
**Command entry** reveals the command field and send format selector. **Live typing**
returns focus to the live terminal. The top **Text** and **Hex** buttons open
raw capture. Return with **Terminal**. The live stream and interrupted sends
use the serial browser suite’s simulated device. Unix-shell commands are optional
and must be explicitly sent. Do not use the live screen to test on a real device
without checking its attached target and other terminal owners.

## Diagnostics and installed files

In **Diagnostics**, wait for **Device health** readings and fixture text in the
**Device log** directly below. Use **Filter messages** and clear the search
field to restore the view. Expand **Export diagnostics** below the log to find
**Download report**. **Debug UART output** has its own disclosure.

For **Device time**, check the final health reading above the log. Opening
the interface can set the ESP clock in RAM automatically. The management
fixture tests browser sync, SNTP and a rejected sync after a simulated restart
in Chromium with America/New_York time (verified 2026-12-14).

In the updates fixture, open **Custom web pages**.
Wait for the Installed files list or its empty state. **Show more files**
appends the next batch. **Reload device information** returns to the first
batch. These checks require no upload, deletion or device restart.

## Firmware → activation

Open **Firmware** in the updates fixture and wait for **Running firmware**
to show a version. A supported device names the file for its update slot.
**Activate and verify** appears only after the fixture accepts the upload.
Use the simulated upload in tests/web/test_updates_browser.mjs for this route.
USB-only devices provide **Serial recovery** instead.

## Recovery and readiness

Use semantic roles, labels and IDs; reacquire controls after navigation/reload.
A `Retry connection` control returns a failed fixture workflow to a usable state.
The fixture control API can reset synthetic scenarios. Automated suites use
bounded waits, screenshots on meaningful states and a fresh profile each run.
No fixed desktop coordinates or signed-in browser handles are required.

These routes are inherited from the locally validated UI. The browser/layout
suites verify the current source at 360/768/1440 px, fractional DPI and enlarged
text. Reaching a screen does not establish API writes or hardware behavior;
assertions and test results are separate from this navigation record.
