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
import tempfile
import threading
import time
import uuid
import zipfile
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from selenium import webdriver
from selenium.common.exceptions import TimeoutException, WebDriverException
from selenium.webdriver.common.by import By
from selenium.webdriver.firefox.service import Service
from selenium.webdriver.support import expected_conditions as EC
from selenium.webdriver.support.ui import WebDriverWait

ROOT = Path(__file__).resolve().parents[1]
ARTIFACTS = ROOT / "test-artifacts"
EXTENSION_ID = "agentsnap@phypso.com"
EXTENSION_FILES = ("manifest.json", "background", "popup", "content", "shared", "icons")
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


def wait_for_text(driver, locator, expected: str, timeout: float = 10):
    WebDriverWait(driver, timeout).until(
        lambda current: expected in current.find_element(*locator).text
    )


def wait_for_download(download_dir: Path, timeout: float = 20) -> Path:
    deadline = time.time() + timeout
    while time.time() < deadline:
        complete = sorted(download_dir.glob("*.zip"))
        partial = list(download_dir.glob("*.part"))
        if complete and not partial:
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
    match = re.search(
        r'user_pref\("extensions\.webextensions\.uuids", "(.*)"\);',
        prefs_path.read_text(encoding="utf-8", errors="ignore"),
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
    driver.find_element(By.XPATH, "//button[text()='Add element']").click()


def delete_newest_entry_and_wait(driver, count: int):
    wait = WebDriverWait(driver, 10)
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
        EC.visibility_of_element_located((By.CSS_SELECTOR, ".entries-pagination"))
    )
    assert "Page 1/2" in driver.find_element(By.CSS_SELECTOR, ".entries-pagination").text
    driver.save_screenshot(str(ARTIFACTS / "popup-pagination.png"))
    driver.find_element(By.XPATH, "//button[contains(., 'Older')]").click()
    assert "Page 2/2" in driver.find_element(By.CSS_SELECTOR, ".entries-pagination").text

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
    if not valid_handle(driver, popup_handle):
        popup_handle = open_popup(driver, popup_url)
    driver.switch_to.window(popup_handle)
    driver.get(popup_url)
    toggle = WebDriverWait(driver, 10).until(
        EC.element_to_be_clickable((By.ID, "toggle-dock"))
    )
    wait_for_text(driver, (By.ID, "toggle-dock"), "Hide floating shortcuts", 10)
    toggle.click()
    wait_for_text(driver, (By.ID, "toggle-dock"), "Show floating shortcuts", 10)
    driver.save_screenshot(str(ARTIFACTS / "popup-dock-hidden-toggle.png"))

    switch_to_test_tab(driver, test_handle)
    WebDriverWait(driver, 10).until(
        lambda current: not current.find_elements(By.CSS_SELECTOR, ".agentsnap-dock")
    )

    driver.switch_to.window(popup_handle)
    toggle = WebDriverWait(driver, 10).until(
        EC.element_to_be_clickable((By.ID, "toggle-dock"))
    )
    toggle.click()
    wait_for_text(driver, (By.ID, "toggle-dock"), "Hide floating shortcuts", 10)
    driver.save_screenshot(str(ARTIFACTS / "popup-dock-visible-toggle.png"))

    switch_to_test_tab(driver, test_handle)
    WebDriverWait(driver, 10).until(
        EC.visibility_of_element_located((By.CSS_SELECTOR, ".agentsnap-dock"))
    )
    driver.save_screenshot(str(ARTIFACTS / "dock-restored-from-popup.png"))
    return popup_handle


