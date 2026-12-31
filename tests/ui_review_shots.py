#!/usr/bin/env python3
"""Screenshots of every AgentSnap surface for visual review.

Artifacts go to test-artifacts/ui-review/ (gitignored).
"""

from __future__ import annotations

import json
import os
import shutil
import tempfile
import time
import uuid
from pathlib import Path

from selenium import webdriver
from selenium.webdriver.common.action_chains import ActionChains
from selenium.webdriver.common.by import By
from selenium.webdriver.firefox.service import Service
from selenium.webdriver.support import expected_conditions as EC
from selenium.webdriver.support.ui import WebDriverWait

import sys
sys.path.insert(0, str(Path(__file__).resolve().parent))
from integration_firefox import (  # noqa: E402
    ARTIFACTS,
    EXTENSION_ID,
    create_extension_xpi,
    dispatch_region_drag,
    extension_uuid_from_profile,
    pair_agent,
    run_agent,
    start_agent_bridge,
    start_test_server,
    stop_agent_bridge,
)

OUT_DIR = ARTIFACTS / "ui-review"

PRIVATE_FORM = """
const box = document.createElement('div');
box.id = 'private-box';
box.style.cssText = 'position:fixed;left:40px;top:360px;background:#fff;color:#111;padding:12px;border:1px solid #999;font:14px sans-serif';
box.innerHTML = '<div>Signed in as jane.doe@example.com</div><input type="password" value="hunter2hunter2"><div id="secret-note">Internal salary: 90 000</div>';
document.body.appendChild(box);
"""


