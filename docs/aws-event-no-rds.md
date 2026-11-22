# Hackathon storage on the existing EC2 server

This deployment option uses the already running event server for plain PostgreSQL, Redis, and the existing CareDesk image. **It does not create an RDS database or any other AWS resource.** Cancel the RDS creation form if it has not been submitted. The form's monthly estimate is for a database that would be created; cancelling the form does not delete any database that was already created.

The separate RDS service cost for this option is **USD 0 because RDS is not used**. The existing EC2 instance, EBS disk and network traffic still have AWS costs. This repository cannot verify the workshop's funding or promise a zero account bill. Confirm event coverage and resource restrictions with the organizers. Do not purchase a domain or launch another server for this storage step.

## What this update does

| Component | Event configuration |
| --- | --- |
| PostgreSQL | Official `postgres:17.12-bookworm`, resolved to a digest; no vector extension |
| Redis | Official `redis:7.4.12-bookworm`, resolved to a digest; password ACL and TLS-only listener |
| Storage networking | Separate internal Docker networks; neither database publishes a host port |
| Authentication | Generated 256-bit passwords stored outside the repository, never printed by setup |
| Transit encryption | Private CA and hostname-verified TLS for PostgreSQL and Redis; TLS 1.2 minimum |
| Data | Persistent Docker volumes on the existing server's disk |
| PostgreSQL identity | Dedicated `caredesk` database owner, without superuser, role-creation or database-creation privileges |
| App | Existing combined API/frontend/BullMQ image; local OCR and rules only; app profile starts separately |
| Workshop services | Existing nginx, editor, SSH and their ports are not modified by these scripts |

The application profile binds only `127.0.0.1:3001`. This guide first brings up and verifies private storage. It does not configure public HTTPS, start Google login, or replace the workshop's current CloudFront origin.

## 1. Update the server checkout

Push the supplied source update from the existing Windows GitHub checkout first. The EC2 read-only deploy key can pull it, but cannot push it. In the **existing AWS SSM Session Manager terminal**, run:

```bash
bash <<'CAREDESK_UPDATE'
set -Eeuo pipefail
cd /home/ssm-user/caredesk
if [ -n "$(git status --porcelain)" ]; then
  printf 'The server checkout has local changes. Preserve them and inspect git status before updating.\n' >&2
  exit 1
fi
git pull --ff-only origin main
test -f docker-compose.event.yml
test -f scripts/setup-event-storage.sh
git log --oneline -3
CAREDESK_UPDATE
```

If pull fails, retain the error. Do not reset the repository, discard changes, or regenerate the deploy key merely to retry.

## 2. Check the existing disk's encryption

In **EC2 → Instances → CodeEditor → Storage**, open the attached EBS volume and check **Encryption**. Docker's persistent volumes will use the host's Docker data disk; the supplied setup does not create an encrypted volume or change the host's Docker data location.

If Docker uses another disk, inspect that volume too. An unencrypted host disk does not meet the original encryption-at-rest requirement. Keep any test data synthetic while resolving that with the event organizer; do not claim the resulting deployment is encrypted at rest. The read-only `scripts/aws-event-inspect.sh` also includes EBS encryption flags when the AWS CLI and role allow that read.

## 3. Build the updated application image

The earlier `caredesk:event-9e46f66` image does not include the new storage policy and verifier. Build the new tag on the existing ARM64 server:

```bash
bash <<'CAREDESK_BUILD'
set -Eeuo pipefail
cd /home/ssm-user/caredesk
sudo -n docker build --tag caredesk:event-no-rds .
sudo -n docker image inspect caredesk:event-no-rds \
  --format 'Built {{.Os}}/{{.Architecture}} user={{.Config.User}}'
CAREDESK_BUILD
```

The Docker build runs the repository's no-AI check. The existing Dockerfile supplies Tesseract English/Hindi data and the full-text baseline. A successful image build alone does not prove a live OCR workflow.

## 4. Generate private storage configuration

```bash
bash <<'CAREDESK_PREPARE'
set -Eeuo pipefail
cd /home/ssm-user/caredesk
bash scripts/setup-event-storage.sh
CAREDESK_PREPARE
```

Setup pulls the exact PostgreSQL and Redis image versions, records their immutable digests, discovers their service user IDs, generates local passwords/certificates, and prepares the deployment. It does not start the database.

By default, generated files are in `/home/ssm-user/.local/share/caredesk-event`, outside the Git checkout. The directory is private. `local.env` contains the application database and Redis URLs; `images.env` records image digests. Service private keys and password files have restricted owners and modes. The CA private key is never mounted into a container. Setup prints no password or private-key content.

The certificates are valid for 30 days, which bounds this temporary event configuration. Re-running setup checks the existing files and preserves credentials. It refuses to overwrite a partial, changed or inconsistent configuration. Do not delete this directory while retaining initialized database volumes: those volumes depend on the saved credentials and certificates.

