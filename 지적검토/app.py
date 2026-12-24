from __future__ import annotations

import argparse
import errno
import json
import logging
import math
import os
import re
import secrets
import shutil
import socket
import sys
import tempfile
import threading
import time
import webbrowser
from collections import Counter
from dataclasses import dataclass, field
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import quote, urlsplit
from urllib.request import urlopen
from zipfile import ZIP_DEFLATED, ZipFile

import cadastral_core as core
import windows_profile


WEB = Path(__file__).resolve().parent
PAGES_ORIGIN = "https://jonghoonc5216.github.io"
PAGES_URL = PAGES_ORIGIN + "/codex/" + quote("지적검토") + "/"
APP_ID = "l-jijeok-pc"
APP_PROTOCOL = 2
APP_PORT = 8765
UPLOAD_LIMIT = 64 * 1024 * 1024
WORK_TTL = 2 * 60 * 60
MAX_WORKSPACES = 6
STATIC = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/style.css": ("style.css", "text/css; charset=utf-8"),
    "/app.js": ("app.js", "text/javascript; charset=utf-8"),
}
DOWNLOAD_TYPES = {
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".dxf": "application/dxf",
    ".zip": "application/zip",
}


class RequestError(Exception):
    def __init__(self, message, status=HTTPStatus.BAD_REQUEST):
        super().__init__(message)
        self.status = status


@dataclass
class Workspace:
    directory: Path
    entries: list[dict]
    summary: dict
    updated: float = field(default_factory=time.monotonic)
    files: dict[str, Path] = field(default_factory=dict)

    @property
    def dxf(self):
        return self.directory / "input.dxf"


def desktop_preferences():
    config_base = Path(os.environ.get("APPDATA") or Path.home())
    path = config_base / "CodexCadJijeokChecker" / "config.json"
    try:
        config = json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return {}
    return config if isinstance(config, dict) else {}


def text_field(data, name, limit):
    value = data.get(name, "")
    if not isinstance(value, str) or len(value) > limit:
        raise RequestError("입력값을 확인해주세요.")
    return value.strip()


def credentials(data):
    key = text_field(data, "apiKey", 500)
    domain = text_field(data, "domain", 500)
    use_default_domain = not domain and data.get("overrideDomain") is not True
    if not key and data.get("useSaved") is True:
        config = desktop_preferences()
        key = str(config.get("vworld_api_key") or "").strip()
        if use_default_domain:
            domain = str(config.get("vworld_domain") or "").strip()
    elif not key and data.get("useStored") is True:
        stored = windows_profile.read_credentials()
        key = str(stored.get("key") or "").strip()
        if use_default_domain:
            domain = str(stored.get("domain") or "").strip()
    if not key:
        raise RequestError("V-World API 키를 입력하거나 기존 설정 사용을 선택해주세요.")
    return key, domain


def redact(message, key=""):
    message = str(message)
    if key:
        message = message.replace(key, "[API 키]")
        message = message.replace(quote(key, safe=""), "[API 키]")
    return re.sub(r"https?://[^\s<>'\"]+", "[요청 주소]", message)


def output_filename(data):
    name = text_field(data, "outputName", 100) or core.DEFAULT_OUTPUT_NAME
    stem = name[:-5] if name.lower().endswith(".xlsx") else name
    if (
        not stem
        or stem != stem.strip(" .")
        or re.search(r'[<>:"/\\|?*\x00-\x1f]', stem)
        or re.fullmatch(r"(CON|PRN|AUX|NUL|COM[0-9¹²³]|LPT[0-9¹²³])(?:\..*)?", stem, re.I)
    ):
        raise RequestError("저장 파일명에 사용할 수 없는 이름이나 문자가 있습니다.")
    return f"{stem}.xlsx"


