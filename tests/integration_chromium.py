#!/usr/bin/env python3
"""End-to-end Chromium verification for AgentSnap using Chrome for Testing."""

from __future__ import annotations

import base64
import functools
import hashlib
import json
import os
import re
import shutil
import struct
import subprocess
import tempfile
import threading
import time
import zipfile
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from selenium import webdriver
from selenium.common.exceptions import WebDriverException
from selenium.webdriver.common.action_chains import ActionChains
from selenium.webdriver.common.by import By
from selenium.webdriver.support import expected_conditions as EC
from selenium.webdriver.support.ui import WebDriverWait

ROOT = Path(__file__).resolve().parents[1]
ARTIFACTS = ROOT / "test-artifacts"
FIXTURE_KEY_FILE = ROOT / "tests" / "fixtures" / "chromium-test-key.txt"
GENERATED_KEY_FILE = ARTIFACTS / "chromium-test-key.txt"
PROJECT_NAME = "chromium-selenium-test-project"
ELEMENT_NOTE = "Chromium element capture verification."
REGION_NOTE = "Chromium region capture verification."
EDITED_NOTE = "Chromium edited issue note verification."
LARGE_NOTE = "Chromium large screenshot export verification."
LARGE_WIDTH = 1200
LARGE_HEIGHT = 800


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


def chrome_for_testing_candidates() -> list[Path]:
    cache = ROOT / "test-artifacts" / "chrome-for-testing" / "chrome"
    candidates = []
    if cache.is_dir():
        candidates.extend(cache.glob("win64-*/chrome-win64/chrome.exe"))
        candidates.extend(cache.glob("win32-*/chrome-win32/chrome.exe"))
        candidates.extend(cache.glob("linux-*/chrome-linux64/chrome"))
        candidates.extend(cache.glob("mac*/chrome-mac*/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"))
    for name in ("chrome-for-testing", "chromium", "chromium-browser"):
        resolved = shutil.which(name)
        if resolved:
            candidates.append(Path(resolved))
    return [path for path in candidates if path.is_file()]


def find_chrome_binary() -> Path:
    override = os.environ.get("AGENTSNAP_CHROME_BINARY")
    if override:
        path = Path(override)
        if not path.is_file():
            raise RuntimeError(f"AGENTSNAP_CHROME_BINARY does not exist: {path}")
        return path
    candidates = chrome_for_testing_candidates()
    if candidates:
        return max(candidates, key=lambda path: path.stat().st_mtime)
    raise RuntimeError(
        "Chrome for Testing or Chromium was not found. Branded Google Chrome 137+ ignores "
        "--load-extension, so install the test browser with: "
        "npx -y @puppeteer/browsers@3.3.1 install chrome@stable --path test-artifacts/chrome-for-testing"
    )


def ensure_chromium_test_key() -> Path:
    if FIXTURE_KEY_FILE.is_file():
        return FIXTURE_KEY_FILE
    ARTIFACTS.mkdir(exist_ok=True)
    if not GENERATED_KEY_FILE.is_file():
        script = (
            "const c=require('node:crypto');"
            "const {publicKey}=c.generateKeyPairSync('rsa',{modulusLength:2048,"
            "publicKeyEncoding:{type:'spki',format:'der'},"
            "privateKeyEncoding:{type:'pkcs8',format:'pem'}});"
            "process.stdout.write(publicKey.toString('base64'))"
        )
        result = subprocess.run(["node", "-e", script], cwd=ROOT, text=True, capture_output=True)
        if result.returncode != 0 or not result.stdout.strip():
            raise RuntimeError(f"Failed to generate Chromium test key:\n{result.stdout}\n{result.stderr}")
        GENERATED_KEY_FILE.write_text(f"{result.stdout.strip()}\n", encoding="utf-8")
    return GENERATED_KEY_FILE


def extension_id_from_key(key_file: Path) -> str:
    key = "".join(key_file.read_text(encoding="utf-8").split())
    digest = hashlib.sha256(base64.b64decode(key)).digest()
    alphabet = "abcdefghijklmnop"
    return "".join(alphabet[byte >> 4] + alphabet[byte & 15] for byte in digest[:16])


