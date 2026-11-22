#!/usr/bin/env python3
"""Generate or verify private event-storage files without printing secrets."""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import stat
import subprocess
import sys
import tempfile

VERSION = 1
APP_IMAGE = "caredesk:event-no-rds"
ADMIN_PASSWORD = "secrets/postgres-admin-password"
APP_PASSWORD = "secrets/postgres-app-password"
REDIS_PASSWORD = "secrets/redis-password"


class SetupError(Exception):
    pass


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def run_openssl(*args: str) -> None:
    try:
        subprocess.run(["openssl", *args], check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    except (OSError, subprocess.CalledProcessError) as error:
        raise SetupError("Local certificate operation failed; existing configuration was preserved.") from error


def write(path: Path, content: str, mode: int, uid: int, gid: int) -> None:
    path.write_text(content, encoding="utf-8")
    os.chmod(path, mode)
    os.chown(path, uid, gid)


def secure_file(path: Path, mode: int, uid: int, gid: int) -> None:
    os.chmod(path, mode)
    os.chown(path, uid, gid)


def check_target(path: Path) -> None:
    if not path.is_absolute() or path == Path("/"):
        raise SetupError("Use a dedicated absolute output directory.")
    for part in [path, *path.parents]:
        if part.is_symlink():
            raise SetupError("The private output path must not contain symlinks.")


def verify(out: Path, source_compose: Path) -> None:
    check_target(out)
    state_path = out / "state.json"
    if not out.is_dir() or not state_path.is_file() or state_path.is_symlink():
        raise SetupError("An incomplete output directory already exists. Preserve it and inspect it before retrying; nothing was overwritten.")
    try:
        state = json.loads(state_path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise SetupError("The existing storage state could not be read.") from error
    if state.get("version") != VERSION or not isinstance(state.get("files"), dict):
        raise SetupError("The existing storage state has an unsupported format.")
    if stat.S_IMODE(out.stat().st_mode) != 0o700:
        raise SetupError("The private output directory must have permissions 0700.")
    expected_paths = set(state["files"])
    actual_paths = {str(path.relative_to(out)) for path in out.rglob("*") if path.is_file() and path != state_path}
    # app.env is intentionally populated later when Google/HTTPS are configured.
    actual_paths.discard("app.env")
    if (out / "app.env").exists() or (out / "app.env").is_symlink():
        app_env = out / "app.env"
        if app_env.is_symlink() or not app_env.is_file() or stat.S_IMODE(app_env.stat().st_mode) != 0o600:
            raise SetupError("The optional app.env must be a private regular file with permissions 0600.")
    if actual_paths != expected_paths:
        raise SetupError("The existing storage directory has missing or unexpected files. Nothing was overwritten.")
    for name, expected in state["files"].items():
        path = out / name
        if Path(name).is_absolute() or ".." in Path(name).parts or path.is_symlink() or not path.is_file():
            raise SetupError("An existing storage file has an unsafe path.")
        info = path.stat()
        if (stat.S_IMODE(info.st_mode), info.st_uid, info.st_gid, digest(path)) != (
                expected["mode"], expected["uid"], expected["gid"], expected["sha256"]):
            raise SetupError(f"Existing file changed or has incorrect permissions: {name}. Nothing was overwritten.")
    if not source_compose.is_file() or digest(source_compose) != digest(out / "compose.yml"):
        raise SetupError("The repository Compose definition differs from the prepared deployment. Review the update before replacing deployment files.")
    for password_path in [ADMIN_PASSWORD, APP_PASSWORD, REDIS_PASSWORD]:
        if not re.fullmatch(r"[a-f0-9]{64}\n", (out / password_path).read_text(encoding="ascii")):
            raise SetupError("A private password file is invalid.")
    for cert in ["public/ca.crt", "postgres/server.crt", "redis/server.crt"]:
        run_openssl("x509", "-in", str(out / cert), "-noout", "-checkend", "3600")


def create(args: list[str]) -> None:
    if len(args) != 10:
        raise SetupError("Invalid storage setup arguments.")
    out, source_compose = Path(args[0]), Path(args[1])
    pg_image, redis_image = args[2:4]
    uid, gid, pg_uid, pg_gid, redis_uid, redis_gid = map(int, args[4:])
    check_target(out)
    for image, name in [(pg_image, "postgres"), (redis_image, "redis")]:
        if not re.fullmatch(rf"(?:docker\.io/library/)?{name}@sha256:[a-f0-9]{{64}}", image):
            raise SetupError("Expected a pinned official container image.")
    if min(uid, gid) < 0 or min(pg_uid, pg_gid, redis_uid, redis_gid) <= 0:
        raise SetupError("Invalid service identities.")
    if out.exists():
        verify(out, source_compose)
        return
    if not source_compose.is_file():
        raise SetupError("The event Compose file is missing.")
    init_source = Path(__file__).with_name("10-create-app-user.sh")
    if not init_source.is_file():
        raise SetupError("The PostgreSQL bootstrap file is missing.")
    stage = Path(tempfile.mkdtemp(prefix=f".{out.name}.setup-", dir=out.parent))
    try:
        os.chmod(stage, 0o700)
        os.chown(stage, uid, gid)
        for relative in ["secrets", "public", "postgres", "postgres/init", "redis"]:
            folder = stage / relative
            folder.mkdir()
            os.chmod(folder, 0o700 if relative == "secrets" else 0o755)
            os.chown(folder, uid, gid)
        admin_password, app_password, redis_password = (secrets.token_hex(32) for _ in range(3))
        write(stage / ADMIN_PASSWORD, admin_password + "\n", 0o400, pg_uid, pg_gid)
        write(stage / APP_PASSWORD, app_password + "\n", 0o400, pg_uid, pg_gid)
        write(stage / REDIS_PASSWORD, redis_password + "\n", 0o400, redis_uid, redis_gid)

        ca_key, ca_cert = stage / "secrets/ca.key", stage / "public/ca.crt"
        run_openssl("req", "-x509", "-newkey", "rsa:3072", "-nodes", "-sha256", "-days", "30",
                    "-subj", "/CN=CareDesk event local CA", "-keyout", str(ca_key), "-out", str(ca_cert),
                    "-addext", "basicConstraints=critical,CA:true", "-addext", "keyUsage=critical,keyCertSign,cRLSign")
        secure_file(ca_key, 0o600, uid, gid)
        secure_file(ca_cert, 0o444, uid, gid)
        for name, service_uid, service_gid in [("postgres", pg_uid, pg_gid), ("redis", redis_uid, redis_gid)]:
            key, certificate = stage / name / "server.key", stage / name / "server.crt"
            csr, extension = stage / f"{name}.csr", stage / f"{name}.ext"
            write(extension, "basicConstraints=critical,CA:false\nkeyUsage=critical,digitalSignature,keyEncipherment\n"
                  f"extendedKeyUsage=serverAuth\nsubjectAltName=DNS:{name},DNS:localhost,IP:127.0.0.1\n", 0o600, uid, gid)
            run_openssl("req", "-new", "-newkey", "rsa:2048", "-nodes", "-sha256", "-subj", f"/CN={name}",
                        "-keyout", str(key), "-out", str(csr))
            run_openssl("x509", "-req", "-in", str(csr), "-CA", str(ca_cert), "-CAkey", str(ca_key),
                        "-set_serial", str(secrets.randbits(128)), "-days", "30", "-sha256", "-extfile", str(extension), "-out", str(certificate))
            secure_file(key, 0o400, service_uid, service_gid)
            secure_file(certificate, 0o444, uid, gid)
            csr.unlink()
            extension.unlink()

        write(stage / "postgres/pg_hba.conf", "# Only local administration and encrypted application connections.\n"
              "local all postgres peer\nlocal all all reject\n"
              "hostnossl all all 0.0.0.0/0 reject\nhostnossl all all ::/0 reject\n"
              "hostssl caredesk caredesk 0.0.0.0/0 scram-sha-256\nhostssl caredesk caredesk ::/0 scram-sha-256\n"
              "host all all 0.0.0.0/0 reject\nhost all all ::/0 reject\n", 0o444, uid, gid)
        write(stage / "postgres/init/10-create-app-user.sh", init_source.read_text(encoding="utf-8"), 0o555, uid, gid)
        redis_hash = hashlib.sha256(redis_password.encode("ascii")).hexdigest()
        write(stage / "redis/users.acl", f"user default reset on #{redis_hash} ~* &* +@all -acl -config -debug -module -shutdown -replicaof -slaveof -migrate -flushall -flushdb\n",
              0o400, redis_uid, redis_gid)
        write(stage / "redis/redis.conf", "bind 0.0.0.0\nport 0\ntls-port 6379\n"
              "tls-cert-file /run/caredesk-redis/server.crt\ntls-key-file /run/caredesk-redis/server.key\n"
              "tls-ca-cert-file /run/caredesk-certs/ca.crt\ntls-auth-clients no\ntls-protocols \"TLSv1.2 TLSv1.3\"\n"
              "aclfile /run/caredesk-redis/users.acl\nprotected-mode yes\ndir /data\n"
              "appendonly yes\nappendfsync everysec\nsave \"\"\ndaemonize no\nloglevel warning\nlogfile \"\"\n", 0o444, uid, gid)

        write(stage / "images.env", f"POSTGRES_IMAGE={pg_image}\nREDIS_IMAGE={redis_image}\nCAREDESK_APP_IMAGE={APP_IMAGE}\n"
              f"POSTGRES_UID={pg_uid}\nPOSTGRES_GID={pg_gid}\nREDIS_UID={redis_uid}\nREDIS_GID={redis_gid}\n", 0o600, uid, gid)
        write(stage / "local.env", f"DATABASE_URL=postgresql://caredesk:{app_password}@postgres:5432/caredesk\n"
              f"REDIS_URL=rediss://default:{redis_password}@redis:6379\nDATABASE_SSL_MODE=verify-full\n"
              "DATABASE_SSL_CA=/run/caredesk-certs/ca.crt\nNODE_EXTRA_CA_CERTS=/run/caredesk-certs/ca.crt\n"
              "EXTRACTION_MODE=rules\nLOCAL_ONLY_MODE=true\n", 0o600, uid, gid)
        write(stage / "compose.yml", source_compose.read_text(encoding="utf-8"), 0o600, uid, gid)
        files = {}
        for path in sorted(stage.rglob("*")):
            if path.is_file():
                info = path.stat()
                files[str(path.relative_to(stage))] = {"mode": stat.S_IMODE(info.st_mode), "uid": info.st_uid,
                                                      "gid": info.st_gid, "sha256": digest(path)}
        write(stage / "state.json", json.dumps({"version": VERSION, "files": files}, indent=2) + "\n", 0o600, uid, gid)
        if out.exists() or out.is_symlink():
            raise SetupError("The output path appeared during setup. Nothing was overwritten.")
        stage.rename(out)
        verify(out, source_compose)
    finally:
        if stage.exists():
            shutil.rmtree(stage)


def main() -> int:
    try:
        if len(sys.argv) == 4 and sys.argv[1] == "verify":
            verify(Path(sys.argv[2]), Path(sys.argv[3]))
        elif len(sys.argv) >= 2 and sys.argv[1] == "create":
            create(sys.argv[2:])
        else:
            raise SetupError("Usage: manage.py create ... | verify OUTPUT COMPOSE")
    except (SetupError, OSError, ValueError, KeyError, TypeError) as error:
        # Only our own messages may include details. OS exceptions can include
        # sensitive file data or command arguments; keep those messages generic.
        message = str(error) if isinstance(error, SetupError) else "Storage setup failed while validating or writing private files."
        print(message, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