def preview_geometry(sites, parcels, entries):
    min_x = min(site["bbox"][0] for site in sites)
    min_y = min(site["bbox"][1] for site in sites)
    max_x = max(site["bbox"][2] for site in sites)
    max_y = max(site["bbox"][3] for site in sites)
    span = max(max_x - min_x, max_y - min_y)
    if not math.isfinite(span) or span <= 0:
        return None
    pad = span * 0.25
    area = (min_x - pad, min_y - pad, max_x + pad, max_y + pad)
    included = {entry["parcel_index"] for entry in entries}

    def coordinates(vertices):
        step = max(1, math.ceil(len(vertices) / 320))
        return [
            [round((x - min_x) / span, 6), round((max_y - y) / span, 6)]
            for x, y in vertices[::step]
            if math.isfinite(x) and math.isfinite(y)
        ]

    nearby = [
        (index, parcel)
        for index, parcel in enumerate(parcels)
        if index in included or core.bbox_overlap(parcel.bbox, area)
    ]
    nearby.sort(key=lambda item: item[0] not in included)
    return {
        "width": (max_x - min_x) / span,
        "height": (max_y - min_y) / span,
        "sites": [coordinates(site["vertices"]) for site in sites[:300]],
        "parcels": [
            {"points": coordinates(parcel.vertices), "included": index in included}
            for index, parcel in nearby[:700]
        ],
        "limited": len(nearby) > 700 or len(sites) > 300,
    }


class LocalServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = False

    def __init__(self, port, temp_root):
        super().__init__(("127.0.0.1", port), Handler)
        self.temp_root = temp_root
        self.workspaces: dict[str, Workspace] = {}
        self.work_lock = threading.Lock()

    def server_bind(self):
        if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()

    def expire_workspaces(self):
        cutoff = time.monotonic() - WORK_TTL
        for token, workspace in list(self.workspaces.items()):
            if workspace.updated < cutoff:
                self.remove_workspace(token)

    def remove_workspace(self, token):
        workspace = self.workspaces.pop(token)
        shutil.rmtree(workspace.directory, ignore_errors=True)

    @property
    def origin(self):
        return f"http://127.0.0.1:{self.server_port}"


