import tempfile
import unittest
from contextlib import contextmanager
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import app
import remote_hosts


class WebEditorTests(unittest.TestCase):
    def test_resolve_safe_path_blocks_traversal(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            safe = app.resolve_safe_path("rules/direct.list", root)
            self.assertEqual(safe, root / "rules" / "direct.list")
            # Path normalization clamps leading .. inside root or rejects escape
            clamped = app.resolve_safe_path("../../etc/passwd", root)
            self.assertTrue(root in clamped.parents or clamped == root)

    def test_validate_json_and_rules(self):
        ok_json = app.validate_content("test.json", '{"a": 1}')
        self.assertTrue(ok_json["valid"])

        bad_json = app.validate_content("test.json", '{"a": }')
        self.assertFalse(bad_json["valid"])
        self.assertEqual(bad_json["line"], 1)

        rules_res = app.validate_content(
            "direct.list",
            "# comment\nDOMAIN-SUFFIX,example.com\nDOMAIN-SUFFIX, example.com\n",
        )
        self.assertTrue(rules_res["valid"])
        self.assertTrue(rules_res["warning"])
        self.assertEqual(rules_res["stats"]["duplicate_count"], 1)

    def test_deduplicate_rules(self):
        raw = "# header\nDOMAIN,a.com\nDOMAIN,b.com\nDOMAIN, a.com\n"
        deduped, removed = app.deduplicate_rules(raw, sort_rules=False)
        self.assertEqual(removed, 1)
        self.assertEqual(deduped, "# header\nDOMAIN,a.com\nDOMAIN,b.com\n")

        sorted_dedup, removed2 = app.deduplicate_rules(
            "# header\nDOMAIN,z.com\nDOMAIN,a.com\nDOMAIN,z.com\n",
            sort_rules=True,
        )
        self.assertEqual(removed2, 1)
        self.assertEqual(sorted_dedup, "# header\n\nDOMAIN,a.com\nDOMAIN,z.com\n")

    def test_search_in_workspace(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            (root / "a.yaml").write_text("mode: rule\nlog-level: info\n", encoding="utf-8")
            (root / "b.list").write_text("DOMAIN-SUFFIX,apple.com\n", encoding="utf-8")
            hits = app.search_in_workspace(root, "apple.com")
            self.assertEqual(len(hits), 1)
            self.assertEqual(hits[0]["path"], "b.list")
            self.assertEqual(hits[0]["line"], 1)

    def test_single_file_host_config_and_rw(self):
        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp).resolve()
            with self.assertRaises(ValueError):
                remote_hosts.upsert_host(
                    data_dir,
                    {
                        "name": "BadFile",
                        "host": "127.0.0.1",
                        "username": "root",
                        "target_type": "file",
                        "root_dir": "/",
                    },
                )

            saved = remote_hosts.upsert_host(
                data_dir,
                {
                    "name": "ClashCfg",
                    "host": "192.168.1.1",
                    "username": "root",
                    "password": "secret",
                    "target_type": "file",
                    "root_dir": "/etc/openclash/config.yaml",
                    "ignore_paths": "ignored_dir",
                },
            )
            self.assertEqual(saved["target_type"], "file")
            self.assertEqual(saved["ignore_paths"], [])
            listed = remote_hosts.list_hosts(data_dir)
            self.assertEqual(listed[0]["target_type"], "file")

            class FakeSFTP:
                def __init__(self, mode, data=b"port: 7890\n"):
                    self.mode = mode
                    self.data = data

                def stat(self, _path):
                    return SimpleNamespace(st_mode=self.mode, st_size=len(self.data), st_mtime=100)

                def open(self, _path, mode="rb"):
                    sftp = self

                    class _File:
                        def __enter__(self_f):
                            return self_f

                        def __exit__(self_f, *args):
                            return False

                        def read(self_f):
                            return sftp.data

                        def write(self_f, raw):
                            sftp.data = raw

                    return _File()

            @contextmanager
            def fake_session_file(_cfg):
                yield FakeSFTP(0o100644)

            @contextmanager
            def fake_session_dir(_cfg):
                yield FakeSFTP(0o040755)

            cfg = remote_hosts.get_host_by_id(data_dir, saved["id"])
            with patch("remote_hosts.open_sftp_session", fake_session_file):
                res = remote_hosts.test_remote_host(cfg)
                self.assertTrue(res["ok"])
                content, norm_rel = remote_hosts.read_remote_file(cfg, "")
                self.assertEqual(norm_rel, "config.yaml")
                self.assertIn("port: 7890", content)

                old_content, w_rel = remote_hosts.write_remote_file(cfg, "", "port: 7891\n")
                self.assertEqual(w_rel, "config.yaml")
                self.assertEqual(old_content, "port: 7890\n")

            with patch("remote_hosts.open_sftp_session", fake_session_dir):
                with self.assertRaises(ValueError):
                    remote_hosts.test_remote_host(cfg)

    def test_pin_remote_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp).resolve()
            dir_host = remote_hosts.upsert_host(
                data_dir,
                {
                    "name": "Router",
                    "host": "192.168.1.1",
                    "port": 2222,
                    "username": "admin",
                    "password": "pw",
                    "target_type": "dir",
                    "root_dir": "/etc/openclash",
                },
            )
            pinned, created = remote_hosts.pin_remote_file(data_dir, dir_host["id"], "sub/config.yaml")
            self.assertTrue(created)
            self.assertEqual(pinned["target_type"], "file")
            self.assertEqual(pinned["root_dir"], "/etc/openclash/sub/config.yaml")
            self.assertEqual(pinned["name"], "config.yaml")
            self.assertEqual(pinned["port"], 2222)

            pinned_again, created_again = remote_hosts.pin_remote_file(data_dir, dir_host["id"], "sub/config.yaml")
            self.assertFalse(created_again)
            self.assertEqual(pinned_again["id"], pinned["id"])

            with self.assertRaises(ValueError):
                remote_hosts.pin_remote_file(data_dir, dir_host["id"], "")

    def test_copy_host_inherits_credentials(self):
        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp).resolve()
            src = remote_hosts.upsert_host(
                data_dir,
                {
                    "name": "mihomo",
                    "host": "192.168.2.254",
                    "username": "root",
                    "password": "secret123",
                    "target_type": "dir",
                    "root_dir": "/etc/mihomo",
                },
            )
            copied = remote_hosts.upsert_host(
                data_dir,
                {
                    "id": "",
                    "copy_from_id": src["id"],
                    "name": "mihomo-cfg",
                    "host": "192.168.2.254",
                    "username": "root",
                    "password": "",
                    "target_type": "file",
                    "root_dir": "/etc/mihomo/config.yaml",
                },
            )
            self.assertNotEqual(copied["id"], src["id"])
            self.assertEqual(copied["target_type"], "file")
            raw_src = remote_hosts.get_host_by_id(data_dir, src["id"])
            raw_copied = remote_hosts.get_host_by_id(data_dir, copied["id"])
            self.assertEqual(raw_src["root_dir"], "/etc/mihomo")
            self.assertEqual(raw_copied["password"], "secret123")

            test_cfg = remote_hosts.resolve_test_host_cfg(
                data_dir,
                {
                    "id": "",
                    "copy_from_id": src["id"],
                    "name": "mihomo-test",
                    "host": "192.168.2.254",
                    "username": "root",
                    "password": "",
                    "target_type": "file",
                    "root_dir": "/etc/mihomo/config.yaml",
                },
            )
            self.assertEqual(test_cfg["password"], "secret123")

    def test_is_allowed_file(self):
        self.assertTrue(app.is_allowed_file(Path("server.acl")))
        self.assertTrue(app.is_allowed_file(Path("mihomo.service")))
        self.assertTrue(app.is_allowed_file(Path(".env")))
        self.assertFalse(app.is_allowed_file(Path("Country.mmdb")))
        self.assertFalse(app.is_allowed_file(Path("geoip.dat")))
        self.assertFalse(app.is_allowed_file(Path("rules.mrs")))
        self.assertFalse(app.is_allowed_file(Path("a.png")))
        self.assertFalse(app.is_allowed_file(Path("archive.tar.gz")))
        self.assertFalse(app.is_allowed_file(Path(".hidden")))

    def test_local_workspace_guard_and_single_file_history_norm(self):
        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp).resolve()
            with patch.dict("os.environ", {"ENABLE_LOCAL_WORKSPACE": "false"}):
                with self.assertRaises(ValueError):
                    app._require_local_workspace_enabled()

            saved = remote_hosts.upsert_host(
                data_dir,
                {
                    "name": "Single",
                    "host": "192.168.1.2",
                    "username": "root",
                    "password": "pw",
                    "target_type": "file",
                    "root_dir": "/etc/mihomo/config.yaml",
                },
            )
            norm_rel, target = app._normalize_rel_for_host(data_dir, "", host_id=saved["id"])
            self.assertEqual(norm_rel, "config.yaml")
            self.assertIsNone(target)

    def test_history_snapshot_locking_and_clear_protection(self):
        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp).resolve()
            with patch.dict("os.environ", {"ENABLE_LOCAL_WORKSPACE": "true", "HISTORY_MAX_VERSIONS": "2"}):
                target = data_dir / "services.yaml"
                target.write_text("v1\n", encoding="utf-8")
                v1 = app.create_history_snapshot(data_dir, target, new_content="v2\n")
                self.assertIsNotNone(v1)
                target.write_text("v2\n", encoding="utf-8")
                v2 = app.create_history_snapshot(data_dir, target, new_content="v3\n")
                self.assertIsNotNone(v2)

                app.set_history_snapshot_lock(data_dir, "services.yaml", v1, True)
                versions = app.list_history_snapshots(data_dir, "services.yaml")
                lock_map = {item["version"]: item["locked"] for item in versions}
                self.assertTrue(lock_map[v1])
                self.assertFalse(lock_map[v2])

                # Creating more snapshots than HISTORY_MAX_VERSIONS=2 must keep locked v1
                target.write_text("v3\n", encoding="utf-8")
                v3 = app.create_history_snapshot(data_dir, target, new_content="v4\n")
                target.write_text("v4\n", encoding="utf-8")
                v4 = app.create_history_snapshot(data_dir, target, new_content="v5\n")
                after_prune = {item["version"] for item in app.list_history_snapshots(data_dir, "services.yaml")}
                self.assertIn(v1, after_prune)
                self.assertIn(v3, after_prune)
                self.assertIn(v4, after_prune)
                self.assertNotIn(v2, after_prune)

                # Single delete on locked version must fail
                with self.assertRaises(ValueError):
                    app.delete_history_snapshot(data_dir, "services.yaml", version=v1)

                # Clear all must skip locked v1 and delete unlocked v3, v4
                deleted, skipped = app.delete_history_snapshot(data_dir, "services.yaml", version=None)
                self.assertEqual(deleted, 2)
                self.assertEqual(skipped, 1)
                remaining = app.list_history_snapshots(data_dir, "services.yaml")
                self.assertEqual([item["version"] for item in remaining], [v1])
                self.assertTrue(remaining[0]["locked"])

    def test_no_undefined_names_in_backend_modules(self):
        import ast
        import builtins

        builtin_names = set(dir(builtins))
        root = Path(__file__).resolve().parent.parent
        for name in ["app.py", "workspace.py", "content_tools.py", "git_update.py", "remote_hosts.py"]:
            src = (root / name).read_text(encoding="utf-8")
            tree = ast.parse(src, filename=name)
            defined = set(builtin_names) | {"__file__", "__name__", "__doc__"}
            for node in ast.walk(tree):
                if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                    defined.add(node.name)
                elif isinstance(node, (ast.Import, ast.ImportFrom)):
                    for alias in node.names:
                        defined.add(alias.asname or alias.name.split(".")[0])
                elif isinstance(node, ast.Name) and isinstance(node.ctx, (ast.Store, ast.Del)):
                    defined.add(node.id)
                elif isinstance(node, ast.ExceptHandler) and node.name:
                    defined.add(node.name)
                elif isinstance(node, ast.arg):
                    defined.add(node.arg)
            missing = [
                (node.lineno, node.id)
                for node in ast.walk(tree)
                if isinstance(node, ast.Name) and isinstance(node.ctx, ast.Load) and node.id not in defined
            ]
            self.assertEqual(missing, [], f"Undefined names in {name}: {missing}")

    def test_remote_tree_bfs_does_not_truncate_siblings(self):
        import stat
        from contextlib import contextmanager
        from types import SimpleNamespace

        def make_attr(name, is_dir=False):
            mode = stat.S_IFDIR if is_dir else stat.S_IFREG
            return SimpleNamespace(filename=name, st_mode=mode, st_size=10, st_mtime=0)

        fake_fs = {
            "/root": [make_attr("openwrt", True), make_attr("tgbot", True), make_attr("note.txt", False)],
            "/root/openwrt": [make_attr(f"f{i:04d}.conf", False) for i in range(2000)],
            "/root/tgbot": [make_attr("bot.py", False)],
        }

        class FakeSftp:
            def listdir_attr(self, path):
                return fake_fs[path]

        @contextmanager
        def fake_session(_cfg):
            yield FakeSftp()

        cfg = {"target_type": "dir", "root_dir": "/root"}
        with patch.object(remote_hosts, "open_sftp_session", fake_session):
            tree = remote_hosts.build_remote_file_tree(cfg, set(), lambda _p: True)

        names = [item["name"] for item in tree]
        self.assertEqual(names, ["openwrt", "tgbot", "note.txt"])
        tgbot_node = next(item for item in tree if item["name"] == "tgbot")
        self.assertEqual([c["name"] for c in tgbot_node["children"]], ["bot.py"])

    def test_remote_history_shared_across_host_entries_and_migrates_legacy(self):
        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp).resolve()
            file_host = remote_hosts.upsert_host(
                data_dir,
                {
                    "name": "services.yaml",
                    "host": "192.168.2.250",
                    "port": 22,
                    "username": "root",
                    "password": "pw",
                    "target_type": "file",
                    "root_dir": "/docker/homepage/config/services.yaml",
                },
            )
            dir_host = remote_hosts.upsert_host(
                data_dir,
                {
                    "name": "homepage",
                    "host": "192.168.2.250",
                    "port": 22,
                    "username": "root",
                    "password": "pw",
                    "target_type": "dir",
                    "root_dir": "/docker/homepage",
                },
            )

            # Simulate legacy snapshot + lock under file_host's old .history/<host_id>/ directory
            legacy_dir = data_dir / ".history" / file_host["id"]
            legacy_dir.mkdir(parents=True, exist_ok=True)
            (legacy_dir / "services.yaml.20261208_100000").write_text("legacy\n", encoding="utf-8")
            (legacy_dir / "services.yaml.locks.json").write_text('["20261208_100000"]', encoding="utf-8")

            # Listing via dir_host migrates legacy snapshot + lock and returns it
            listed = app.list_history_snapshots(data_dir, "config/services.yaml", host_id=dir_host["id"])
            self.assertEqual([v["version"] for v in listed], ["20261208_100000"])
            self.assertTrue(listed[0]["locked"])

            # Create a new snapshot via dir_host, delete dir_host, recreate with wider root_dir=/docker
            v_new = app.create_history_snapshot_from_content(
                data_dir, "config/services.yaml", "v2\n", new_content="v3\n", host_id=dir_host["id"]
            )
            self.assertIsNotNone(v_new)
            remote_hosts.delete_host(data_dir, dir_host["id"])
            dir_host2 = remote_hosts.upsert_host(
                data_dir,
                {
                    "name": "docker",
                    "host": "192.168.2.250",
                    "port": 22,
                    "username": "root",
                    "password": "pw",
                    "target_type": "dir",
                    "root_dir": "/docker",
                },
            )
            listed2 = app.list_history_snapshots(data_dir, "homepage/config/services.yaml", host_id=dir_host2["id"])
            self.assertEqual({v["version"] for v in listed2}, {"20261208_100000", v_new})

    def test_remote_file_size_limit(self):
        cfg = {
            "id": "h1",
            "host": "127.0.0.1",
            "port": 22,
            "username": "root",
            "auth_type": "password",
            "password": "pw",
            "target_type": "file",
            "root_dir": "/etc/big.yaml",
        }

        class BigFileSFTP:
            def stat(self, _path):
                return SimpleNamespace(st_mode=0o100644, st_size=11 * 1024 * 1024, st_mtime=100)

        @contextmanager
        def fake_session(_cfg):
            yield BigFileSFTP()

        with patch("remote_hosts.open_sftp_session", fake_session):
            with patch.dict("os.environ", {"MAX_FILE_SIZE_MB": "10"}):
                with self.assertRaises(ValueError) as ctx:
                    remote_hosts.read_remote_file(cfg, "")
                self.assertIn("超过编辑上限", str(ctx.exception))

    def test_shell_validation_timeout_graceful(self):
        with patch("shutil.which", return_value="/bin/sh"):
            with patch("subprocess.run", side_effect=app.subprocess.TimeoutExpired(cmd=["sh", "-n"], timeout=5)):
                res = app.validate_content("test.sh", "echo 1\n")
                self.assertTrue(res["valid"])
                self.assertTrue(res["warning"])
                self.assertIn("超时", res["message"])

    def test_sftp_pool_reuse_and_evict_on_test(self):
        remote_hosts._SFTP_POOL.clear()
        created = []

        class FakeTransport:
            def is_active(self):
                return True

        class FakeSFTP:
            def __init__(self):
                self.closed = False

            def stat(self, _path):
                return SimpleNamespace(st_mode=0o100644, st_size=10, st_mtime=100)

            def close(self):
                self.closed = True

        class FakeSSHClient:
            def __init__(self):
                self.closed = False
                self.sftp = FakeSFTP()
                created.append(self)

            def set_missing_host_key_policy(self, _policy):
                pass

            def connect(self, **_kwargs):
                pass

            def open_sftp(self):
                return self.sftp

            def get_transport(self):
                return FakeTransport()

            def close(self):
                self.closed = True

        fake_pm = SimpleNamespace(SSHClient=FakeSSHClient, AutoAddPolicy=lambda: object())
        cfg = {
            "host": "10.0.0.1",
            "port": 22,
            "username": "root",
            "auth_type": "password",
            "password": "pw",
            "target_type": "file",
            "root_dir": "/etc/a.yaml",
        }
        with patch("remote_hosts.paramiko", fake_pm):
            with remote_hosts.open_sftp_session(cfg):
                pass
            with remote_hosts.open_sftp_session(cfg):
                pass
            self.assertEqual(len(created), 1)
            remote_hosts.test_remote_host(cfg)
            self.assertEqual(len(created), 2)
            self.assertTrue(created[0].closed)
        remote_hosts._SFTP_POOL.clear()

    def test_check_app_update_falls_back_to_version_file(self):
        class FakeResp:
            def __init__(self, body):
                self.body = body.encode("utf-8")

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

            def read(self):
                return self.body

        commits_json = '[{"sha":"abc1234567","commit":{"message":"init","committer":{"date":"2026-01-01"}}}]'
        with patch("git_update.get_current_app_commit", return_value="unknown"):
            with patch("git_update.get_current_app_version", return_value="1.4.0"):
                with patch("urllib.request.urlopen", return_value=FakeResp(commits_json)):
                    with patch("git_update._fetch_remote_version", return_value="1.4.0"):
                        res1 = app.check_app_update(force=True)
                        self.assertTrue(res1["ok"])
                        self.assertEqual(res1["current_short"], "v1.4.0")
                        self.assertEqual(res1["latest_short"], "v1.4.0")
                        self.assertFalse(res1["has_update"])
                    with patch("git_update._fetch_remote_version", return_value="1.5.0"):
                        res2 = app.check_app_update(force=True)
                        self.assertTrue(res2["has_update"])
                        self.assertEqual(res2["latest_short"], "v1.5.0")

    def test_office_preview_docx_xlsx_pptx(self):
        import io
        import zipfile
        import office_preview

        docx_buf = io.BytesIO()
        with zipfile.ZipFile(docx_buf, "w") as zf:
            zf.writestr(
                "word/document.xml",
                '<?xml version="1.0" encoding="UTF-8"?>'
                '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
                "<w:body>"
                '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Title One</w:t></w:r></w:p>'
                "<w:p><w:r><w:t>Hello World</w:t></w:r></w:p>"
                "<w:tbl><w:tr><w:tc><w:p><w:r><w:t>ColA</w:t></w:r></w:p></w:tc>"
                "<w:tc><w:p><w:r><w:t>ColB</w:t></w:r></w:p></w:tc></w:tr></w:tbl>"
                "</w:body></w:document>",
            )
        docx_res = office_preview.parse_office_document(".docx", docx_buf.getvalue())
        self.assertEqual(docx_res["type"], "docx")
        self.assertEqual(docx_res["blocks"][0], {"kind": "heading", "level": 1, "text": "Title One"})
        self.assertEqual(docx_res["blocks"][1], {"kind": "paragraph", "text": "Hello World"})
        self.assertEqual(docx_res["blocks"][2], {"kind": "table", "rows": [["ColA", "ColB"]]})

        xlsx_buf = io.BytesIO()
        with zipfile.ZipFile(xlsx_buf, "w") as zf:
            zf.writestr(
                "xl/sharedStrings.xml",
                '<?xml version="1.0" encoding="UTF-8"?>'
                '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
                "<si><t>Name</t></si><si><t>Alice</t></si></sst>",
            )
            zf.writestr(
                "xl/workbook.xml",
                '<?xml version="1.0" encoding="UTF-8"?>'
                '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
                'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
                '<sheets><sheet name="Users" sheetId="1" r:id="rId1"/></sheets></workbook>',
            )
            zf.writestr(
                "xl/_rels/workbook.xml.rels",
                '<?xml version="1.0" encoding="UTF-8"?>'
                '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                '<Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
            )
            zf.writestr(
                "xl/worksheets/sheet1.xml",
                '<?xml version="1.0" encoding="UTF-8"?>'
                '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
                "<sheetData>"
                '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1"><v>Age</v></c></row>'
                '<row r="2"><c r="A2" t="s"><v>1</v></c><c r="C2"><v>30</v></c></row>'
                "</sheetData></worksheet>",
            )
        xlsx_res = office_preview.parse_office_document(".xlsx", xlsx_buf.getvalue())
        self.assertEqual(xlsx_res["type"], "xlsx")
        self.assertEqual(xlsx_res["sheets"][0]["name"], "Users")
        self.assertEqual(xlsx_res["sheets"][0]["rows"], [["Name", "", "Age"], ["Alice", "", "30"]])

        pptx_buf = io.BytesIO()
        with zipfile.ZipFile(pptx_buf, "w") as zf:
            zf.writestr(
                "ppt/slides/slide1.xml",
                '<?xml version="1.0" encoding="UTF-8"?>'
                '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" '
                'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">'
                "<p:cSld><p:spTree><p:sp><p:txBody>"
                "<a:p><a:r><a:t>Slide Heading</a:t></a:r></a:p>"
                "</p:txBody></p:sp></p:spTree></p:cSld></p:sld>",
            )
        pptx_res = office_preview.parse_office_document(".pptx", pptx_buf.getvalue())
        self.assertEqual(pptx_res["type"], "pptx")
        self.assertEqual(pptx_res["slides"], [{"index": 1, "lines": ["Slide Heading"]}])

    def test_readonly_doc_detection_and_search_skip(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            (root / "report.pdf").write_bytes(b"%PDF-1.4\nhello")
            (root / "notes.docx").write_bytes(b"PK\x03\x04hello")
            (root / "config.yaml").write_text("hello: world\n", encoding="utf-8")

            self.assertTrue(app.is_allowed_file(root / "report.pdf"))
            self.assertTrue(app.is_readonly_doc("report.pdf"))
            self.assertTrue(app.is_readonly_doc("notes.docx"))
            self.assertFalse(app.is_readonly_doc("config.yaml"))

            hits = app.search_in_workspace(root, "hello")
            self.assertEqual(len(hits), 1)
            self.assertEqual(hits[0]["path"], "config.yaml")

    def test_api_file_and_raw_for_readonly_docs_and_history_count(self):
        import json
        import os
        import threading
        import urllib.error
        import urllib.request
        from http.server import ThreadingHTTPServer

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            (root / "sample.pdf").write_bytes(b"%PDF-1.4\n%test\n")
            (root / "cfg.yaml").write_text("port: 7890\n", encoding="utf-8")

            server = ThreadingHTTPServer(("127.0.0.1", 0), app.EditorHandler)
            port = server.server_address[1]
            t = threading.Thread(target=server.serve_forever, daemon=True)
            t.start()
            old_env = {
                "DATA_DIR": os.environ.get("DATA_DIR"),
                "ENABLE_LOCAL_WORKSPACE": os.environ.get("ENABLE_LOCAL_WORKSPACE"),
                "EDITOR_PASSWORD": os.environ.get("EDITOR_PASSWORD"),
            }
            os.environ["DATA_DIR"] = str(root)
            os.environ["ENABLE_LOCAL_WORKSPACE"] = "true"
            os.environ["EDITOR_PASSWORD"] = ""
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/file?path=sample.pdf&host=local") as resp:
                    pdf_meta = json.loads(resp.read().decode("utf-8"))
                self.assertTrue(pdf_meta["readonly"])
                self.assertEqual(pdf_meta["doc_type"], "pdf")
                self.assertIn("/api/raw", pdf_meta["raw_url"])

                with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/raw?path=sample.pdf&host=local") as resp:
                    self.assertEqual(resp.headers.get("Content-Type"), "application/pdf")
                    self.assertEqual(resp.read(), b"%PDF-1.4\n%test\n")

                req = urllib.request.Request(
                    f"http://127.0.0.1:{port}/api/file",
                    data=json.dumps({"host": "local", "path": "sample.pdf", "content": "x"}).encode("utf-8"),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with self.assertRaises(urllib.error.HTTPError) as ctx:
                    urllib.request.urlopen(req)
                self.assertEqual(ctx.exception.code, 400)

                with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/file?path=cfg.yaml&host=local") as resp:
                    cfg_meta = json.loads(resp.read().decode("utf-8"))
                self.assertFalse(cfg_meta["readonly"])
                self.assertEqual(cfg_meta["history_count"], 0)
            finally:
                server.shutdown()
                server.server_close()
                for k, v in old_env.items():
                    if v is None:
                        os.environ.pop(k, None)
                    else:
                        os.environ[k] = v

    def test_quick_commands_parsing_and_host_persistence(self):
        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp).resolve()
            saved = remote_hosts.upsert_host(
                data_dir,
                {
                    "name": "Router",
                    "host": "192.168.1.1",
                    "username": "root",
                    "password": "secret",
                    "target_type": "dir",
                    "root_dir": "/etc/mihomo",
                    "quick_commands": "重载 | mihomo -t | grep ok\n\n  uptime  \n",
                },
            )
            self.assertEqual(
                saved["quick_commands"],
                [
                    {"label": "重载", "command": "mihomo -t | grep ok"},
                    {"label": "uptime", "command": "uptime"},
                ],
            )
            listed = remote_hosts.list_hosts(data_dir)
            self.assertEqual(listed[0]["quick_commands"], saved["quick_commands"])

    def test_exec_remote_command_cwd_and_truncation(self):
        seen_cmds = []

        class FakeChan:
            def __init__(self, out_bytes, err_bytes, code):
                self._out = out_bytes
                self._err = err_bytes
                self._code = code

            def recv_ready(self):
                return bool(self._out)

            def recv(self, n):
                chunk = self._out[:n]
                self._out = self._out[n:]
                return chunk

            def recv_stderr_ready(self):
                return bool(self._err)

            def recv_stderr(self, n):
                chunk = self._err[:n]
                self._err = self._err[n:]
                return chunk

            def exit_status_ready(self):
                return True

            def recv_exit_status(self):
                return self._code

            def close(self):
                pass

        class FakeStream:
            def __init__(self, chan):
                self.channel = chan

        class FakeStdin:
            def close(self):
                pass

        class FakeClient:
            def __init__(self, out_bytes=b"ok\n", err_bytes=b"", code=0):
                self._chan = FakeChan(out_bytes, err_bytes, code)

            def exec_command(self, cmd, timeout=30):
                seen_cmds.append(cmd)
                return FakeStdin(), FakeStream(self._chan), FakeStream(self._chan)

            def close(self):
                pass

        dir_host = {"name": "DirHost", "target_type": "dir", "root_dir": "/etc/mihomo"}
        file_host = {"name": "FileHost", "target_type": "file", "root_dir": "/etc/mihomo/config.yaml"}

        with patch("remote_hosts._connect_ssh_client", return_value=FakeClient(b"hello\n", b"warn\n", 0)):
            res1 = remote_hosts.exec_remote_command(dir_host, "ls -la")
        self.assertEqual(res1["cwd"], "/etc/mihomo")
        self.assertEqual(res1["exit_code"], 0)
        self.assertEqual(res1["stdout"], "hello\n")
        self.assertEqual(res1["stderr"], "warn\n")
        self.assertIn("cd -- /etc/mihomo && ls -la", seen_cmds[-1])

        with patch("remote_hosts._connect_ssh_client", return_value=FakeClient(b"0123456789", b"", 0)):
            res2 = remote_hosts.exec_remote_command(file_host, "cat config.yaml", max_output_bytes=5)
        self.assertEqual(res2["cwd"], "/etc/mihomo")
        self.assertTrue(res2["truncated"])
        self.assertEqual(res2["stdout"], "01234")

    def test_api_exec_security_gate(self):
        import json
        import os
        import threading
        import urllib.error
        import urllib.request
        from http.server import ThreadingHTTPServer

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            saved = remote_hosts.upsert_host(
                root,
                {
                    "name": "Box",
                    "host": "10.0.0.1",
                    "username": "root",
                    "password": "pw",
                    "target_type": "dir",
                    "root_dir": "/etc",
                },
            )
            server = ThreadingHTTPServer(("127.0.0.1", 0), app.EditorHandler)
            port = server.server_address[1]
            t = threading.Thread(target=server.serve_forever, daemon=True)
            t.start()
            old_env = {
                "DATA_DIR": os.environ.get("DATA_DIR"),
                "EDITOR_PASSWORD": os.environ.get("EDITOR_PASSWORD"),
                "ENABLE_REMOTE_EXEC": os.environ.get("ENABLE_REMOTE_EXEC"),
            }
            os.environ["DATA_DIR"] = str(root)
            os.environ["EDITOR_PASSWORD"] = ""
            os.environ["ENABLE_REMOTE_EXEC"] = "false"
            try:
                req = urllib.request.Request(
                    f"http://127.0.0.1:{port}/api/exec",
                    data=json.dumps({"host": saved["id"], "command": "uptime"}).encode("utf-8"),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with self.assertRaises(urllib.error.HTTPError) as ctx:
                    urllib.request.urlopen(req)
                self.assertEqual(ctx.exception.code, 403)

                os.environ["ENABLE_REMOTE_EXEC"] = "true"
                fake_res = {
                    "ok": True,
                    "host": "Box",
                    "cwd": "/etc",
                    "command": "uptime",
                    "exit_code": 0,
                    "timed_out": False,
                    "truncated": False,
                    "duration_ms": 12,
                    "stdout": "up 1 day\n",
                    "stderr": "",
                }
                with patch("remote_hosts.exec_remote_command", return_value=fake_res):
                    req2 = urllib.request.Request(
                        f"http://127.0.0.1:{port}/api/exec",
                        data=json.dumps({"host": saved["id"], "command": "uptime"}).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="POST",
                    )
                    with urllib.request.urlopen(req2) as resp:
                        body = json.loads(resp.read().decode("utf-8"))
                self.assertEqual(body["exit_code"], 0)
                self.assertEqual(body["stdout"], "up 1 day\n")
            finally:
                server.shutdown()
                server.server_close()
                for k, v in old_env.items():
                    if v is None:
                        os.environ.pop(k, None)
                    else:
                        os.environ[k] = v

    def test_cookie_auth_login_and_logout(self):
        import json
        import os
        import threading
        import urllib.error
        import urllib.request
        from http.server import ThreadingHTTPServer

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            server = ThreadingHTTPServer(("127.0.0.1", 0), app.EditorHandler)
            port = server.server_address[1]
            t = threading.Thread(target=server.serve_forever, daemon=True)
            t.start()
            old_env = {
                "DATA_DIR": os.environ.get("DATA_DIR"),
                "EDITOR_PASSWORD": os.environ.get("EDITOR_PASSWORD"),
            }
            os.environ["DATA_DIR"] = str(root)
            os.environ["EDITOR_PASSWORD"] = "topsecret"
            app._LOGIN_FAILURES.clear()
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{port}/") as resp:
                    self.assertEqual(resp.status, 200)

                with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/auth/status") as resp:
                    status_body = json.loads(resp.read().decode("utf-8"))
                self.assertEqual(status_body, {"auth_required": True, "authenticated": False})

                with self.assertRaises(urllib.error.HTTPError) as ctx:
                    urllib.request.urlopen(f"http://127.0.0.1:{port}/api/hosts")
                self.assertEqual(ctx.exception.code, 401)
                self.assertIsNone(ctx.exception.headers.get("WWW-Authenticate"))

                bad_req = urllib.request.Request(
                    f"http://127.0.0.1:{port}/api/auth/login",
                    data=json.dumps({"password": "wrong"}).encode("utf-8"),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with self.assertRaises(urllib.error.HTTPError) as bad_ctx:
                    urllib.request.urlopen(bad_req)
                self.assertEqual(bad_ctx.exception.code, 401)

                ok_req = urllib.request.Request(
                    f"http://127.0.0.1:{port}/api/auth/login",
                    data=json.dumps({"password": "topsecret", "remember": True}).encode("utf-8"),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with urllib.request.urlopen(ok_req) as resp:
                    set_cookie = resp.headers.get("Set-Cookie", "")
                    self.assertIn("editor_session=", set_cookie)
                cookie_pair = set_cookie.split(";", 1)[0]

                hosts_req = urllib.request.Request(
                    f"http://127.0.0.1:{port}/api/hosts",
                    headers={"Cookie": f'bad:name=foo/bar; stay_login=1; {cookie_pair}; dsm_id="a:b/c"'},
                )
                with urllib.request.urlopen(hosts_req) as resp:
                    self.assertEqual(resp.status, 200)

                logout_req = urllib.request.Request(
                    f"http://127.0.0.1:{port}/api/auth/logout",
                    data=b"{}",
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with urllib.request.urlopen(logout_req) as resp:
                    self.assertIn("Max-Age=0", resp.headers.get("Set-Cookie", ""))
            finally:
                server.shutdown()
                server.server_close()
                for k, v in old_env.items():
                    if v is None:
                        os.environ.pop(k, None)
                    else:
                        os.environ[k] = v


if __name__ == "__main__":
    unittest.main()