def build_keyed_extension(destination: Path) -> tuple[Path, str]:
    key_file = ensure_chromium_test_key()
    command = [
        "node",
        str(ROOT / "scripts" / "build-chromium.js"),
        "--out-dir",
        str(destination),
        "--key-file",
        str(key_file),
    ]
    result = subprocess.run(command, cwd=ROOT, text=True, capture_output=True)
    if result.returncode != 0:
        raise RuntimeError(f"Chromium package build failed:\n{result.stdout}\n{result.stderr}")
    matches = sorted(destination.glob("agentsnap-*-chromium"))
    extension_dirs = [path for path in matches if path.is_dir()]
    if not extension_dirs:
        raise RuntimeError(f"Chromium package directory missing in {destination}")
    return extension_dirs[-1], extension_id_from_key(key_file)


def wait_for_text(driver, locator, expected: str, timeout: float = 10):
    WebDriverWait(driver, timeout).until(
        lambda current: expected in current.find_element(*locator).text
    )


def wait_for_download(download_dir: Path, timeout: float = 20) -> Path:
    deadline = time.time() + timeout
    while time.time() < deadline:
        complete = sorted(download_dir.glob("*.zip"))
        partial = list(download_dir.glob("*.crdownload")) + list(download_dir.glob("*.part"))
        if complete and not partial:
            return complete[-1]
        time.sleep(0.25)
    raise TimeoutError(f"No completed zip download appeared in {download_dir}")


def valid_handle(driver, handle: str) -> bool:
    return handle in driver.window_handles


def open_popup(driver, popup_url: str):
    driver.switch_to.new_window("tab")
    handle = driver.current_window_handle
    driver.get(popup_url)
    WebDriverWait(driver, 10).until(
        EC.presence_of_element_located((By.ID, "create-project"))
    )
    return handle


def switch_to_test_tab(driver, test_handle: str):
    time.sleep(0.3)
    driver.switch_to.window(test_handle)


def fill_and_save_capture(driver, note: str):
    wait = WebDriverWait(driver, 10)
    textarea = wait.until(
        EC.visibility_of_element_located((By.CSS_SELECTOR, ".agentsnap-textarea"))
    )
    textarea.send_keys(note)
    driver.find_element(By.CSS_SELECTOR, ".agentsnap-button-primary").click()
    wait.until(
        lambda current: not current.find_elements(By.CSS_SELECTOR, ".agentsnap-note-panel")
    )
    time.sleep(0.5)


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


def draw_on_first_thumbnail(driver):
    """Open the pending capture in the viewer and draw a rectangle on it."""
    wait = WebDriverWait(driver, 10)
    wait.until(EC.element_to_be_clickable((By.CSS_SELECTOR, ".agentsnap-thumb-picture"))).click()
    canvas = wait.until(EC.visibility_of_element_located((By.CSS_SELECTOR, ".agentsnap-viewer-canvas")))
    driver.find_element(By.CSS_SELECTOR, ".agentsnap-viewer [data-value='rect']").click()
    ActionChains(driver).move_to_element_with_offset(canvas, -60, -40).click_and_hold().move_by_offset(120, 80).release().perform()
    driver.find_element(By.CSS_SELECTOR, ".agentsnap-viewer-done").click()
    wait.until(lambda current: not current.find_elements(By.CSS_SELECTOR, ".agentsnap-viewer"))


def turn_on_evidence(driver, *kinds: str):
    wait = WebDriverWait(driver, 10)
    for kind in kinds:
        chip = wait.until(EC.element_to_be_clickable((By.CSS_SELECTOR, f".agentsnap-chip[data-kind='{kind}']")))
        assert chip.get_attribute("aria-pressed") == "false", f"{kind} should be off by default"
        chip.click()
        assert chip.get_attribute("aria-pressed") == "true", f"{kind} did not turn on"


def click_dock_button(driver, action: str):
    wait = WebDriverWait(driver, 10)
    wait.until(EC.visibility_of_element_located((By.CSS_SELECTOR, ".agentsnap-dock")))
    button = driver.find_element(By.CSS_SELECTOR, f"[data-dock-action='{action}']")
    button.click()


