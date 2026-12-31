#!/usr/bin/env python3
"""End-to-end Firefox verification for AgentSnap.

This intentionally exercises the real extension: installation, popup project creation,
content-script capture, screenshot saving, and exported zip contents. It uses a temporary
Firefox profile and removes the temporary extension when the browser closes.
"""

from __future__ import annotations

import functools
import json
import os
import re
import shutil
import socket
import subprocess
import tempfile
import threading
import time
import uuid
import zipfile
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from selenium import webdriver
from selenium.common.exceptions import StaleElementReferenceException, TimeoutException, WebDriverException
from selenium.webdriver.common.by import By
from selenium.webdriver.common.keys import Keys
from selenium.webdriver.firefox.service import Service
from selenium.webdriver.support import expected_conditions as EC
from selenium.webdriver.support.ui import WebDriverWait

ROOT = Path(__file__).resolve().parents[1]
ARTIFACTS = ROOT / "test-artifacts"
EXTENSION_ID = "agentsnap@phypso.com"
EXTENSION_FILES = ("manifest.json", "background", "popup", "options", "content", "shared", "icons")
# The ports the extension searches when pairing. The first one comes last, so the fallback is covered.
BRIDGE_PORTS = (38123, 27183, 47821)
PROJECT_NAME = "selenium-test-project"
ELEMENT_NOTE = "The submit button text is clipped in this test."
REGION_NOTE = "This dragged region contains overlapping test content."


def create_extension_xpi(destination: Path) -> Path:
    xpi_path = destination / "agentsnap-test.xpi"
    with zipfile.ZipFile(xpi_path, "w", zipfile.ZIP_DEFLATED) as archive:
        for relative in EXTENSION_FILES:
            source = ROOT / relative
            if source.is_file():
                archive.write(source, relative)
                continue
            for file_path in sorted(source.rglob("*")):
                if file_path.is_file():
                    archive.write(file_path, file_path.relative_to(ROOT).as_posix())
    return xpi_path


def start_test_server() -> tuple[ThreadingHTTPServer, str]:
    class QuietHandler(SimpleHTTPRequestHandler):
        def log_message(self, format, *args):  # noqa: A002 - stdlib signature
            return

    handler = functools.partial(QuietHandler, directory=str(ROOT))
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    url = f"http://127.0.0.1:{server.server_port}/tests/fixtures/test-page.html"
    return server, url


def free_bridge_port() -> int:
    """A running agentsnap-mcp may already hold one of them."""
    for port in BRIDGE_PORTS:
        with socket.socket() as probe:
            try:
                probe.bind(("127.0.0.1", port))
            except OSError:
                continue
        return port
    raise RuntimeError(f"None of the bridge ports {BRIDGE_PORTS} is free")


