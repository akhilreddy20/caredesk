#!/usr/bin/env python3
"""Offline setup regression checks. No Docker daemon or AWS access required."""
from pathlib import Path
import hashlib
import os
import stat
import subprocess
import tempfile
import unittest

import manage


class StorageSetupTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temporary = tempfile.TemporaryDirectory(prefix="caredesk-storage-test-")
        cls.base = Path(cls.temporary.name)
        cls.compose = cls.base / "source-compose.yml"
        cls.compose.write_text("name: caredesk-event\nservices: {}\n", encoding="utf-8")
        cls.out = cls.base / "prepared"
        # Use the current unprivileged test UID/GID for synthetic service users;
        # production discovers each UID from its pinned official Docker image.
        ids = [str(os.getuid()), str(os.getgid())] * 3
        if os.getuid() == 0 or os.getgid() == 0:
            ids[2:] = ["999", "999", "998", "998"]
        manage.create([str(cls.out), str(cls.compose), "postgres@sha256:" + "a" * 64,
                       "redis@sha256:" + "b" * 64, *ids])

    @classmethod
    def tearDownClass(cls):
        cls.temporary.cleanup()

    def test_rerun_preserves_all_passwords_and_keys(self):
        before = {str(path.relative_to(self.out)): hashlib.sha256(path.read_bytes()).hexdigest()
                  for path in self.out.rglob("*") if path.is_file()}
        manage.verify(self.out, self.compose)
        after = {str(path.relative_to(self.out)): hashlib.sha256(path.read_bytes()).hexdigest()
                 for path in self.out.rglob("*") if path.is_file()}
        self.assertEqual(before, after)

    def test_permissions_and_secret_mount_separation(self):
        self.assertEqual(stat.S_IMODE(self.out.stat().st_mode), 0o700)
        for name in ["local.env", "images.env", "state.json", "secrets/ca.key"]:
            self.assertEqual(stat.S_IMODE((self.out / name).stat().st_mode), 0o600)
        for name in [manage.ADMIN_PASSWORD, manage.APP_PASSWORD, manage.REDIS_PASSWORD,
                     "postgres/server.key", "redis/server.key", "redis/users.acl"]:
            self.assertEqual(stat.S_IMODE((self.out / name).stat().st_mode), 0o400)
        self.assertEqual(stat.S_IMODE((self.out / "public/ca.crt").stat().st_mode), 0o444)

    def test_config_contains_tls_urls_and_only_password_hash_in_redis_acl(self):
        app_password = (self.out / manage.APP_PASSWORD).read_text().strip()
        redis_password = (self.out / manage.REDIS_PASSWORD).read_text().strip()
        env = (self.out / "local.env").read_text()
        self.assertIn(f"postgresql://caredesk:{app_password}@postgres:5432/caredesk", env)
        self.assertIn(f"rediss://default:{redis_password}@redis:6379", env)
        self.assertIn("DATABASE_SSL_MODE=verify-full", env)
        acl = (self.out / "redis/users.acl").read_text()
        self.assertTrue(acl.startswith("user default reset on #"))
        self.assertNotIn(redis_password, acl)
        self.assertIn(hashlib.sha256(redis_password.encode()).hexdigest(), acl)
        redis_config = (self.out / "redis/redis.conf").read_text()
        self.assertIn("\nport 0\ntls-port 6379\n", redis_config)
        self.assertIn("hostnossl all all 0.0.0.0/0 reject", (self.out / "postgres/pg_hba.conf").read_text())

    def test_server_certificates_verify_and_wrong_hostname_fails(self):
        for name in ["postgres", "redis"]:
            cert = str(self.out / name / "server.crt")
            base = ["openssl", "verify", "-CAfile", str(self.out / "public/ca.crt")]
            valid = subprocess.run([*base, "-verify_hostname", name, cert], capture_output=True)
            self.assertEqual(valid.returncode, 0)
            invalid = subprocess.run([*base, "-verify_hostname", "unrelated.invalid", cert], capture_output=True)
            self.assertNotEqual(invalid.returncode, 0)

    def test_changed_permissions_are_rejected_without_replacing_file(self):
        path = self.out / "local.env"
        old = path.read_bytes()
        try:
            path.chmod(0o644)
            with self.assertRaisesRegex(manage.SetupError, "incorrect permissions"):
                manage.verify(self.out, self.compose)
            self.assertEqual(path.read_bytes(), old)
        finally:
            path.chmod(0o600)

    def test_partial_directory_and_changed_compose_fail_closed(self):
        partial = self.base / "partial"
        partial.mkdir(exist_ok=True)
        with self.assertRaisesRegex(manage.SetupError, "incomplete"):
            manage.verify(partial, self.compose)
        changed = self.base / "changed-compose.yml"
        changed.write_text("services: {}\n", encoding="utf-8")
        with self.assertRaisesRegex(manage.SetupError, "differs"):
            manage.verify(self.out, changed)


if __name__ == "__main__":
    unittest.main()