def service_worker_target_present(driver, extension_id: str) -> bool:
    targets = driver.execute_cdp_cmd("Target.getTargets", {})
    expected_prefix = f"chrome-extension://{extension_id}/background/service-worker.js"
    return any(
        target.get("type") == "service_worker" and target.get("url", "").startswith(expected_prefix)
        for target in targets.get("targetInfos", [])
    )


def wait_for_service_worker(driver, extension_id: str, timeout: float = 10):
    deadline = time.time() + timeout
    while time.time() < deadline:
        if service_worker_target_present(driver, extension_id):
            return
        time.sleep(0.25)
    raise TimeoutError("AgentSnap Chromium service worker target did not appear")


def edit_first_entry_note(driver, note: str):
    wait = WebDriverWait(driver, 10)
    wait.until(EC.element_to_be_clickable((By.CSS_SELECTOR, ".entry-edit"))).click()
    textarea = wait.until(EC.visibility_of_element_located((By.CSS_SELECTOR, ".entry-editor-textarea")))
    textarea.clear()
    textarea.send_keys(note)
    driver.find_element(By.CSS_SELECTOR, ".entry-editor-actions .button-primary").click()
    wait.until(lambda current: not current.find_elements(By.CSS_SELECTOR, ".entry-editor-textarea"))
    wait_for_text(driver, (By.ID, "status"), "Issue updated.", 10)


def add_large_synthetic_capture(driver, note: str) -> int:
    """Save a noisy multi-megabyte PNG capture through the real extension message path."""
    result = driver.execute_async_script(
        """
        const done = arguments[arguments.length - 1];
        const note = arguments[0];
        const width = arguments[1];
        const height = arguments[2];
        try {
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const context = canvas.getContext('2d');
          const image = context.createImageData(width, height);
          let seed = 0x24597854;
          for (let index = 0; index < image.data.length; index += 4) {
            seed = (seed * 1664525 + 1013904223) >>> 0;
            image.data[index] = seed & 255;
            image.data[index + 1] = (seed >> 8) & 255;
            image.data[index + 2] = (seed >> 16) & 255;
            image.data[index + 3] = 255;
          }
          context.putImageData(image, 0, 0);
          const capturedAt = new Date().toISOString();
          const capture = {
            type: 'region',
            url: 'http://127.0.0.1/tests/fixtures/test-page.html',
            pageTitle: 'Synthetic large export capture',
            capturedAt,
            rect: { x: 0, y: 0, width, height },
            viewport: { width, height, scrollX: 0, scrollY: 0, devicePixelRatio: 1 },
            element: null,
            environment: {
              browserName: '',
              browserVersion: '',
              userAgent: navigator.userAgent,
              platform: navigator.platform,
              language: navigator.language,
              languages: [],
              timezone: 'UTC',
              prefersColorScheme: 'dark',
              online: navigator.onLine,
              viewport: { width, height, scrollX: 0, scrollY: 0, devicePixelRatio: 1 },
              capturedAt
            },
            diagnostics: null,
            screenshotDataUrl: canvas.toDataURL('image/png'),
            screenshotError: null
          };
          const screenshotLength = capture.screenshotDataUrl.length;
          browser.runtime.sendMessage({
            type: 'agentsnap:save-capture',
            payload: { note, captures: [capture] }
          }).then(
            (response) => done({ response, screenshotLength }),
            (error) => done({ error: String(error && error.message ? error.message : error), screenshotLength })
          );
        } catch (error) {
          done({ error: String(error && error.message ? error.message : error), screenshotLength: 0 });
        }
        """,
        note,
        LARGE_WIDTH,
        LARGE_HEIGHT,
    )
    response = (result or {}).get("response") or {}
    screenshot_length = int((result or {}).get("screenshotLength") or 0)
    assert response.get("ok"), f"large synthetic capture was not saved: {result}"
    assert screenshot_length > 2_000_000, f"synthetic screenshot was not large enough: {screenshot_length}"
    return screenshot_length


def png_size(data: bytes) -> tuple[int, int]:
    if not data.startswith(b"\x89PNG\r\n\x1a\n"):
        raise AssertionError("asset is not a PNG")
    return struct.unpack(">II", data[16:24])