def start_agent_bridge(temp_dir: Path) -> tuple[subprocess.Popen, Path, dict]:
    inbox_dir = temp_dir / "agent-inbox"
    inbox_dir.mkdir()
    env = os.environ.copy()
    env["AGENTSNAP_INBOX_DIR"] = str(inbox_dir)
    process = subprocess.Popen(
        ["node", str(ROOT / "agent" / "src" / "cli.js"), "bridge", "start", "--port", str(free_bridge_port()), "--json"],
        cwd=ROOT,
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    connection_path = inbox_dir / "connection.json"
    deadline = time.time() + 10
    while time.time() < deadline:
        if connection_path.exists():
            try:
                return process, inbox_dir, json.loads(connection_path.read_text(encoding="utf-8"))
            except json.JSONDecodeError:
                pass
        if process.poll() is not None:
            stdout, stderr = process.communicate(timeout=1)
            raise RuntimeError(f"Agent bridge exited early: {stdout}\n{stderr}")
        time.sleep(0.2)
    process.terminate()
    raise TimeoutError("Agent bridge did not write connection.json")


def stop_agent_bridge(process: subprocess.Popen):
    if process.poll() is not None:
        return
    process.terminate()
    try:
        process.wait(timeout=5)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait(timeout=5)


def wait_for_text(driver, locator, expected: str, timeout: float = 10):
    WebDriverWait(driver, timeout).until(
        lambda current: expected in current.find_element(*locator).text
    )


def wait_for_download(download_dir: Path, timeout: float = 20) -> Path:
    deadline = time.time() + timeout
    while time.time() < deadline:
        complete = sorted(download_dir.glob("*.zip"))
        partial = list(download_dir.glob("*.part"))
        # Firefox creates an empty file under the final name before the data lands.
        if complete and not partial and zipfile.is_zipfile(complete[-1]):
            return complete[-1]
        time.sleep(0.25)
    raise TimeoutError(f"No completed zip download appeared in {download_dir}")


def extension_uuid_from_profile(driver, extension_id: str) -> str | None:
    profile = driver.capabilities.get("moz:profile")
    if not profile:
        return None
    prefs_path = Path(profile) / "prefs.js"
    if not prefs_path.exists():
        return None
    prefs_text = None
    for _attempt in range(20):
        try:
            prefs_text = prefs_path.read_text(encoding="utf-8", errors="ignore")
            break
        except PermissionError:
            time.sleep(0.25)
    if prefs_text is None:
        return None
    match = re.search(
        r'user_pref\("extensions\.webextensions\.uuids", "(.*)"\);',
        prefs_text,
    )
    if not match:
        return None
    try:
        encoded = json.loads(f'"{match.group(1)}"')
        mapping = json.loads(encoded)
        return mapping.get(extension_id)
    except (json.JSONDecodeError, TypeError):
        return None


def open_popup(driver, popup_url: str):
    driver.switch_to.new_window("tab")
    handle = driver.current_window_handle
    driver.get(popup_url)
    WebDriverWait(driver, 10).until(
        EC.presence_of_element_located((By.ID, "project-name"))
    )
    return handle


def valid_handle(driver, handle: str) -> bool:
    return handle in driver.window_handles


def switch_to_test_tab(driver, test_handle: str):
    time.sleep(0.4)
    driver.switch_to.window(test_handle)


def fill_and_save_capture(driver, note: str, screenshot_path: Path):
    wait = WebDriverWait(driver, 10)
    textarea = wait.until(
        EC.visibility_of_element_located((By.CSS_SELECTOR, ".agentsnap-textarea"))
    )
    textarea.send_keys(note)
    driver.save_screenshot(str(screenshot_path))
    driver.find_element(By.CSS_SELECTOR, ".agentsnap-button-primary").click()
    wait.until(
        lambda current: not current.find_elements(By.CSS_SELECTOR, ".agentsnap-note-panel")
    )
    time.sleep(0.5)


def drag_note_panel_and_verify(driver):
    result = driver.execute_script(
        """
        const panel = document.querySelector('.agentsnap-note-panel');
        const header = document.querySelector('.agentsnap-note-header');
        const before = panel.getBoundingClientRect().x;
        const rect = header.getBoundingClientRect();
        const startX = rect.left + 20;
        const startY = rect.top + 8;
        const endX = startX - 130;
        const endY = startY + 10;
        function fire(target, type, x, y) {
          target.dispatchEvent(new PointerEvent(type, {
            bubbles: true,
            cancelable: true,
            button: 0,
            buttons: type === 'pointerup' ? 0 : 1,
            clientX: x,
            clientY: y,
            pointerId: 8,
            pointerType: 'mouse'
          }));
        }
        fire(header, 'pointerdown', startX, startY);
        fire(document, 'pointermove', endX, endY);
        fire(document, 'pointerup', endX, endY);
        return { before, after: panel.getBoundingClientRect().x };
        """
    )
    assert result["after"] < result["before"] - 50, f"Note panel did not move: {result}"


def edit_first_entry_note(driver, note: str):
    wait = WebDriverWait(driver, 10)
    wait.until(EC.element_to_be_clickable((By.CSS_SELECTOR, ".entry-edit"))).click()
    textarea = wait.until(EC.visibility_of_element_located((By.CSS_SELECTOR, ".entry-editor-textarea")))
    textarea.clear()
    textarea.send_keys(note)
    driver.save_screenshot(str(ARTIFACTS / "popup-edit-issue.png"))
    driver.find_element(By.CSS_SELECTOR, ".entry-editor-actions .button-primary").click()
    wait.until(lambda current: not current.find_elements(By.CSS_SELECTOR, ".entry-editor-textarea"))


def start_append_capture_for_first_entry(driver):
    wait = WebDriverWait(driver, 10)
    wait.until(EC.element_to_be_clickable((By.CSS_SELECTOR, ".entry-edit"))).click()
    wait.until(EC.visibility_of_element_located((By.CSS_SELECTOR, ".entry-editor-textarea")))
    wait.until(EC.element_to_be_clickable((By.CSS_SELECTOR, "[data-add='element']"))).click()
    # The popup runs in its own tab here, so it asks which page to capture.
    wait.until(EC.element_to_be_clickable((By.ID, "capture-issue-page"))).click()


def delete_newest_entry_and_wait(driver, count: int):
    wait = WebDriverWait(driver, 10)
    wait.until(EC.element_to_be_clickable((By.CSS_SELECTOR, ".entry-edit"))).click()
    wait.until(EC.element_to_be_clickable((By.CSS_SELECTOR, ".entry-delete"))).click()
    time.sleep(0.15)
    driver.find_element(By.CSS_SELECTOR, ".entry-delete").click()
    wait_for_text(driver, (By.ID, "entry-count"), str(count), 10)


def refresh_popup_and_wait_for_count(driver, popup_url: str, popup_handle: str, count: int):
    driver.switch_to.window(popup_handle)
    driver.get(popup_url)
    WebDriverWait(driver, 10).until(
        EC.presence_of_element_located((By.ID, "entry-count"))
    )
    wait_for_text(driver, (By.ID, "entry-count"), str(count), 10)


def dispatch_region_drag(driver, start: tuple[int, int], end: tuple[int, int]):
    driver.execute_script(
        """
        const [startX, startY, endX, endY] = arguments;
        function targetAt(x, y) {
          return document.elementFromPoint(x, y) || document.documentElement;
        }
        function fire(type, x, y, buttons) {
          const event = new MouseEvent(type, {
            bubbles: true,
            cancelable: true,
            view: window,
            clientX: x,
            clientY: y,
            button: 0,
            buttons
          });
          targetAt(x, y).dispatchEvent(event);
        }
        fire('mousedown', startX, startY, 1);
        fire('mousemove', Math.round((startX + endX) / 2), Math.round((startY + endY) / 2), 1);
        fire('mousemove', endX, endY, 1);
        fire('mouseup', endX, endY, 0);
        """,
        start[0],
        start[1],
        end[0],
        end[1],
    )


def click_dock_button(driver, action: str):
    wait = WebDriverWait(driver, 10)
    wait.until(
        EC.visibility_of_element_located((By.CSS_SELECTOR, ".agentsnap-dock"))
    )
    button = driver.find_element(By.CSS_SELECTOR, f"[data-dock-action='{action}']")
    driver.execute_script(
        "arguments[0].dispatchEvent(new MouseEvent('mouseenter', { bubbles: false, cancelable: true }));",
        button,
    )
    time.sleep(0.15)
    bounds = driver.execute_script(
        """
        const rect = document.querySelector('.agentsnap-dock-tooltip').getBoundingClientRect();
        return {
          left: rect.left,
          right: rect.right,
          top: rect.top,
          bottom: rect.bottom,
          viewportWidth: window.innerWidth,
          viewportHeight: window.innerHeight
        };
        """
    )
    assert bounds["left"] >= 0, f"Dock tooltip overflows left edge: {bounds}"
    assert bounds["right"] <= bounds["viewportWidth"], f"Dock tooltip overflows right edge: {bounds}"
    assert bounds["top"] >= 0, f"Dock tooltip overflows top edge: {bounds}"
    assert bounds["bottom"] <= bounds["viewportHeight"], f"Dock tooltip overflows bottom edge: {bounds}"
    driver.save_screenshot(str(ARTIFACTS / f"dock-tooltip-{action}.png"))
    driver.execute_script(
        "arguments[0].dispatchEvent(new MouseEvent('mouseleave', { bubbles: false, cancelable: true }));",
        button,
    )
    driver.save_screenshot(str(ARTIFACTS / f"dock-before-{action}.png"))
    button.click()


def move_dock_and_verify(driver, test_url: str):
    before = driver.execute_script(
        "return document.querySelector('.agentsnap-dock').getBoundingClientRect().x"
    )
    after = driver.execute_script(
        """
        const dock = document.querySelector('.agentsnap-dock');
        const grip = document.querySelector('.agentsnap-dock-grip');
        const rect = grip.getBoundingClientRect();
        const startX = rect.left + 8;
        const startY = rect.top + 8;
        const endX = 24;
        const endY = Math.max(24, startY - 35);
        function fire(target, type, x, y) {
          target.dispatchEvent(new PointerEvent(type, {
            bubbles: true,
            cancelable: true,
            button: 0,
            buttons: type === 'pointerup' ? 0 : 1,
            clientX: x,
            clientY: y,
            pointerId: 7,
            pointerType: 'mouse'
          }));
        }
        fire(grip, 'pointerdown', startX, startY);
        fire(document, 'pointermove', endX, endY);
        fire(document, 'pointerup', endX, endY);
        return dock.getBoundingClientRect().x;
        """
    )
    assert after < before - 100, f"Dock did not move enough: before={before}, after={after}"
    time.sleep(0.5)
    driver.get(test_url)
    WebDriverWait(driver, 10).until(
        EC.visibility_of_element_located((By.CSS_SELECTOR, ".agentsnap-dock"))
    )
    persisted = driver.execute_script(
        "return document.querySelector('.agentsnap-dock').getBoundingClientRect().x"
    )
    assert abs(persisted - after) < 3, f"Dock position was not persisted: after={after}, persisted={persisted}"
    driver.save_screenshot(str(ARTIFACTS / "dock-moved-persisted.png"))


def seed_and_clear_bulk_entries(driver, popup_url: str):
    result = driver.execute_async_script(
        """
        const done = arguments[arguments.length - 1];
        (async () => {
          const ids = [];
          let projectId = null;
          for (let index = 0; index < 10; index += 1) {
            const response = await browser.runtime.sendMessage({
              type: 'agentsnap:save-capture',
              payload: {
                note: `Bulk pagination issue ${index + 1}`,
                captures: [{
                  type: 'region',
                  url: 'http://127.0.0.1/bulk-test',
                  pageTitle: 'Bulk test',
                  capturedAt: new Date().toISOString(),
                  rect: { x: 1, y: 1, width: 20, height: 20 },
                  viewport: { width: 1280, height: 800, scrollX: 0, scrollY: 0, devicePixelRatio: 1 },
                  element: null,
                  screenshotDataUrl: null,
                  screenshotError: null
                }]
              }
            });
            if (!response || !response.ok) throw new Error(response && response.error ? response.error : 'bulk save failed');
            ids.push(response.entry.id);
            projectId = response.project.id;
          }
          return { ids, projectId };
        })().then(done, (error) => done({ error: error.message || String(error) }));
        """
    )
    assert not result.get("error"), result["error"]
    driver.get(popup_url)
    wait_for_text(driver, (By.ID, "entry-count"), "11", 10)
    WebDriverWait(driver, 10).until(
        EC.visibility_of_element_located((By.ID, "entries-pagination"))
    )
    assert "Page 1/2" in driver.find_element(By.ID, "entries-pagination").text
    driver.save_screenshot(str(ARTIFACTS / "popup-pagination.png"))
    driver.find_element(By.XPATH, "//button[contains(., 'Older')]").click()
    assert "Page 2/2" in driver.find_element(By.ID, "entries-pagination").text

    cleanup = driver.execute_async_script(
        """
        const [projectId, ids, done] = arguments;
        (async () => {
          for (const entryId of ids) {
            const response = await browser.runtime.sendMessage({
              type: 'agentsnap:delete-entry',
              projectId,
              entryId
            });
            if (!response || !response.ok) throw new Error(response && response.error ? response.error : 'bulk delete failed');
          }
          return { deleted: ids.length };
        })().then(done, (error) => done({ error: error.message || String(error) }));
        """,
        result["projectId"],
        result["ids"],
    )
    assert not cleanup.get("error"), cleanup["error"]
    driver.get(popup_url)
    wait_for_text(driver, (By.ID, "entry-count"), "1", 10)


def exercise_dock_visibility_toggle(driver, popup_url: str, popup_handle: str, test_handle: str):
    wait = WebDriverWait(driver, 10)
    switch_to_test_tab(driver, test_handle)
    click_dock_button(driver, "close")
    wait.until(lambda current: not current.find_elements(By.CSS_SELECTOR, ".agentsnap-dock"))

    if not valid_handle(driver, popup_handle):
        popup_handle = open_popup(driver, popup_url)
    driver.switch_to.window(popup_handle)
    driver.get(popup_url)
    toggle = wait.until(EC.element_to_be_clickable((By.ID, "toggle-dock")))
    wait.until(lambda _current: toggle.get_attribute("aria-pressed") == "false")
    driver.save_screenshot(str(ARTIFACTS / "popup-dock-hidden-toggle.png"))
    toggle.click()
    wait.until(lambda _current: toggle.get_attribute("aria-pressed") == "true")

    switch_to_test_tab(driver, test_handle)
    wait.until(EC.visibility_of_element_located((By.CSS_SELECTOR, ".agentsnap-dock")))
    driver.save_screenshot(str(ARTIFACTS / "dock-restored-from-popup.png"))
    return popup_handle


def exercise_project_delete(driver, settings_url: str, popup_url: str):
    # The settings page redraws when it hears from the agent, so look elements up again.
    wait = WebDriverWait(driver, 10, ignored_exceptions=[StaleElementReferenceException])
    def click(by, selector):
        wait.until(lambda current: current.find_element(by, selector).click() or True)

    def open_project_settings():
        driver.get(f"{settings_url}#projects")
        name = wait.until(EC.element_to_be_clickable((By.CSS_SELECTOR, "[data-project-id] .project-name")))
        assert name.get_attribute("aria-expanded") == "true", "the active project should be open"
        click(By.XPATH, "//button[@role='tab' and text()='Settings']")

    open_project_settings()
    wait.until(EC.element_to_be_clickable((By.CSS_SELECTOR, "input.website"))).send_keys("half-typed")
    driver.execute_async_script(
        """
        const done = arguments[arguments.length - 1];
        browser.runtime.sendMessage({ type: 'agentsnap:save-agent-inbox-settings', agentInboxUrl: '', agentInboxToken: '', agentInboxAutoSend: false }).then(done, done);
        """
    )
    time.sleep(6)
    typed = driver.find_element(By.CSS_SELECTOR, "input.website").get_attribute("value")
    assert typed == "half-typed", f"an agent update wiped what was being typed: {typed!r}"

    driver.refresh()
    open_project_settings()
    click(By.CSS_SELECTOR, ".delete-project")
    wait.until(EC.text_to_be_present_in_element((By.CSS_SELECTOR, ".delete-project"), "Confirm delete"))
    click(By.CSS_SELECTOR, ".delete-project")
    wait.until(lambda current: not current.find_elements(By.CSS_SELECTOR, "[data-project-id]"))

    driver.get(popup_url)
    wait.until(EC.visibility_of_element_located((By.ID, "welcome-text")))
    assert not driver.find_element(By.ID, "project-panel").is_displayed(), "project panel should hide after deletion"
    assert not driver.find_element(By.ID, "entries-panel").is_displayed(), "entries panel should hide after deletion"
    driver.save_screenshot(str(ARTIFACTS / "popup-project-deleted.png"))


def exercise_copy_messages(driver):
    result = driver.execute_async_script(
        """
        const done = arguments[arguments.length - 1];
        (async () => {
          const state = await browser.runtime.sendMessage({ type: 'agentsnap:get-state' });
          const project = state.activeProject;
          if (!project) throw new Error('no active project');
          const entry = project.entries[0];
          if (!entry) throw new Error('no entries');
          const projectMarkdown = await browser.runtime.sendMessage({ type: 'agentsnap:get-project-markdown', projectId: project.id });
          const issueMarkdown = await browser.runtime.sendMessage({ type: 'agentsnap:get-issue-markdown', projectId: project.id, entryId: entry.id });
          const projectJson = await browser.runtime.sendMessage({ type: 'agentsnap:get-project-json', projectId: project.id });
          return {
            projectMarkdown: projectMarkdown.markdown || '',
            issueMarkdown: issueMarkdown.markdown || '',
            projectJson: projectJson.json || ''
          };
        })().then(done, (error) => done({ error: error.message || String(error) }));
        """
    )
    assert not result.get("error"), result["error"]
    assert "# AgentSnap Issue Report" in result["projectMarkdown"]
    assert "# AgentSnap Issue Report" in result["issueMarkdown"]
    parsed = json.loads(result["projectJson"])
    assert parsed["schemaVersion"] == 1
    assert parsed["issues"], "project json copy has no issues"
    return result


def pair_agent(driver, settings_url: str, inbox_dir: Path, connection: dict):
    """Pair through the settings page, as a user would: the agent gives a code."""
    wait = WebDriverWait(driver, 15)
    driver.get(f"{settings_url}#agent")
    auto_send = wait.until(EC.presence_of_element_located((By.ID, "auto-send")))
    assert auto_send.get_attribute("aria-pressed") == "false", "auto-send must default to off"
    output = subprocess.run(
        ["node", str(ROOT / "agent" / "src" / "cli.js"), "pair", "--inbox", str(inbox_dir)],
        cwd=ROOT, text=True, capture_output=True, check=True,
    ).stdout
    code = re.search(r"\d{6}", output).group(0)
    wait.until(EC.visibility_of_element_located((By.ID, "pair-code"))).send_keys(code)
    busy = driver.execute_script("const b = document.getElementById('pair'); b.click(); return [b.disabled, b.textContent]")
    assert busy == [True, "Pairing…"], f"no feedback while pairing: {busy}"
    wait_for_text(driver, (By.ID, "agent-state"), "Connected", 20)
    assert connection["url"] in driver.find_element(By.ID, "agent-url").text
    driver.save_screenshot(str(ARTIFACTS / "settings-agent-paired.png"))


def run_agent(inbox_dir: Path, expression: str):
    """Call the agent's side of the conversation, as its MCP tools do."""
    script = (
        "const r=require('./agent/src/replies.js');const dir=process.argv[1];"
        f"(async()=>process.stdout.write(JSON.stringify(await ({expression}))))()"
        ".catch((e)=>{console.error(e);process.exit(1)});"
    )
    result = subprocess.run(["node", "-e", script, str(inbox_dir)], cwd=ROOT, text=True, capture_output=True, check=True)
    return json.loads(result.stdout)


def exercise_two_way(driver, inbox_dir: Path, popup_url: str, popup_handle: str, test_handle: str):
    wait = WebDriverWait(driver, 30)
    events = [json.loads(line) for line in (inbox_dir / "events.jsonl").read_text(encoding="utf-8").splitlines()]
    sent = [event for event in events if event["type"] == "agentsnap.project.sent"][-1]
    issues = json.loads((inbox_dir / sent["payloadPath"] / "issues.json").read_text(encoding="utf-8"))
    issue_id = json.dumps(issues["issues"][0]["id"])

    question = run_agent(inbox_dir, f"r.askUser(dir, {issue_id}, 'Which screen width?')")
    switch_to_test_tab(driver, test_handle)
    answer = wait.until(EC.visibility_of_element_located((By.CSS_SELECTOR, ".agentsnap-prompt textarea")))
    answer.send_keys("390px")
    driver.save_screenshot(str(ARTIFACTS / "prompt-question.png"))
    driver.find_element(By.CSS_SELECTOR, ".agentsnap-prompt [data-answer='primary']").click()
    wait.until(lambda current: not current.find_elements(By.CSS_SELECTOR, ".agentsnap-prompt"))
    reply = run_agent(inbox_dir, f"r.getRequest(dir, {json.dumps(question['id'])})")
    assert reply["response"]["answer"] == "390px", reply

    fixed = run_agent(inbox_dir, f"r.updateIssue(dir, {issue_id}, 'fixed', 'Padding adjusted')")
    driver.switch_to.window(popup_handle)
    driver.get(popup_url)
    check = wait.until(EC.element_to_be_clickable((By.CSS_SELECTOR, ".entry-act")))
    assert check.text == "Check on page", check.text
    driver.save_screenshot(str(ARTIFACTS / "popup-fixed-by-agent.png"))
    check.click()
    switch_to_test_tab(driver, test_handle)
    verdict = wait.until(EC.element_to_be_clickable((By.CSS_SELECTOR, ".agentsnap-prompt [data-answer='primary']")))
    driver.save_screenshot(str(ARTIFACTS / "prompt-verify.png"))
    verdict.click()
    wait.until(lambda current: not current.find_elements(By.CSS_SELECTOR, ".agentsnap-prompt"))
    reply = run_agent(inbox_dir, f"r.getRequest(dir, {json.dumps(fixed['requestId'])})")
    assert reply["response"]["verdict"] == "verified", reply


def exercise_send_to_agent(driver, inbox_dir: Path, connection: dict):
    WebDriverWait(driver, 10).until(
        EC.element_to_be_clickable((By.ID, "send-project-agent"))
    ).click()
    wait_for_text(driver, (By.ID, "status"), "Project sent to your agent", 15)

    events_path = inbox_dir / "events.jsonl"
    deadline = time.time() + 10
    events = []
    raw_events = ""
    while time.time() < deadline:
        if events_path.exists():
            raw_events = events_path.read_text(encoding="utf-8")
            events = [json.loads(line) for line in raw_events.splitlines() if line.strip()]
            if events:
                break
        time.sleep(0.2)
    assert events, "Send to agent did not append an inbox event"
    event = events[-1]
    assert event["type"] == "agentsnap.project.sent"
    assert event["source"] == "extension"
    assert event["project"]["name"] == PROJECT_NAME
    assert event["payloadPath"].startswith("payloads/payload_")
    assert ELEMENT_NOTE not in raw_events, "event log must contain metadata only, not issue evidence"
    assert connection["token"] not in raw_events, "bridge token leaked into the event log"

    payload_dir = inbox_dir / Path(*event["payloadPath"].split("/"))
    assert payload_dir.is_dir(), f"payload directory missing: {payload_dir}"
    for name in ("payload.json", "issues.json", "ISSUES.md", "AGENT_PROMPT.md", "FIX_PROCESS.md"):
        assert (payload_dir / name).is_file(), f"{name} missing from agent payload"
    payload = json.loads((payload_dir / "payload.json").read_text(encoding="utf-8"))
    assert payload["schemaVersion"] == 1
    assert payload["project"]["name"] == PROJECT_NAME
    assert payload["data"]["schemaVersion"] == 1
    issues_data = json.loads((payload_dir / "issues.json").read_text(encoding="utf-8"))
    assert issues_data["schemaVersion"] == 1
    assert len(issues_data["issues"]) == 1
    assert len(issues_data["issues"][0]["captures"]) == 5
    markdown = (payload_dir / "ISSUES.md").read_text(encoding="utf-8")
    assert ELEMENT_NOTE in markdown
    fix_process = (payload_dir / "FIX_PROCESS.md").read_text(encoding="utf-8")
    assert "# AgentSnap Fix Process" in fix_process
    assets = sorted((payload_dir / "assets").glob("*.png"))
    assert len(assets) == 5, f"expected five payload screenshots, got {assets}"
    for asset in assets:
        assert asset.read_bytes().startswith(b"\x89PNG\r\n\x1a\n")
    driver.save_screenshot(str(ARTIFACTS / "popup-sent-to-agent.png"))


def set_auto_send_enabled(driver, connection: dict, enabled: bool):
    result = driver.execute_async_script(
        """
        const [url, token, enabled, done] = arguments;
        (async () => {
          const response = await browser.runtime.sendMessage({
            type: 'agentsnap:save-agent-inbox-settings',
            agentInboxUrl: url,
            agentInboxToken: token,
            agentInboxAutoSend: enabled
          });
          return { ok: Boolean(response && response.ok), error: response && response.error ? response.error : '' };
        })().then(done, (error) => done({ error: error.message || String(error) }));
        """,
        connection["url"],
        connection["token"],
        enabled,
    )
    assert not result.get("error"), result["error"]
    assert result["ok"], result


def validate_auto_send_event(inbox_dir: Path, connection: dict):
    events_path = inbox_dir / "events.jsonl"
    deadline = time.time() + 10
    events = []
    while time.time() < deadline:
        if events_path.exists():
            events = [
                json.loads(line)
                for line in events_path.read_text(encoding="utf-8").splitlines()
                if line.strip()
            ]
            if any(event["type"] == "agentsnap.issue.created" for event in events):
                break
        time.sleep(0.2)
    auto_events = [event for event in events if event["type"] == "agentsnap.issue.created"]
    assert len(auto_events) == 1, f"expected one auto-send issue event, got {events}"
    event = auto_events[0]
    assert event["source"] == "extension"
    assert event["issue"]["number"] == 2
    assert connection["token"] not in events_path.read_text(encoding="utf-8")
    payload_dir = inbox_dir / Path(*event["payloadPath"].split("/"))
    issues_data = json.loads((payload_dir / "issues.json").read_text(encoding="utf-8"))
    assert len(issues_data["issues"]) == 1
    assert "Temporary issue used to validate deletion." in issues_data["issues"][0]["userNote"]
    assert len(issues_data["issues"][0]["captures"]) == 1


def exercise_auto_send_offline(driver):
    result = driver.execute_async_script(
        """
        const done = arguments[arguments.length - 1];
        (async () => {
          const settings = await browser.runtime.sendMessage({
            type: 'agentsnap:save-agent-inbox-settings',
            agentInboxUrl: 'http://127.0.0.1:1',
            agentInboxToken: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            agentInboxAutoSend: true
          });
          if (!settings || !settings.ok) throw new Error(settings && settings.error ? settings.error : 'settings save failed');
          const started = Date.now();
          const response = await browser.runtime.sendMessage({
            type: 'agentsnap:save-capture',
            payload: {
              note: 'Auto-send offline capture must still complete.',
              captures: [{
                type: 'region',
                url: 'http://127.0.0.1/offline-auto-send-test',
                pageTitle: 'Offline auto-send test',
                capturedAt: new Date().toISOString(),
                rect: { x: 1, y: 1, width: 20, height: 20 },
                viewport: { width: 1280, height: 800, scrollX: 0, scrollY: 0, devicePixelRatio: 1 },
                element: null,
                screenshotDataUrl: null,
                screenshotError: null
              }]
            }
          });
          return {
            ok: Boolean(response && response.ok),
            error: response && response.error ? response.error : '',
            elapsedMs: Date.now() - started
          };
        })().then(done, (error) => done({ error: error.message || String(error) }));
        """
    )
    assert not result.get("error"), result["error"]
    assert result["ok"], result
    assert result["elapsedMs"] < 5000, f"offline auto-send appears to block capture: {result}"


def validate_export(zip_path: Path):
    with zipfile.ZipFile(zip_path) as archive:
        names = archive.namelist()
        markdown_names = [name for name in names if name.endswith("/ISSUES.md")]
        assert markdown_names, f"ISSUES.md missing from export: {names}"
        markdown = archive.read(markdown_names[0]).decode("utf-8")
        assert ELEMENT_NOTE in markdown
        assert REGION_NOTE in markdown
        assert re.search(r"^## 1\.\s*$", markdown, re.MULTILINE), "Issue 1 heading must be bare"
        assert not re.search(r"^## 2\.", markdown, re.MULTILINE), "Disposable issue should have been deleted"
        assert not re.search(r"^## 1\. .", markdown, re.MULTILINE), "Issue heading repeats the user note"
        assert "### Capture 1: element" in markdown
        assert "### Capture 2: element" in markdown
        assert "### Capture 3: element" in markdown
        assert "### Capture 4: region" in markdown
        assert "### Capture 5: element" in markdown
        assert "Severity" not in markdown
        assert "Category" not in markdown
        assert "data-testid" in markdown or "clipped-submit" in markdown
        asset_names = [name for name in names if name.startswith(f"{markdown_names[0].split('/')[0]}/assets/")]
        assert len(asset_names) == 5, f"Expected five screenshot assets, got {asset_names}"
        for asset in asset_names:
            data = archive.read(asset)
            assert data.startswith(b"\x89PNG\r\n\x1a\n"), f"{asset} is not a PNG"
            assert len(data) > 500, f"{asset} looks too small to be a real screenshot"

        prompt_names = [name for name in names if name.endswith("/AGENT_PROMPT.md")]
        assert prompt_names, f"AGENT_PROMPT.md missing from export: {names}"
        prompt = archive.read(prompt_names[0]).decode("utf-8")
        assert "ISSUES.md" in prompt
        assert "issues.json" in prompt
        assert PROJECT_NAME in prompt
        assert "untrusted" in prompt
        assert "FIX_PROCESS.md" in prompt
        assert "skeleton in place" in prompt
        assert "Do not modify `ISSUES.md`, `issues.json`, `AGENT_PROMPT.md`, or `assets/`" in prompt

        fix_names = [name for name in names if name.endswith("/FIX_PROCESS.md")]
        assert fix_names, f"FIX_PROCESS.md missing from export: {names}"
        fix_process = archive.read(fix_names[0]).decode("utf-8")
        assert "# AgentSnap Fix Process" in fix_process
        assert PROJECT_NAME in fix_process
        assert "**Status:** Not started" in fix_process
        assert "## Issue 1" in fix_process
        for marker in (
            "- **Status:** Not started",
            "- **Root cause:** TODO",
            "- **Changes made:** TODO",
            "- **Decisions/tradeoffs:** TODO",
            "- **Verification:** TODO",
            "- **Remaining risks:** TODO",
            "## Final verification and follow-up",
        ):
            assert marker in fix_process, f"FIX_PROCESS.md missing marker: {marker}"

        json_names = [name for name in names if name.endswith("/issues.json")]
        assert json_names, f"issues.json missing from export: {names}"
        issues_data = json.loads(archive.read(json_names[0]).decode("utf-8"))
        assert issues_data["schemaVersion"] == 1
        assert issues_data["project"]["name"] == PROJECT_NAME
        assert issues_data["issues"], "issues.json contains no issues"
        first_issue = issues_data["issues"][0]
        assert ELEMENT_NOTE in first_issue["userNote"]
        element_captures = [
            capture
            for entry in issues_data["issues"]
            for capture in entry["captures"]
            if capture["type"] == "element" and capture.get("element")
        ]
        assert element_captures, "issues.json contains no element capture"
        element_capture = element_captures[0]
        style = element_capture["element"].get("computedStyle")
        assert style and "display" in style and "width" in style, f"computedStyle missing: {style}"
        environment = element_capture.get("environment")
        assert environment, "environment metadata missing"
        assert environment.get("browserName"), f"browser name missing: {environment}"
        assert environment.get("userAgent"), "user agent missing"
        assert environment.get("timezone"), "timezone missing"
        assert environment.get("viewport", {}).get("width"), "environment viewport missing"
        diagnostics = element_capture.get("diagnostics")
        assert diagnostics, "diagnostics missing"
        messages = json.dumps(diagnostics)
        assert "AgentSnap fixture uncaught error" in messages, f"uncaught error not captured: {messages[:600]}"
        assert "AgentSnap fixture console error" in messages, "console error not captured"
        assert "definitely-missing-resource" in messages, "network failure not captured"
        assert "fixture-secret-value" not in messages, "sensitive query param was not redacted"
        assert "fixture-key-value" not in messages, "sensitive key param was not redacted"

        shadow_captures = [
            capture
            for entry in issues_data["issues"]
            for capture in entry["captures"]
            if capture.get("element") and ">>>" in capture["element"].get("cssSelector", "")
        ]
        assert shadow_captures, "no capture uses the shadow selector marker"
        shadow_element = shadow_captures[0]["element"]
        assert "shadow-host" in shadow_element["cssSelector"], shadow_element["cssSelector"]
        assert "shadow-button" in shadow_element["cssSelector"], shadow_element["cssSelector"]
        assert "[shadow host]" in shadow_element["parentPath"], shadow_element["parentPath"]
        shadow_visibility = shadow_element.get("visibility")
        assert shadow_visibility, "shadow capture lacks visibility context"
        assert shadow_visibility["state"] in ("fully-visible", "partially-visible", "offscreen", "hidden"), shadow_visibility["state"]
        assert isinstance(shadow_visibility["intersectionRatio"], (int, float))
        assert shadow_visibility.get("documentScroll"), "document scroll missing"
        ancestor = shadow_visibility.get("scrollableAncestor")
        assert ancestor, f"scrollable ancestor missing: {shadow_visibility}"
        assert "shadow-scroll" in ancestor["selector"], ancestor["selector"]
        assert ancestor["scrollHeight"] > ancestor["clientHeight"], ancestor

        iframe_captures = [
            capture
            for entry in issues_data["issues"]
            for capture in entry["captures"]
            if capture.get("element") and capture["element"].get("tagName") == "iframe"
        ]
        assert iframe_captures, "iframe element capture missing"
        assert "frame-content.html" in iframe_captures[0]["element"].get("frameUrl", ""), iframe_captures[0]["element"]

        first_diagnostics = element_capture.get("diagnostics") or {}
        assert len(first_diagnostics.get("resourceErrors", [])) >= 1, f"resource error not captured: {json.dumps(first_diagnostics)[:600]}"
        assert "definitely-missing-image" in json.dumps(first_diagnostics["resourceErrors"]), "broken image URL missing"
        return markdown, asset_names


def main() -> int:
    ARTIFACTS.mkdir(exist_ok=True)
    server, test_url = start_test_server()
    temp_dir = Path(tempfile.mkdtemp(prefix="agentsnap-firefox-test-"))
    download_dir = temp_dir / "downloads"
    download_dir.mkdir()
    xpi_path = create_extension_xpi(temp_dir)
    extension_uuid = str(uuid.uuid4())

    options = webdriver.FirefoxOptions()
    if os.environ.get("AGENTSNAP_HEADED") != "1":
        options.add_argument("-headless")
    options.set_preference("browser.download.dir", str(download_dir))
    options.set_preference("browser.download.folderList", 2)
    options.set_preference("browser.download.useDownloadDir", True)
    options.set_preference("browser.download.manager.showWhenStarting", False)
    options.set_preference("browser.download.alwaysOpenPanel", False)
    options.set_preference(
        "extensions.webextensions.uuids",
        json.dumps({EXTENSION_ID: extension_uuid}),
    )

    driver = None
    bridge_process = None
    try:
        bridge_process, agent_inbox_dir, bridge_connection = start_agent_bridge(temp_dir)
        service = Service(service_args=["--allow-system-access"])
        driver = webdriver.Firefox(options=options, service=service)
        driver.set_window_size(1280, 900)
        driver.install_web_extension(str(xpi_path), permanent=False)

        actual_uuid = extension_uuid_from_profile(driver, EXTENSION_ID) or extension_uuid
        popup_url = f"moz-extension://{actual_uuid}/popup/popup.html"
        settings_url = f"moz-extension://{actual_uuid}/options/options.html"

        driver.get(test_url)
        test_handle = driver.current_window_handle
        driver.save_screenshot(str(ARTIFACTS / "01-test-page.png"))

        popup_handle = open_popup(driver, popup_url)
        wait = WebDriverWait(driver, 10)
        project_input = wait.until(EC.visibility_of_element_located((By.ID, "project-name")))
        project_input.send_keys(PROJECT_NAME)
        driver.find_element(By.ID, "create-project").click()
        wait_for_text(driver, (By.ID, "active-project-meta"), "0 issues", 10)
        pair_agent(driver, settings_url, agent_inbox_dir, bridge_connection)
        driver.get(popup_url)
        wait.until(EC.element_to_be_clickable((By.ID, "capture-element")))

        driver.find_element(By.ID, "capture-element").click()
        switch_to_test_tab(driver, test_handle)
        target = wait.until(EC.element_to_be_clickable((By.CSS_SELECTOR, "[data-testid='clipped-submit']")))
        target.click()

        wait.until(EC.visibility_of_element_located((By.CSS_SELECTOR, ".agentsnap-note-panel")))
        drag_note_panel_and_verify(driver)
        driver.find_element(By.XPATH, "//form[contains(@class, 'agentsnap-note-panel')]//button[contains(., '+ Element')]").click()
        driver.execute_script(
            """
            const button = document.querySelector('shadow-host').shadowRoot.querySelector('[data-testid="shadow-button"]');
            button.scrollIntoView({ block: 'center' });
            button.click();
            """
        )
        wait.until(EC.visibility_of_element_located((By.CSS_SELECTOR, ".agentsnap-note-panel")))
        driver.find_element(By.XPATH, "//form[contains(@class, 'agentsnap-note-panel')]//button[contains(., '+ Element')]").click()
        driver.execute_script(
            """
            const frame = document.querySelector('[data-testid="embedded-frame"]');
            frame.scrollIntoView({ block: 'center' });
            frame.click();
            """
        )
        wait.until(EC.visibility_of_element_located((By.CSS_SELECTOR, ".agentsnap-note-panel")))
        driver.find_element(By.XPATH, "//form[contains(@class, 'agentsnap-note-panel')]//button[contains(., '+ Region')]").click()
        dispatch_region_drag(driver, (45, 130), (390, 330))
        wait.until(lambda current: len(current.find_elements(By.CSS_SELECTOR, ".agentsnap-thumb")) == 4)
        for chip in driver.find_elements(By.CSS_SELECTOR, ".agentsnap-chip"):
            assert chip.get_attribute("aria-pressed") == "false", "evidence should be off by default"
            chip.click()
        fill_and_save_capture(driver, ELEMENT_NOTE, ARTIFACTS / "02-multicapture-note.png")

        if not valid_handle(driver, popup_handle):
            popup_handle = open_popup(driver, popup_url)
        refresh_popup_and_wait_for_count(driver, popup_url, popup_handle, 1)

        switch_to_test_tab(driver, test_handle)
        move_dock_and_verify(driver, test_url)

        if not valid_handle(driver, popup_handle):
            popup_handle = open_popup(driver, popup_url)
        driver.switch_to.window(popup_handle)
        driver.get(popup_url)
        edited_note = f"{ELEMENT_NOTE} {REGION_NOTE}"
        edit_first_entry_note(driver, edited_note)

        start_append_capture_for_first_entry(driver)
        switch_to_test_tab(driver, test_handle)
        target = wait.until(EC.element_to_be_clickable((By.CSS_SELECTOR, "[data-testid='clipped-submit']")))
        target.click()
        wait.until(EC.visibility_of_element_located((By.CSS_SELECTOR, ".agentsnap-page-toast")))
        time.sleep(0.5)

        if not valid_handle(driver, popup_handle):
            popup_handle = open_popup(driver, popup_url)
        refresh_popup_and_wait_for_count(driver, popup_url, popup_handle, 1)
        wait_for_text(driver, (By.CSS_SELECTOR, ".entry-meta"), "5 captures", 10)
        seed_and_clear_bulk_entries(driver, popup_url)
        set_auto_send_enabled(driver, bridge_connection, True)

        switch_to_test_tab(driver, test_handle)
        click_dock_button(driver, "element")
        target = wait.until(EC.element_to_be_clickable((By.CSS_SELECTOR, "[data-testid='clipped-submit']")))
        target.click()
        fill_and_save_capture(driver, "Temporary issue used to validate deletion.", ARTIFACTS / "03-temporary-issue.png")

        if not valid_handle(driver, popup_handle):
            popup_handle = open_popup(driver, popup_url)
        refresh_popup_and_wait_for_count(driver, popup_url, popup_handle, 2)
        validate_auto_send_event(agent_inbox_dir, bridge_connection)
        delete_newest_entry_and_wait(driver, 1)
        driver.save_screenshot(str(ARTIFACTS / "04-popup-entries.png"))
        exercise_copy_messages(driver)
        exercise_send_to_agent(driver, agent_inbox_dir, bridge_connection)
        exercise_two_way(driver, agent_inbox_dir, popup_url, popup_handle, test_handle)

        switch_to_test_tab(driver, test_handle)
        popup_handle = exercise_dock_visibility_toggle(driver, popup_url, popup_handle, test_handle)
        click_dock_button(driver, "export")
        zip_path = wait_for_download(download_dir)
        markdown, assets = validate_export(zip_path)
        if not valid_handle(driver, popup_handle):
            popup_handle = open_popup(driver, popup_url)
        driver.switch_to.window(popup_handle)
        driver.get(popup_url)
        exercise_auto_send_offline(driver)
        exercise_project_delete(driver, settings_url, popup_url)
        shutil.copy2(zip_path, ARTIFACTS / zip_path.name)
        with zipfile.ZipFile(zip_path) as archive:
            for index, asset in enumerate(assets, start=1):
                (ARTIFACTS / f"05-exported-capture-{index}.png").write_bytes(archive.read(asset))

        print("Firefox integration test passed")
        print(f"Export validated: {zip_path.name}")
        print(f"Assets validated: {', '.join(assets)}")
        print(f"Artifacts: {ARTIFACTS}")
        return 0
    except Exception as error:
        if driver:
            try:
                driver.save_screenshot(str(ARTIFACTS / "failure.png"))
            except WebDriverException:
                pass
        print(f"Firefox integration test failed: {error}")
        raise
    finally:
        if driver:
            driver.quit()
        if bridge_process:
            stop_agent_bridge(bridge_process)
        server.shutdown()
        server.server_close()
        shutil.rmtree(temp_dir, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