def main() -> int:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    server, test_url = start_test_server()
    temp_dir = Path(tempfile.mkdtemp(prefix="agentsnap-ui-review-"))
    xpi_path = create_extension_xpi(temp_dir)
    extension_uuid = str(uuid.uuid4())

    options = webdriver.FirefoxOptions()
    if os.environ.get("AGENTSNAP_HEADED") != "1":
        options.add_argument("-headless")
    options.set_preference("extensions.webextensions.uuids", json.dumps({EXTENSION_ID: extension_uuid}))

    driver = None
    bridge = None
    try:
        bridge, inbox_dir, connection = start_agent_bridge(temp_dir)
        driver = webdriver.Firefox(options=options, service=Service(service_args=["--allow-system-access"]))
        driver.set_window_size(1280, 900)
        driver.install_web_extension(str(xpi_path), permanent=False)
        base = f"moz-extension://{extension_uuid_from_profile(driver, EXTENSION_ID) or extension_uuid}"
        popup_url = f"{base}/popup/popup.html"
        settings_url = f"{base}/options/options.html"
        wait = WebDriverWait(driver, 30)

        def shot(name: str, selector: str | None = None):
            time.sleep(0.4)
            path = str(OUT_DIR / f"{name}.png")
            if selector:
                driver.find_element(By.CSS_SELECTOR, selector).screenshot(path)
            else:
                driver.save_screenshot(path)

        def click(selector: str):
            wait.until(EC.element_to_be_clickable((By.CSS_SELECTOR, selector))).click()

        driver.get(test_url)
        test_handle = driver.current_window_handle
        driver.switch_to.new_window("tab")
        popup_handle = driver.current_window_handle

        driver.get(popup_url)
        wait.until(EC.visibility_of_element_located((By.ID, "welcome-text")))
        shot("01-popup-welcome", ".popup")
        driver.find_element(By.ID, "project-name").send_keys("Checkout redesign")
        click("#create-project")
        wait.until(EC.visibility_of_element_located((By.ID, "capture-element")))
        pair_agent(driver, settings_url, inbox_dir, connection)
        shot("02-settings-agent")

        driver.switch_to.window(test_handle)
        driver.execute_script(PRIVATE_FORM)
        click("[data-dock-action='zone']")
        note = driver.find_element(By.ID, "secret-note").rect
        dispatch_region_drag(driver, (int(note["x"]) - 4, int(note["y"]) - 2), (int(note["x"] + note["width"]) + 4, int(note["y"] + note["height"]) + 2))
        time.sleep(0.8)
        shot("03-zone-marked")
        ActionChains(driver).send_keys("\ue00c").perform()
        ActionChains(driver).move_to_element(driver.find_element(By.CSS_SELECTOR, "[data-dock-action='close']")).perform()
        shot("04-dock-tooltip")

        click("[data-dock-action='region']")
        shot("05-capture-banner")
        dispatch_region_drag(driver, (20, 120), (520, 480))
        wait.until(EC.visibility_of_element_located((By.CSS_SELECTOR, ".agentsnap-note-panel")))
        driver.find_element(By.CSS_SELECTOR, ".agentsnap-textarea").send_keys("The submit button overlaps the total when the modal opens.")
        shot("06-note-panel")

        click(".agentsnap-thumb-picture")
        canvas = wait.until(EC.visibility_of_element_located((By.CSS_SELECTOR, ".agentsnap-viewer-canvas")))
        for tool, x, y in (("rect", -150, -100), ("circle", 20, -40), ("arrow", -60, 60), ("hide", 90, 80)):
            click(f".agentsnap-viewer [data-value='{tool}']")
            ActionChains(driver).move_to_element_with_offset(canvas, x, y).click_and_hold().move_by_offset(90, 50).release().perform()
        shot("07-viewer-drawn")
        click(".agentsnap-viewer-done")
        shot("08-note-panel-annotated")
        click(".agentsnap-note-panel .agentsnap-button-primary")
        wait.until(lambda current: not current.find_elements(By.CSS_SELECTOR, ".agentsnap-note-panel"))

        driver.switch_to.window(popup_handle)
        driver.get(popup_url)
        wait.until(EC.visibility_of_element_located((By.CSS_SELECTOR, ".entry-item")))
        shot("09-popup-project", ".popup")
        click("#project-dropdown")
        shot("10-popup-dropdown", ".popup")
        click("#project-dropdown")
        click(".entry-edit")
        wait.until(EC.visibility_of_element_located((By.CSS_SELECTOR, ".thumb-picture img")))
        shot("11-popup-editor", ".popup")
        click("[data-add='element']")
        wait.until(EC.visibility_of_element_located((By.ID, "capture-issue-page")))
        shot("12-popup-page-choice", ".popup")

        click("#send-project-agent")
        wait.until(EC.text_to_be_present_in_element((By.ID, "status"), "sent"))
        events = [json.loads(line) for line in (inbox_dir / "events.jsonl").read_text(encoding="utf-8").splitlines()]
        payload = [event for event in events if event["type"] == "agentsnap.project.sent"][-1]
        issues = json.loads((inbox_dir / payload["payloadPath"] / "issues.json").read_text(encoding="utf-8"))
        issue_id = json.dumps(issues["issues"][0]["id"])

        for name, expression in (
            ("13-prompt-evidence", f"r.requestEvidence(dir, {issue_id}, ['console','network'], 'I need the failing request.')"),
            ("14-prompt-question", f"r.askUser(dir, {issue_id}, 'Does this also happen on mobile widths?')"),
        ):
            run_agent(inbox_dir, expression)
            driver.switch_to.window(test_handle)
            wait.until(EC.visibility_of_element_located((By.CSS_SELECTOR, ".agentsnap-prompt")))
            shot(name)
            driver.find_element(By.CSS_SELECTOR, ".agentsnap-prompt [data-answer='secondary']").click()
            time.sleep(0.5)

        run_agent(inbox_dir, f"r.updateIssue(dir, {issue_id}, 'fixed', 'Moved the total above the button.')")
        # The fix check appears on the issue's page without opening the menu.
        driver.switch_to.window(test_handle)
        wait.until(EC.visibility_of_element_located((By.CSS_SELECTOR, ".agentsnap-prompt-before img")))
        shot("15-prompt-verify-by-itself")
        click(".agentsnap-prompt-close")
        time.sleep(9)
        assert not driver.find_elements(By.CSS_SELECTOR, ".agentsnap-prompt"), "a closed fix check must stay closed"
        driver.switch_to.window(popup_handle)
        driver.get(popup_url)
        # The popup draws from cached state first; wait for the news from the bridge.
        wait.until(EC.text_to_be_present_in_element((By.CSS_SELECTOR, ".entry-act"), "Check on page"))
        shot("15-popup-fixed", ".popup")
        click(".entry-act")
        driver.switch_to.window(test_handle)
        wait.until(EC.visibility_of_element_located((By.CSS_SELECTOR, ".agentsnap-prompt-before img")))
        shot("16-prompt-verify")

        driver.switch_to.window(popup_handle)
        for section in ("projects", "capture", "privacy", "shortcuts", "help/overview", "help/evidence", "help/waking"):
            driver.get(f"{settings_url}#{section}")
            driver.refresh()
            wait.until(EC.presence_of_element_located((By.TAG_NAME, "main")))
            shot(f"17-settings-{section.replace('/', '-')}")

        print("UI review screenshots passed")
        print(f"Artifacts: {OUT_DIR}")
        return 0
    finally:
        if driver:
            driver.quit()
        if bridge:
            stop_agent_bridge(bridge)
        server.shutdown()
        server.server_close()
        shutil.rmtree(temp_dir, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
