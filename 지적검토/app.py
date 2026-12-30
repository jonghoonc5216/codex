from __future__ import annotations

import argparse
import errno
import json
import logging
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
from dataclasses import dataclass, field
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, urlsplit
from urllib.request import urlopen
from zipfile import ZIP_DEFLATED, ZipFile

for stream_name in ("stdout", "stderr"):
    if getattr(sys, stream_name) is None:
        setattr(sys, stream_name, open(os.devnull, "w", encoding="utf-8"))

import cadastral_core as core
from drawing_review import DrawingReview
from drawing_edits import export_cut_dxf
from facility_areas import FacilityPlan, plan_facility_areas, write_facility_workbook
import windows_profile


WEB = Path(__file__).resolve().parent
PAGES_ORIGIN = "https://jonghoonc5216.github.io"
PAGES_URL = PAGES_ORIGIN + "/codex/" + quote("지적검토") + "/"
APP_ID = "l-jijeok-pc"
APP_PROTOCOL = 6
APP_PORT = 8767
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
    review: DrawingReview
    updated: float = field(default_factory=time.monotonic)
    files: dict[str, Path] = field(default_factory=dict)
    edits: dict[str, Path] = field(default_factory=dict)
    facility_plan: FacilityPlan | None = None

    def set_edit(self, kind, path):
        old = self.edits.pop(kind, None)
        if path:
            self.edits[kind] = path
        if old:
            shutil.rmtree(old.parent, ignore_errors=True)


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
            raise RequestError("등록된 PC 도구 주소로 접속해주세요.", HTTPStatus.FORBIDDEN)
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
        download = workspace.files.get(match[2]) or workspace.edits.get(match[2])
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
        match = re.fullmatch(r"/api/work/([a-zA-Z0-9_-]{24})/(layers|rename|review|cut|codes|generate|hatch-preview|hatch-export)", path)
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
                action = match[2]
                if action == "hatch-preview":
                    self.analyze_hatches(workspace)
                else:
                    data = self.read_json()
                    if action == "layers":
                        self.update_layers(match[1], workspace, data)
                    elif action == "rename":
                        self.rename_layer(match[1], workspace, data)
                    elif action == "review":
                        self.update_review(match[1], workspace, data)
                    elif action == "cut":
                        self.cut_parcels(match[1], workspace, data)
                    elif action == "codes":
                        self.resolve_codes(workspace, data)
                    elif action == "hatch-export":
                        self.export_hatches(match[1], workspace, data)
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

    def clear_hatches(self, workspace):
        if workspace.facility_plan:
            shutil.rmtree(workspace.facility_plan.template.parent, ignore_errors=True)
            workspace.facility_plan = None
        workspace.set_edit("areas", None)

    def analyze_hatches(self, workspace):
        length = self.content_length(16 * 1024 * 1024)
        query = parse_qs(urlsplit(self.path).query)
        folder = Path(tempfile.mkdtemp(dir=workspace.directory, prefix="template-"))
        template = folder / "template.xlsx"
        try:
            template.write_bytes(self.rfile.read(length))
            scale = float(query.get("metres", ["1"])[0])
            plan = plan_facility_areas(workspace.review, template, scale, query.get("split", [""])[0])
        except Exception as error:
            shutil.rmtree(folder, ignore_errors=True)
            if isinstance(error, (RuntimeError, ValueError)):
                raise RequestError(str(error)) from error
            raise
        self.clear_hatches(workspace)
        workspace.facility_plan = plan
        self.respond(plan.preview())

    def export_hatches(self, token, workspace, data):
        if workspace.facility_plan is None:
            raise RequestError("엑셀 양식과 해치를 다시 분석해주세요.")
        folder = Path(tempfile.mkdtemp(dir=workspace.directory, prefix="areas-"))
        output = folder / "시설별_편입토지조서.xlsx"
        try:
            totals = write_facility_workbook(workspace.facility_plan, data.get("mapping"), output)
        except Exception as error:
            shutil.rmtree(folder, ignore_errors=True)
            if isinstance(error, ValueError):
                raise RequestError(str(error)) from error
            raise
        workspace.set_edit("areas", output)
        self.respond({"totals": totals, "file": {"name": output.name, "url": f"/api/work/{token}/files/areas"}})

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
            review = DrawingReview(dxf)
            if not any(layer["polylines"] for layer in review.layers):
                raise RequestError("DXF에서 대상지 경계로 쓸 폴리라인을 찾지 못했습니다.")
            review.analyze({})
        except BaseException as error:
            shutil.rmtree(directory, ignore_errors=True)
            if isinstance(error, (RuntimeError, UnicodeError, ValueError)):
                raise RequestError(str(error)) from error
            raise
        if len(self.server.workspaces) >= MAX_WORKSPACES:
            oldest = min(self.server.workspaces, key=lambda key: self.server.workspaces[key].updated)
            self.server.remove_workspace(oldest)
        workspace = Workspace(directory, review)
        self.server.workspaces[token] = workspace
        self.review_response(token, workspace, include_drawing=True)

    def review_response(self, token, workspace, *, include_drawing=False):
        saved_map = desktop_preferences().get("admin_code_map")
        saved_codes = core.normalize_admin_code_map(saved_map if isinstance(saved_map, dict) else {})
        self.respond({
            "token": token,
            **workspace.review.response(saved_codes, include_drawing),
            "editFiles": {
                kind: {"name": path.name, "url": f"/api/work/{token}/files/{kind}"}
                for kind, path in workspace.edits.items()
            },
        })

    def update_layers(self, token, workspace, data):
        roles = {field: text_field(data, field, 255) for field in workspace.review.roles if field in data}
        try:
            workspace.review.analyze(roles)
        except ValueError as error:
            raise RequestError(str(error)) from error
        self.clear_hatches(workspace)
        if not workspace.review.cuts:
            workspace.set_edit("cut", None)
        self.review_response(token, workspace, include_drawing=True)

    def rename_layer(self, token, workspace, data):
        old = text_field(data, "oldName", 255)
        new = text_field(data, "newName", 255)
        folder = Path(tempfile.mkdtemp(dir=workspace.directory, prefix="layers-"))
        path = folder / "레이어명변경.dxf"
        try:
            updated = workspace.review.rename_layer(path, old, new)
        except Exception as error:
            shutil.rmtree(folder, ignore_errors=True)
            if isinstance(error, (ValueError, UnicodeError)):
                raise RequestError(str(error)) from error
            raise
        workspace.review = updated
        self.clear_hatches(workspace)
        workspace.set_edit("drawing", path)
        if not updated.cuts:
            workspace.set_edit("cut", None)
        self.review_response(token, workspace, include_drawing=True)

    def cut_parcels(self, token, workspace, data):
        try:
            revised = workspace.review.revised_cuts(text_field(data, "action", 24), data.get("selected", []))
        except ValueError as error:
            raise RequestError(str(error)) from error
        path = None
        if revised:
            folder = Path(tempfile.mkdtemp(dir=workspace.directory, prefix="cuts-"))
            path = folder / "구역계_절단경계.dxf"
            try:
                export_cut_dxf(workspace.review.path, path, revised)
            except Exception as error:
                shutil.rmtree(folder, ignore_errors=True)
                if isinstance(error, (ValueError, UnicodeError)):
                    raise RequestError(str(error)) from error
                raise
        workspace.review.cuts = revised
        workspace.set_edit("cut", path)
        self.review_response(token, workspace)

    def update_review(self, token, workspace, data):
        action = text_field(data, "action", 24)
        admin_name = text_field(data, "adminName", 120)
        try:
            workspace.review.update(action, data.get("selected", []), admin_name)
        except ValueError as error:
            raise RequestError(str(error)) from error
        self.clear_hatches(workspace)
        self.review_response(token, workspace)

    def resolve_codes(self, workspace, data):
        entries = workspace.review.current_entries()
        if not any(entry["admin_name"] for entry in entries):
            raise RequestError("편입 필지의 행정구역명을 먼저 입력해주세요.")
        key, domain = credentials(data)
        records, errors = core.resolve_vworld_legal_dong_codes_from_entries(entries, key, domain)
        self.respond({
            "codes": {name: record["code"] for name, record in records.items()},
            "warnings": [redact(error, key) for error in errors[:12]],
        })

    def generate(self, token, workspace, data):
        key, domain = credentials(data)
        name = output_filename(data)
        entries = workspace.review.current_entries()
        summary = workspace.review.summary(entries)
        regions = summary["admin_names"]
        if not entries:
            raise RequestError("파일을 생성할 편입 필지가 없습니다.")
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
                "dxf_path": workspace.review.path,
                "vworld_api_key": key,
                "vworld_domain": domain,
                "admin_code_map": {region: code_map[region] for region in regions},
                "review_components": workspace.review.output_components(),
                "review_cuts": workspace.review.output_cuts(),
                "review_entries": entries,
                "review_summary": summary,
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
            target = windows_profile.register_launcher(sys.executable, APP_PROTOCOL)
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
                parser.exit(1, f"{APP_PORT} 포트를 사용 중인 프로그램을 닫은 뒤 다시 실행해주세요.\n")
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
