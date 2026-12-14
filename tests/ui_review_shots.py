#!/usr/bin/env python3
"""Visual verification screenshots for the 1.1.0 UI review.

Captures the popup welcome state, project state, open overflow menu, and the
capture banner flipping away from the cursor. Artifacts go to
test-artifacts/ui-review/ (gitignored).
"""

from __future__ import annotations

import functools
import json
import os
import shutil
import tempfile
import threading
import time
import uuid
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from selenium import webdriver
from selenium.webdriver.common.by import By
from selenium.webdriver.firefox.service import Service
from selenium.webdriver.common.action_chains import ActionChains
from selenium.webdriver.support import expected_conditions as EC
from selenium.webdriver.support.ui import WebDriverWait

import sys
sys.path.insert(0, str(Path(__file__).resolve().parent))
from integration_firefox import (  # noqa: E402
    ARTIFACTS,
    EXTENSION_ID,
    create_extension_xpi,
    extension_uuid_from_profile,
)

OUT_DIR = ARTIFACTS / "ui-review"
ROOT = Path(__file__).resolve().parents[1]


def start_server():
    class QuietHandler(SimpleHTTPRequestHandler):
        def log_message(self, format, *args):  # noqa: A002
            return

    handler = functools.partial(QuietHandler, directory=str(ROOT))
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, f"http://127.0.0.1:{server.server_port}/tests/fixtures/test-page.html"


def main() -> int:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    server, test_url = start_server()
    temp_dir = Path(tempfile.mkdtemp(prefix="agentsnap-ui-review-"))
    xpi_path = create_extension_xpi(temp_dir)
    extension_uuid = str(uuid.uuid4())

    options = webdriver.FirefoxOptions()
    if os.environ.get("AGENTSNAP_HEADED") != "1":
        options.add_argument("-headless")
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

        wait = WebDriverWait(driver, 10)
        driver.get(popup_url)
        wait.until(EC.visibility_of_element_located((By.ID, "welcome-text")))
        time.sleep(0.4)
        driver.save_screenshot(str(OUT_DIR / "popup-welcome.png"))

        driver.find_element(By.ID, "create-project-cta").click()
        wait.until(EC.visibility_of_element_located((By.ID, "project-name")))
        time.sleep(0.3)
        driver.save_screenshot(str(OUT_DIR / "popup-create-input.png"))
        driver.find_element(By.ID, "project-name").send_keys("ui-review-project")
        driver.find_element(By.ID, "create-project").click()
        wait.until(EC.visibility_of_element_located((By.ID, "capture-element")))
        time.sleep(0.4)
        driver.save_screenshot(str(OUT_DIR / "popup-status.png"))
        driver.save_screenshot(str(OUT_DIR / "popup-with-project.png"))

        assert not driver.find_element(By.ID, "new-project-row").is_displayed(), "create row should be hidden"
        driver.find_element(By.ID, "new-project-toggle").click()
        assert driver.find_element(By.ID, "new-project-row").is_displayed(), "create row should appear"
        driver.save_screenshot(str(OUT_DIR / "popup-new-project-row.png"))
        driver.find_element(By.ID, "new-project-toggle").click()

        driver.find_element(By.ID, "overflow-menu-button").click()
        wait.until(EC.visibility_of_element_located((By.ID, "overflow-menu")))
        time.sleep(0.3)
        driver.save_screenshot(str(OUT_DIR / "popup-menu-open.png"))
        driver.find_element(By.ID, "overflow-menu-button").click()
        time.sleep(0.2)
        assert not driver.find_element(By.ID, "overflow-menu").is_displayed(), "menu should close"

        # Banner flip verification on the fixture page.
        driver.get(test_url)
        wait.until(EC.visibility_of_element_located((By.CSS_SELECTOR, ".agentsnap-dock")))
        driver.execute_script(
            "document.querySelector('[data-dock-action=\"element\"]').click()"
        )
        time.sleep(0.8)
        driver.save_screenshot(str(OUT_DIR / "banner-top.png"))
        flip_result = driver.execute_script(
            """
            const banner = document.querySelector('.agentsnap-banner');
            if (!banner) return { error: 'no banner' };
            const rect = banner.getBoundingClientRect();
            const before = { top: rect.top, bottomClass: banner.classList.contains('agentsnap-banner-bottom') };
            const x = (rect.left + rect.right) / 2;
            const y = rect.top + rect.height / 2;
            document.dispatchEvent(new MouseEvent('mousemove', {
              bubbles: true, cancelable: true, view: window, clientX: x, clientY: y, button: 0
            }));
            return { before, x, y };
            """
        )
        assert not flip_result.get("error"), flip_result
        time.sleep(0.5)
        after = driver.execute_script(
            """
            const banner = document.querySelector('.agentsnap-banner');
            const rect = banner.getBoundingClientRect();
            return { top: rect.top, bottomClass: banner.classList.contains('agentsnap-banner-bottom') };
            """
        )
        driver.save_screenshot(str(OUT_DIR / "banner-flipped.png"))
        assert after["bottomClass"], f"banner did not flip: {flip_result} -> {after}"
        assert after["top"] > flip_result["before"]["top"] + 100, f"banner did not move down: {flip_result} -> {after}"

        driver.execute_script(
            """
            const target = document.querySelector('[data-testid="clipped-submit"]');
            target.scrollIntoView({ block: 'center' });
            target.click();
            """
        )
        wait.until(EC.visibility_of_element_located((By.CSS_SELECTOR, ".agentsnap-note-panel")))
        time.sleep(0.6)
        driver.save_screenshot(str(OUT_DIR / "note-panel.png"))
        panel_info = driver.execute_script(
            """
            const panel = document.querySelector('.agentsnap-note-panel');
            const rect = panel.getBoundingClientRect();
            return { height: rect.height, width: rect.width };
            """
        )
        assert panel_info["height"] < 300, f"note panel still too tall: {panel_info}"

        # Save the capture so the popup has an entry to render.
        driver.execute_script(
            """
            const textarea = document.querySelector('.agentsnap-note-panel textarea');
            textarea.value = 'The submit button overlaps the total when the modal opens.';
            textarea.dispatchEvent(new Event('input', { bubbles: true }));
            """
        )
        driver.execute_script(
            "document.querySelector('.agentsnap-note-panel').requestSubmit()"
        )
        time.sleep(1.0)

        driver.get(popup_url)
        wait.until(EC.visibility_of_element_located((By.CSS_SELECTOR, ".entry-item")))
        time.sleep(0.4)
        driver.save_screenshot(str(OUT_DIR / "popup-entries.png"))
        driver.find_element(By.CSS_SELECTOR, ".entry-edit").click()
        wait.until(EC.visibility_of_element_located((By.CSS_SELECTOR, ".entry-editor-textarea")))
        time.sleep(0.3)
        driver.save_screenshot(str(OUT_DIR / "popup-entry-editor.png"))

        print("UI review screenshots passed")
        print(f"Artifacts: {OUT_DIR}")
        return 0
    finally:
        if driver:
            driver.quit()
        server.shutdown()
        server.server_close()
        shutil.rmtree(temp_dir, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