def validate_export(zip_path: Path):
    with zipfile.ZipFile(zip_path) as archive:
        names = archive.namelist()
        markdown_names = [name for name in names if name.endswith("/ISSUES.md")]
        assert markdown_names, f"ISSUES.md missing from export: {names}"
        root_name = markdown_names[0].split("/")[0]
        for suffix in ("ISSUES.md", "issues.json", "AGENT_PROMPT.md", "FIX_PROCESS.md"):
            assert f"{root_name}/{suffix}" in names, f"{suffix} missing from export"
        markdown = archive.read(markdown_names[0]).decode("utf-8")
        assert ELEMENT_NOTE in markdown
        assert EDITED_NOTE in markdown
        assert LARGE_NOTE in markdown
        assert "### Capture 1: element" in markdown
        assert "### Capture 1: region" in markdown

        asset_names = [name for name in names if name.startswith(f"{root_name}/assets/")]
        assert len(asset_names) == 4, f"Expected three screenshots and one original, got {asset_names}"
        assert sum(name.endswith("-original.png") for name in asset_names) == 1, asset_names
        asset_sizes = {}
        large_dimensions = []
        for asset in asset_names:
            data = archive.read(asset)
            width, height = png_size(data)
            asset_sizes[asset] = len(data)
            assert width > 5 and height > 5, f"{asset} has invalid dimensions {(width, height)}"
            assert len(data) > 500, f"{asset} looks too small to be a real screenshot"
            if len(data) > 2_000_000:
                large_dimensions.append((width, height))
        assert (LARGE_WIDTH, LARGE_HEIGHT) in large_dimensions, (
            f"large screenshot asset missing or truncated: {asset_sizes}"
        )

        issues_data = json.loads(archive.read(f"{root_name}/issues.json").decode("utf-8"))
        assert issues_data["schemaVersion"] == 1
        assert issues_data["project"]["name"] == PROJECT_NAME
        assert len(issues_data["issues"]) == 3
        issue_notes = {issue["userNote"] for issue in issues_data["issues"]}
        assert issue_notes == {ELEMENT_NOTE, EDITED_NOTE, LARGE_NOTE}, issue_notes
        captures = [capture for issue in issues_data["issues"] for capture in issue["captures"]]
        assert len(captures) == 3
        capture_types = [capture["type"] for capture in captures]
        assert capture_types.count("element") == 1
        assert capture_types.count("region") == 2

        element_capture = next(capture for capture in captures if capture["type"] == "element")
        assert element_capture["element"].get("computedStyle") is None, "CSS must be left out by default"
        assert not element_capture["element"].get("outerHtmlSnippet"), "HTML must be left out by default"
        environment = element_capture.get("environment") or {}
        browser_name = environment.get("browserName", "")
        assert re.search(r"chrom", browser_name, re.IGNORECASE), f"not a Chromium browser name: {environment}"
        assert environment.get("browserVersion"), f"browser version missing: {environment}"
        assert environment.get("userAgent"), "user agent missing"

        diagnostics_text = json.dumps([capture.get("diagnostics") for capture in captures])
        assert "AgentSnap fixture uncaught error" in diagnostics_text, diagnostics_text[:800]
        assert "AgentSnap fixture console error" in diagnostics_text, diagnostics_text[:800]
        assert "definitely-missing-resource" in diagnostics_text, diagnostics_text[:800]
        assert "fixture-secret-value" not in diagnostics_text, "sensitive token was not redacted"
        assert "fixture-key-value" not in diagnostics_text, "sensitive key was not redacted"
        return asset_names