class Handler(BaseHTTPRequestHandler):
    server: LocalServer

    def log_message(self, fmt, *args):
        pass

    def setup(self):
        super().setup()
        self.connection.settimeout(60)

    def respond(self, payload, status=HTTPStatus.OK):
        body = json.dumps(payload, ensure_ascii=False, allow_nan=False).encode("utf-8")
        self.send_head(status, "application/json; charset=utf-8", len(body))
        self.wfile.write(body)

    def send_head(self, status, mime, size, filename=None):
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(size))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Vary", "Origin")
        if self.headers.get("Origin") == PAGES_ORIGIN:
            self.send_header("Access-Control-Allow-Origin", PAGES_ORIGIN)
        self.send_header(
            "Content-Security-Policy",
            "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
        )
        if filename:
            self.send_header("Content-Disposition", f"attachment; filename*=UTF-8''{quote(filename, safe='')}")
        self.end_headers()

    def require_local(self):
        host = f"127.0.0.1:{self.server.server_port}"
        if self.headers.get("Host") != host:
            raise RequestError("실행 창에 표시된 주소로 접속해주세요.", HTTPStatus.FORBIDDEN)
        origin = self.headers.get("Origin")
        if origin is not None and origin not in (self.server.origin, PAGES_ORIGIN):
            raise RequestError("허용된 웹 화면에서 접속해주세요.", HTTPStatus.FORBIDDEN)

    def dispatch(self, action):
        try:
            self.require_local()
            action(urlsplit(self.path).path)
        except (BrokenPipeError, ConnectionError, TimeoutError):
            return
        except RequestError as error:
            self.respond({"error": str(error)}, error.status)
        except Exception as error:
            logging.error("요청 처리 실패 (%s)", type(error).__name__)
            self.respond({"error": "작업을 처리하지 못했습니다. 파일과 입력값을 확인한 뒤 다시 시도해주세요."},
                         HTTPStatus.INTERNAL_SERVER_ERROR)

    def do_GET(self):
        self.dispatch(self.get_route)

    def do_POST(self):
        self.dispatch(self.post_route)

    def do_OPTIONS(self):
        self.dispatch(self.preflight)

    def preflight(self, path):
        method = self.headers.get("Access-Control-Request-Method")
        if self.headers.get("Origin") != PAGES_ORIGIN or not path.startswith("/api/") or method not in ("GET", "POST"):
            raise RequestError("허용된 웹 화면에서 접속해주세요.", HTTPStatus.FORBIDDEN)
        self.send_response(HTTPStatus.NO_CONTENT)
        self.send_header("Access-Control-Allow-Origin", PAGES_ORIGIN)
        self.send_header("Access-Control-Allow-Methods", "GET, POST")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Cadastral-Request")
        self.send_header("Vary", "Origin, Access-Control-Request-Method, Access-Control-Request-Headers")
        if self.headers.get("Access-Control-Request-Private-Network") == "true":
            self.send_header("Access-Control-Allow-Private-Network", "true")
        self.end_headers()

    def get_route(self, path):
        if path in STATIC:
            name, mime = STATIC[path]
            body = (WEB / name).read_bytes()
            self.send_head(HTTPStatus.OK, mime, len(body))
            self.wfile.write(body)
            return
        if path == "/api/config":
            self.respond({
                "app": APP_ID,
                "protocol": APP_PROTOCOL,
                "savedKey": bool(desktop_preferences().get("vworld_api_key")),
                "rememberedKey": bool(windows_profile.read_credentials().get("key")),
            })
            return
        match = re.fullmatch(r"/api/work/([a-zA-Z0-9_-]{24})/files/([a-z]+)", path)
        if not match:
            raise RequestError("요청한 페이지를 찾을 수 없습니다.", HTTPStatus.NOT_FOUND)
        workspace = self.workspace(match[1])
        download = workspace.files.get(match[2])
        if not download:
            raise RequestError("다운로드할 파일이 없습니다.", HTTPStatus.NOT_FOUND)
        try:
            stream = download.open("rb")
        except FileNotFoundError:
            raise RequestError("다운로드할 파일이 만료되었습니다.", HTTPStatus.NOT_FOUND)
        with stream:
            size = os.fstat(stream.fileno()).st_size
            self.send_head(HTTPStatus.OK, DOWNLOAD_TYPES[download.suffix], size, download.name)
            shutil.copyfileobj(stream, self.wfile)

    def post_route(self, path):
        if (
            self.headers.get("Origin") not in (self.server.origin, PAGES_ORIGIN)
            or self.headers.get("X-Cadastral-Request") != "1"
        ):
            raise RequestError("로컬 웹 화면에서 작업을 시작해주세요.", HTTPStatus.FORBIDDEN)
        if path == "/api/key-preference":
            self.update_key_preference()
            return
        match = re.fullmatch(r"/api/work/([a-zA-Z0-9_-]{24})/(codes|generate)", path)
        if path != "/api/analysis" and not match:
            raise RequestError("요청한 작업을 찾을 수 없습니다.", HTTPStatus.NOT_FOUND)
        if not self.server.work_lock.acquire(blocking=False):
            raise RequestError("다른 검토 작업이 진행 중입니다. 완료 후 다시 시도해주세요.", HTTPStatus.CONFLICT)
        try:
            self.server.expire_workspaces()
            if path == "/api/analysis":
                self.analyze()
            else:
                workspace = self.workspace(match[1])
                data = self.read_json()
                if match[2] == "codes":
                    self.resolve_codes(workspace, data)
                else:
                    self.generate(match[1], workspace, data)
                workspace.updated = time.monotonic()
        finally:
            self.server.work_lock.release()

    def update_key_preference(self):
        data = self.read_json()
        enabled = data.get("remember")
        if type(enabled) is not bool:
            raise RequestError("키 저장 설정을 확인해주세요.")
        try:
            if enabled:
                windows_profile.remember_credentials(*credentials(data))
            else:
                windows_profile.forget_credentials()
        except OSError as error:
            raise RequestError("이 Windows 계정의 브이월드 키 저장 설정을 바꾸지 못했습니다.") from error
        self.respond({"rememberedKey": enabled})

    def workspace(self, token):
        workspace = self.server.workspaces.get(token)
        if workspace is None or time.monotonic() - workspace.updated > WORK_TTL:
            raise RequestError("이 작업이 만료되었습니다. DXF를 다시 분석해주세요.", HTTPStatus.NOT_FOUND)
        return workspace

    def content_length(self, limit):
        try:
            length = int(self.headers.get("Content-Length", ""))
        except ValueError:
            length = 0
        if length <= 0:
            raise RequestError("전송할 내용이 없습니다.")
        if length > limit:
            raise RequestError("전송할 파일이나 입력값이 너무 큽니다.", HTTPStatus.REQUEST_ENTITY_TOO_LARGE)
        return length

    def read_json(self):
        length = self.content_length(128 * 1024)
        try:
            data = json.loads(self.rfile.read(length))
        except (ValueError, UnicodeError):
            raise RequestError("입력값을 읽을 수 없습니다.")
        if not isinstance(data, dict):
            raise RequestError("입력값을 확인해주세요.")
        return data

    def analyze(self):
        remaining = self.content_length(UPLOAD_LIMIT)
        token = secrets.token_urlsafe(18)
        directory = self.server.temp_root / token
        directory.mkdir()
        dxf = directory / "input.dxf"
        try:
            with dxf.open("wb") as destination:
                while remaining:
                    chunk = self.rfile.read(min(remaining, 1024 * 1024))
                    if not chunk:
                        raise RequestError("DXF 전송이 중단되었습니다. 다시 시도해주세요.")
                    destination.write(chunk)
                    remaining -= len(chunk)
            components = core.read_dxf_cadastral_components(dxf)
            entries, summary = core.included_parcel_region_entries_from_dxf(dxf, components=components)
            sites, parcels, _ = components
            preview = preview_geometry(sites, parcels, entries)
            counts = Counter(entry["admin_name"] for entry in entries)
            saved_map = desktop_preferences().get("admin_code_map")
            saved_codes = core.normalize_admin_code_map(saved_map if isinstance(saved_map, dict) else {})
            regions = [
                {"name": name, "count": counts[name], "code": saved_codes.get(name, "")}
                for name in summary["admin_names"]
            ]
        except BaseException as error:
            shutil.rmtree(directory, ignore_errors=True)
            if isinstance(error, (RuntimeError, UnicodeError, ValueError)):
                raise RequestError(str(error)) from error
            raise
        if len(self.server.workspaces) >= MAX_WORKSPACES:
            oldest = min(self.server.workspaces, key=lambda key: self.server.workspaces[key].updated)
            self.server.remove_workspace(oldest)
        self.server.workspaces[token] = Workspace(directory, entries, summary)
        self.respond({"token": token, "summary": summary, "regions": regions, "preview": preview})

    def resolve_codes(self, workspace, data):
        if not workspace.summary["admin_names"]:
            raise RequestError("DXF에 행정구역이 배정된 필지가 없습니다. 행정구역 레이어와 TEXT를 확인해주세요.")
        key, domain = credentials(data)
        records, errors = core.resolve_vworld_legal_dong_codes_from_entries(workspace.entries, key, domain)
        self.respond({
            "codes": {name: record["code"] for name, record in records.items()},
            "warnings": [redact(error, key) for error in errors[:12]],
        })

    def generate(self, token, workspace, data):
        key, domain = credentials(data)
        name = output_filename(data)
        regions = workspace.summary["admin_names"]
        codes = data.get("codes", {})
        if not isinstance(codes, dict):
            raise RequestError("행정구역 코드를 확인해주세요.")
        code_map = core.normalize_admin_code_map(codes)
        if not regions or any(region not in code_map for region in regions):
            raise RequestError("행정구역마다 PNU 앞 10자리 법정동코드를 입력해주세요.")
        started = time.monotonic()
        result_dir = Path(tempfile.mkdtemp(dir=workspace.directory))
        try:
            result = core.save_new_workbook(None, result_dir, name, {
                "dxf_path": workspace.dxf,
                "vworld_api_key": key,
                "vworld_domain": domain,
                "admin_code_map": {region: code_map[region] for region in regions},
            })
            files = {
                "xlsx": result["xlsx_path"],
                "review": result["dxf"]["path"],
                "owner": result["status_maps"]["owner"]["path"],
                "land": result["status_maps"]["land_category"]["path"],
            }
            archive = result_dir / f"{Path(name).stem}_결과.zip"
            with ZipFile(archive, "w", compression=ZIP_DEFLATED) as output:
                for file in files.values():
                    output.write(file, arcname=file.name)
            files["zip"] = archive
        except BaseException as error:
            shutil.rmtree(result_dir, ignore_errors=True)
            if isinstance(error, (RuntimeError, UnicodeError, ValueError)):
                raise RequestError(redact(error, key)) from error
            raise
        old_directory = next(iter(workspace.files.values())).parent if workspace.files else None
        workspace.files = files
        if old_directory:
            shutil.rmtree(old_directory, ignore_errors=True)
        vworld = result["vworld"]
        self.respond({
            "files": {
                kind: {"name": file.name, "url": f"/api/work/{token}/files/{kind}"}
                for kind, file in files.items()
            },
            "summary": {
                "rows": result["new"]["row_count"],
                "sheets": result["new"]["sheet_count"],
                "full": result["dxf"]["full_count"],
                "partial": result["dxf"]["partial_count"],
                "lookups": vworld["requested_count"],
                "matched": vworld["record_count"],
                "elapsed": round(time.monotonic() - started, 1),
            },
            "warnings": [redact(error, key) for error in vworld.get("errors", [])],
        })


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=APP_PORT)
    parser.add_argument("--no-browser", action="store_true")
    parser.add_argument("--local", action="store_true")
    parser.add_argument("--register-only", action="store_true")
    options = parser.parse_args()
    packaged = getattr(sys, "frozen", False) and sys.platform == "win32"
    if options.register_only or (packaged and not options.no_browser and not options.local):
        if not packaged:
            parser.error("웹 실행 연결은 Windows용 L-Jijeok-PC.exe로 등록해주세요.")
        try:
            target = windows_profile.register_launcher(sys.executable)
        except (OSError, KeyError):
            parser.exit(1, "웹 실행 연결에 실패했습니다. 실행 중인 지적검토 PC 도구를 닫고 다시 시도해주세요.\n")
        if options.register_only:
            print(f"PC 도구 실행을 등록했습니다. {target}", flush=True)
            return
    if core.Workbook is None:
        parser.exit(1, "openpyxl이 필요합니다. python -m pip install -r requirements.txt\n")
    with tempfile.TemporaryDirectory(prefix="l-jijeok-") as directory:
        try:
            server = LocalServer(options.port, Path(directory))
        except OSError as error:
            if error.errno != errno.EADDRINUSE and getattr(error, "winerror", None) not in (10013, 10048):
                raise
            if options.port == APP_PORT and not options.local:
                try:
                    with urlopen(f"http://127.0.0.1:{APP_PORT}/api/config", timeout=2) as response:
                        info = json.load(response)
                        active = info.get("app") == APP_ID and info.get("protocol") == APP_PROTOCOL
                except (OSError, ValueError):
                    active = False
                if active:
                    if not options.no_browser:
                        webbrowser.open(PAGES_URL)
                    return
                parser.exit(1, "8765 포트를 사용 중인 프로그램을 닫은 뒤 다시 실행해주세요.\n")
            server = LocalServer(0, Path(directory))
        with server:
            print(f"{core.APP_NAME} 웹 실행 중 {server.origin}", flush=True)
            if not options.no_browser:
                webbrowser.open(server.origin if options.local or options.port != APP_PORT else PAGES_URL)
            try:
                server.serve_forever()
            except KeyboardInterrupt:
                pass


if __name__ == "__main__":
    main()
