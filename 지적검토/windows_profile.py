"""현재 Windows 사용자 계정의 저장 키와 웹 실행 연결을 관리한다."""

import filecmp
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile

if sys.platform == "win32":
    import winreg
    import win32crypt
    from pywintypes import error as WindowsError


SCHEME = "saman-jijeok-pc"
APP_SETTINGS = r"Software\SamAn\JijeokPC"
VWORLD_VALUE = "VWorldCredentials"
NO_PROMPT = 0x01


def read_credentials():
    if sys.platform != "win32":
        return {}
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, APP_SETTINGS) as registry:
            protected, kind = winreg.QueryValueEx(registry, VWORLD_VALUE)
        if kind != winreg.REG_BINARY:
            return {}
        _, plaintext = win32crypt.CryptUnprotectData(protected, None, None, None, NO_PROMPT)
        settings = json.loads(plaintext)
        return settings if isinstance(settings, dict) else {}
    except (OSError, ValueError, WindowsError):
        return {}


def remember_credentials(key, domain):
    if sys.platform != "win32":
        raise OSError("Windows 계정에서만 키를 저장할 수 있습니다.")
    data = json.dumps({"key": key, "domain": domain}).encode("utf-8")
    try:
        protected = win32crypt.CryptProtectData(data, "L-Jijeok V-World", None, None, None, NO_PROMPT)
    except WindowsError as error:
        raise OSError("Windows 사용자 인증 정보를 사용할 수 없습니다.") from error
    with winreg.CreateKeyEx(winreg.HKEY_CURRENT_USER, APP_SETTINGS, 0, winreg.KEY_SET_VALUE) as registry:
        winreg.SetValueEx(registry, VWORLD_VALUE, 0, winreg.REG_BINARY, protected)


def forget_credentials():
    if sys.platform != "win32":
        return
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, APP_SETTINGS, 0, winreg.KEY_SET_VALUE) as registry:
            winreg.DeleteValue(registry, VWORLD_VALUE)
    except FileNotFoundError:
        pass


def register_launcher(executable, protocol):
    executable = Path(executable).resolve(strict=True)
    local_app_data = Path(os.environ["LOCALAPPDATA"])
    folder = local_app_data / "SamAn" / "JijeokPC" / f"v{protocol}"
    folder.mkdir(parents=True, exist_ok=True)
    target = folder / "L-Jijeok-PC.exe"
    if executable != target and (not target.exists() or not filecmp.cmp(executable, target, shallow=False)):
        with tempfile.NamedTemporaryFile(dir=folder, prefix="jijeok-", delete=False) as temporary:
            staging_path = Path(temporary.name)
        try:
            shutil.copyfile(executable, staging_path)
            staging_path.replace(target)
        finally:
            staging_path.unlink(missing_ok=True)

    # 브라우저가 넘긴 주소를 실행 인수로 사용하지 않는다.
    root = f"Software\\Classes\\{SCHEME}"
    with winreg.CreateKeyEx(winreg.HKEY_CURRENT_USER, root, 0, winreg.KEY_SET_VALUE) as registry:
        winreg.SetValueEx(registry, "", 0, winreg.REG_SZ, "URL:L-Jijeok PC")
        winreg.SetValueEx(registry, "URL Protocol", 0, winreg.REG_SZ, "")
    with winreg.CreateKeyEx(winreg.HKEY_CURRENT_USER, root + r"\shell\open\command", 0, winreg.KEY_SET_VALUE) as registry:
        winreg.SetValueEx(registry, "", 0, winreg.REG_SZ, f'"{target}" --no-browser')
    return target