def main() -> int:
    ARTIFACTS.mkdir(exist_ok=True)
    server, test_url = start_test_server()
    temp_dir = Path(tempfile.mkdtemp(prefix="agentsnap-chromium-test-"))
    download_dir = temp_dir / "downloads"
    download_dir.mkdir()
    extension_dir, extension_id = build_keyed_extension(temp_dir / "chromium-build")
    popup_url = f"chrome-extension://{extension_id}/popup/popup.html"

    options = webdriver.ChromeOptions()
    options.binary_location = str(find_chrome_binary())
    if os.environ.get("AGENTSNAP_HEADED") != "1":
        options.add_argument("--headless=new")
    options.add_argument(f"--user-data-dir={temp_dir / 'chrome-profile'}")
    options.add_argument(f"--load-extension={extension_dir}")
    options.add_argument("--no-first-run")
    options.add_argument("--no-default-browser-check")
    options.add_argument("--disable-component-extensions-with-background-pages")
    options.add_experimental_option("prefs", {
        "download.default_directory": str(download_dir),
        "download.prompt_for_download": False,
        "download.directory_upgrade": True,
        "safebrowsing.enabled": False,
    })

    driver = None
    try:
        driver = webdriver.Chrome(options=options)
        driver.set_window_size(1280, 900)
        wait_for_service_worker(driver, extension_id)

        driver.get(test_url)
        test_handle = driver.current_window_handle
        driver.save_screenshot(str(ARTIFACTS / "chromium-01-test-page.png"))

        popup_handle = open_popup(driver, popup_url)
        assert driver.find_element(By.ID, "welcome-text").is_displayed(), "popup welcome state is not visible"
        wait = WebDriverWait(driver, 10)
        project_input = wait.until(EC.visibility_of_element_located((By.ID, "project-name")))
        project_input.send_keys(PROJECT_NAME)
        driver.find_element(By.ID, "create-project").click()
        wait_for_text(driver, (By.ID, "active-project-meta"), "0 issues", 10)

        driver.find_element(By.ID, "capture-element").click()
        switch_to_test_tab(driver, test_handle)
        target = wait.until(EC.element_to_be_clickable((By.CSS_SELECTOR, "[data-testid='clipped-submit']")))
        target.click()
        turn_on_evidence(driver, "console", "network", "environment")
        fill_and_save_capture(driver, ELEMENT_NOTE)

        click_dock_button(driver, "region")
        dispatch_region_drag(driver, (45, 130), (390, 330))
        draw_on_first_thumbnail(driver)
        fill_and_save_capture(driver, REGION_NOTE)
        driver.save_screenshot(str(ARTIFACTS / "chromium-02-after-captures.png"))

        if not valid_handle(driver, popup_handle):
            popup_handle = open_popup(driver, popup_url)
        driver.switch_to.window(popup_handle)
        driver.get(popup_url)
        wait_for_text(driver, (By.ID, "entry-count"), "2", 10)
        edit_first_entry_note(driver, EDITED_NOTE)
        driver.save_screenshot(str(ARTIFACTS / "chromium-03-popup-edited.png"))
        large_screenshot_length = add_large_synthetic_capture(driver, LARGE_NOTE)

        driver.get(f"chrome-extension://{extension_id}/options/options.html#projects")
        wait.until(EC.visibility_of_element_located((By.CSS_SELECTOR, "[data-project-id]")))
        driver.save_screenshot(str(ARTIFACTS / "chromium-04-settings.png"))

        switch_to_test_tab(driver, test_handle)
        click_dock_button(driver, "close")
        wait.until(lambda current: not current.find_elements(By.CSS_SELECTOR, ".agentsnap-dock"))
        driver.switch_to.window(popup_handle)
        driver.get(popup_url)
        toggle = wait.until(EC.element_to_be_clickable((By.ID, "toggle-dock")))
        wait.until(lambda _current: toggle.get_attribute("aria-pressed") == "false")
        toggle.click()

        switch_to_test_tab(driver, test_handle)
        click_dock_button(driver, "export")
        zip_path = wait_for_download(download_dir)
        assets = validate_export(zip_path)
        wait_for_service_worker(driver, extension_id)
        shutil.copy2(zip_path, ARTIFACTS / zip_path.name)

        print("Chromium integration test passed")
        print(f"Browser: {driver.capabilities.get('browserVersion')}")
        print(f"Export validated: {zip_path.name}")
        print(f"Large screenshot data-url length: {large_screenshot_length}")
        print(f"Assets validated: {', '.join(assets)}")
        print(f"Artifacts: {ARTIFACTS}")
        return 0
    except Exception as error:
        if driver:
            try:
                driver.save_screenshot(str(ARTIFACTS / "chromium-failure.png"))
            except WebDriverException:
                pass
        print(f"Chromium integration test failed: {error}")
        raise
    finally:
        if driver:
            driver.quit()
        server.shutdown()
        server.server_close()
        shutil.rmtree(temp_dir, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
