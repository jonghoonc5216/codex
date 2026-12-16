"""Generate the Pages state from the desktop app's bundled public registry."""
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
import json
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from threading import Thread


ROOT = Path(__file__).resolve().parents[1]


def read_public_state():
    with TemporaryDirectory(prefix="budget-public-state-") as directory:
        os.environ["BUDGET_DATA_DIR"] = directory
        sys.path.insert(0, str(ROOT / "pc" / "budget_search"))
        from app import db
        from app.main import Handler

        db.init()
        with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
            server.timeout = 15
            request = Thread(target=server.handle_request)
            request.start()
            connection = HTTPConnection("127.0.0.1", server.server_port, timeout=15)
            try:
                connection.request("GET", "/api/state")
                response = connection.getresponse()
                if response.status != 200:
                    raise RuntimeError(f"Could not read the bundled registry: HTTP {response.status}")
                state = json.load(response)
            finally:
                connection.close()
                request.join()

        for key in ("token", "data_dir"):
            state.pop(key)
        for key in ("documents", "jobs", "runs", "task_states"):
            if state[key]:
                raise RuntimeError(f"The seed contains unexpected local data in {key}")
        return state


if __name__ == "__main__":
    output = ROOT / "catalog" / "public-state.json"
    snapshot = read_public_state()
    output.write_text(json.dumps(snapshot, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    print(f"{sum(agency['active'] for agency in snapshot['agencies'])} active agencies")