def exercise_project_delete(driver, popup_url: str):
    popup_handle = open_popup(driver, popup_url)
    driver.switch_to.window(popup_handle)
    driver.get(popup_url)
    delete_button = WebDriverWait(driver, 10).until(
        EC.element_to_be_clickable((By.ID, "delete-project"))
    )
    assert delete_button.text == "Delete project"
    delete_button.click()
    wait_for_text(driver, (By.ID, "delete-project"), "Confirm delete", 10)
    driver.save_screenshot(str(ARTIFACTS / "popup-project-delete-confirm.png"))
    delete_button.click()
    wait_for_text(driver, (By.ID, "active-project-meta"), "No project yet.", 10)
    wait_for_text(driver, (By.ID, "entry-count"), "0", 10)
    driver.save_screenshot(str(ARTIFACTS / "popup-project-deleted.png"))
    return popup_handle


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
        assert "### Capture 2: region" in markdown
        assert "### Capture 3: element" in markdown
        assert "Severity" not in markdown
        assert "Category" not in markdown
        assert "data-testid" in markdown or "clipped-submit" in markdown
        asset_names = [name for name in names if name.startswith(f"{markdown_names[0].split('/')[0]}/assets/")]
        assert len(asset_names) == 3, f"Expected three screenshot assets, got {asset_names}"
        for asset in asset_names:
            data = archive.read(asset)
            assert data.startswith(b"\x89PNG\r\n\x1a\n"), f"{asset} is not a PNG"
            assert len(data) > 500, f"{asset} looks too small to be a real screenshot"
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
    try:
        service = Service(service_args=["--allow-system-access"])
        driver = webdriver.Firefox(options=options, service=service)
        driver.set_window_size(1280, 900)
        driver.install_web_extension(str(xpi_path), permanent=False)

        actual_uuid = extension_uuid_from_profile(driver, EXTENSION_ID) or extension_uuid
        popup_url = f"moz-extension://{actual_uuid}/popup/popup.html"

        driver.get(test_url)
        test_handle = driver.current_window_handle
        driver.save_screenshot(str(ARTIFACTS / "01-test-page.png"))

        popup_handle = open_popup(driver, popup_url)
        wait = WebDriverWait(driver, 10)
        project_input = wait.until(EC.visibility_of_element_located((By.ID, "project-name")))
        project_input.send_keys(PROJECT_NAME)
        driver.find_element(By.ID, "create-project").click()
        wait_for_text(driver, (By.ID, "active-project-meta"), "0 entries", 10)

        driver.find_element(By.ID, "capture-element").click()
        switch_to_test_tab(driver, test_handle)
        target = wait.until(EC.element_to_be_clickable((By.CSS_SELECTOR, "[data-testid='clipped-submit']")))
        target.click()

        wait.until(EC.visibility_of_element_located((By.CSS_SELECTOR, ".agentsnap-note-panel")))
        drag_note_panel_and_verify(driver)
        driver.find_element(By.XPATH, "//form[contains(@class, 'agentsnap-note-panel')]//button[contains(., '+ Region')]").click()
        dispatch_region_drag(driver, (45, 130), (390, 330))
        wait.until(
            EC.visibility_of_element_located((By.XPATH, "//*[contains(text(), '2 captures attached')]"))
        )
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
        wait_for_text(driver, (By.CSS_SELECTOR, ".entry-meta"), "3 captures", 10)
        seed_and_clear_bulk_entries(driver, popup_url)

        switch_to_test_tab(driver, test_handle)
        click_dock_button(driver, "element")
        target = wait.until(EC.element_to_be_clickable((By.CSS_SELECTOR, "[data-testid='clipped-submit']")))
        target.click()
        fill_and_save_capture(driver, "Temporary issue used to validate deletion.", ARTIFACTS / "03-temporary-issue.png")

        if not valid_handle(driver, popup_handle):
            popup_handle = open_popup(driver, popup_url)
        refresh_popup_and_wait_for_count(driver, popup_url, popup_handle, 2)
        delete_newest_entry_and_wait(driver, 1)
        driver.save_screenshot(str(ARTIFACTS / "04-popup-entries.png"))

        switch_to_test_tab(driver, test_handle)
        popup_handle = exercise_dock_visibility_toggle(driver, popup_url, popup_handle, test_handle)
        click_dock_button(driver, "export")
        zip_path = wait_for_download(download_dir)
        markdown, assets = validate_export(zip_path)
        exercise_project_delete(driver, popup_url)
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
        server.shutdown()
        server.server_close()
        shutil.rmtree(temp_dir, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