To choose another output directory, pass its absolute path to setup and set `CAREDESK_EVENT_DIR` to the same path for every operation. Keep that directory outside Git and on an appropriate encrypted disk.

## 5. Start, migrate and verify

```bash
bash <<'CAREDESK_STORAGE'
set -Eeuo pipefail
cd /home/ssm-user/caredesk
bash scripts/event-storage-run.sh start
bash scripts/event-storage-run.sh migrate
bash scripts/event-storage-run.sh verify
CAREDESK_STORAGE
```

`start` waits for PostgreSQL and Redis health. `migrate` runs one container against the private database; a fresh database receives the full-text baseline and later migrations. Re-running it checks the recorded history instead of applying completed migrations again.

`verify` checks:

- PostgreSQL connects with a verified certificate and TLS 1.2 or 1.3.
- The application uses its dedicated non-superuser database role.
- The expected schema exists and `vector` is absent.
- PostgreSQL rejects unencrypted TCP connections.
- Redis connects with a verified certificate and the generated password.
- Redis rejects a client without authentication.
- Neither storage container publishes a host port.

Keep the resulting PASS/SUCCESS lines or the first error. Do not share `local.env`, `app.env`, private keys, Docker's full rendered Compose configuration, or a full container environment dump.

## 6. Public application setup follows storage verification

The optional `app` profile is intentionally separate. It requires a private `app.env` with the actual HTTPS origin, Google Web OAuth client, JWT secret, token-encryption key, and other application settings from `.env.example`. The generated `local.env` overrides storage destinations so the app keeps using the private services. `NODE_EXTRA_CA_CERTS` is supplied before Node starts; loading it later through dotenv is insufficient.

For the current combined app, `WEB_ORIGIN` and `API_ORIGIN` must be the same HTTPS origin, and the exact callback is `<origin>/api/auth/google/callback`. Google login and real sync cannot be verified until that origin and the OAuth client are configured.

The event's existing CloudFront distribution must be inspected before using it. Browser HTTPS does not establish encryption from CloudFront to its origin, and a private self-signed certificate cannot be substituted for a trusted public-origin certificate. Do not change the editor's nginx listener or existing distribution without checking its current use. This update adds no domain purchase or paid replacement ingress.

Once that configuration exists, the documented Compose application service can be started by the deployment operator. It limits the combined app and worker to 1.5 CPUs, 3 GiB and worker concurrency 1. PostgreSQL is limited to 0.5 CPU/512 MiB and Redis to 0.25 CPU/256 MiB. These are shared-host limits, not performance guarantees; a small synthetic demo is the intended workload.

## Operations and event cleanup

View container status:

```bash
bash scripts/event-storage-run.sh status
```

Stop this event project's services while preserving its data:

```bash
bash scripts/event-storage-run.sh stop
```

Stopping Docker services does not stop EC2 or remove EBS charges. It also does not remove the named volumes, private configuration, logs, Git checkout or built images. Follow the organizer's event teardown policy. Do not terminate the shared CodeEditor instance or delete unrelated workshop resources. Delete the read-only GitHub deploy key when this temporary server no longer needs repository access.

If the demo data must be retained, back it up before the event account expires. PostgreSQL and Redis share one host, so this setup has no RDS snapshots, automatic failover, managed backup retention or tested restore workflow. All user records, corrections and encrypted Google tokens in the new database are separate from any existing Supabase database; no data migration is performed here.

## Verification scope and limits

Source-policy, privacy-disclosure and environment tests, TypeScript checks, and local certificate/configuration tests accompany this update. The setup verifies safe reruns and rejects inconsistent files. The release was prepared without a Docker daemon, so real container initialization, authenticated TLS, migrations and application behavior must be established by the server-side commands above.

The application role owns its database/schema so the existing owner-operated RLS schema works. It is not a database superuser, but it has broader rights within its database than a production DML-only role. Generated configuration on the same server is not a managed secret store. Application network guards remain in place; there is no claim of an account-wide firewall or proof that every process on the shared workshop host makes zero AI requests.

This is temporary storage support, not the complete Phase 5 production infrastructure/CI/CD deliverable. Public sign-in, end-to-end OCR, reminders, alarms, cloud-log shipping, backups and teardown need their own live verification. The current checkout's Drive/Gmail ingestion remains unchanged; this update does not add missing WhatsApp or Telegram adapters.

## References

- [Official PostgreSQL image definitions and supported architectures](https://github.com/docker-library/official-images/blob/master/library/postgres)
- [Official Redis image definitions and supported architectures](https://github.com/docker-library/official-images/blob/master/library/redis)
- [Docker Compose networking](https://docs.docker.com/compose/how-tos/networking/)
- [PostgreSQL TLS configuration](https://www.postgresql.org/docs/17/ssl-tcp.html)
- [RDS PostgreSQL pricing](https://aws.amazon.com/rds/postgresql/pricing/)
